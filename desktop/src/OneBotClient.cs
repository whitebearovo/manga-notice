using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace MangaNotice
{
    public sealed class OneBotActionException : Exception
    {
        public string Status { get; private set; }
        public int RetCode { get; private set; }
        public object ResponseData { get; private set; }

        public OneBotActionException(string message, string status, int retCode, object data)
            : base(message)
        {
            Status = status;
            RetCode = retCode;
            ResponseData = data;
        }
    }

    public sealed class OneBotClient : IMessageClient
    {
        private sealed class OneBotConnection
        {
            public string Id;
            public string SelfId;
            public string Role;
            public string Direction;
            public DateTime ConnectedAt;
            public WebSocketConnection Socket;
        }

        private sealed class PendingAction
        {
            public OneBotConnection Connection;
            public ManualResetEventSlim Waiter = new ManualResetEventSlim(false);
            public Dictionary<string, object> Response;
            public Exception Error;
        }

        private sealed class HttpRequestData
        {
            public string Method;
            public string Target;
            public string Path;
            public Dictionary<string, string> Query;
            public Dictionary<string, string> Headers;
        }

        private readonly OneBotSection config;
        private readonly AppLogger logger;
        private readonly object connectionLock = new object();
        private readonly object pendingLock = new object();
        private readonly List<OneBotConnection> connections = new List<OneBotConnection>();
        private readonly Dictionary<string, PendingAction> pending = new Dictionary<string, PendingAction>();
        private readonly DateTime startedAt = DateTime.UtcNow;
        private TcpListener listener;
        private Thread acceptThread;
        private volatile bool stopping;
        private int sequence;

        public OneBotClient(OneBotSection config, AppLogger logger)
        {
            this.config = config;
            this.logger = logger;
        }

        public bool IsRunning
        {
            get { return listener != null; }
        }

        public string ChannelName
        {
            get { return "onebot"; }
        }

        public int Port
        {
            get
            {
                TcpListener current = listener;
                if (current == null) return config.port;
                try
                {
                    return ((IPEndPoint)current.LocalEndpoint).Port;
                }
                catch
                {
                    return config.port;
                }
            }
        }

        public string Endpoint
        {
            get
            {
                string host = config.host == "0.0.0.0" ? "127.0.0.1" : config.host;
                return "ws://" + host + ":" + Port + NormalizePath(config.path);
            }
        }

        public void Start()
        {
            if (listener != null) return;
            if (!string.Equals(config.mode, "reverse", StringComparison.OrdinalIgnoreCase))
            {
                throw new InvalidOperationException("桌面版目前仅支持 onebot.mode = reverse。");
            }

            stopping = false;
            IPAddress address = ResolveBindAddress(config.host);
            TcpListener created = new TcpListener(address, config.port);
            created.Start();
            listener = created;

            acceptThread = new Thread(AcceptLoop);
            acceptThread.IsBackground = true;
            acceptThread.Name = "OneBot accept loop";
            acceptThread.Start();

            logger.Info("OneBot 反向 WebSocket 已监听: " + Endpoint);
            logger.Info("健康检查: http://" + (config.host == "0.0.0.0" ? "127.0.0.1" : config.host) + ":" + Port + "/healthz");
            if (string.IsNullOrEmpty(config.accessToken))
            {
                logger.Warn("OneBot 鉴权已关闭：空 accessToken 会接受来自监听地址的连接。");
            }
            else
            {
                logger.Info("OneBot 连接鉴权已启用。");
            }
        }

        public void Stop()
        {
            if (stopping && listener == null) return;
            stopping = true;

            TcpListener current = listener;
            listener = null;
            if (current != null)
            {
                try { current.Stop(); }
                catch { }
            }

            List<OneBotConnection> snapshot = SnapshotConnections();
            for (int i = 0; i < snapshot.Count; i++)
            {
                try { snapshot[i].Socket.Close(); }
                catch { }
            }

            Thread thread = acceptThread;
            acceptThread = null;
            if (thread != null && thread.IsAlive && thread != Thread.CurrentThread)
            {
                try { thread.Join(2000); }
                catch { }
            }

            FailAllPending(new InvalidOperationException("OneBot 客户端已停止。"));
            lock (connectionLock)
            {
                connections.Clear();
            }
        }

        private void AcceptLoop()
        {
            while (!stopping)
            {
                TcpClient client;
                try
                {
                    client = listener.AcceptTcpClient();
                }
                catch (Exception exception)
                {
                    if (!stopping) logger.Error("OneBot 监听失败: " + exception.Message);
                    break;
                }

                Thread clientThread = new Thread(delegate()
                {
                    ProcessClient(client);
                });
                clientThread.IsBackground = true;
                clientThread.Name = "OneBot client";
                clientThread.Start();
            }
        }

        private void ProcessClient(TcpClient client)
        {
            OneBotConnection connection = null;
            try
            {
                client.NoDelay = true;
                NetworkStream stream = client.GetStream();
                stream.ReadTimeout = 10000;

                HttpRequestData request = ReadHttpRequest(stream);
                if (request == null) return;

                if (string.Equals(request.Method, "GET", StringComparison.OrdinalIgnoreCase) &&
                    string.Equals(request.Path, "/healthz", StringComparison.OrdinalIgnoreCase))
                {
                    byte[] body = Encoding.UTF8.GetBytes(JsonUtil.Serialize(Health()));
                    WriteHttpResponse(stream, "200 OK", "application/json; charset=utf-8", body, true);
                    return;
                }

                string expectedPath = NormalizePath(config.path);
                string actualPath = NormalizePath(request.Path);
                if (!string.Equals(expectedPath, actualPath, StringComparison.Ordinal))
                {
                    WriteTextResponse(stream, "404 Not Found", "Not Found");
                    logger.Warn("拒绝路径不匹配的 OneBot 连接: " + request.Path);
                    return;
                }

                if (!string.Equals(GetHeader(request, "Upgrade"), "websocket", StringComparison.OrdinalIgnoreCase))
                {
                    WriteTextResponse(stream, "426 Upgrade Required", "WebSocket upgrade required");
                    return;
                }

                string suppliedToken = RequestToken(request);
                if (!string.IsNullOrEmpty(config.accessToken) &&
                    !FixedTimeEquals(suppliedToken, config.accessToken))
                {
                    WriteTextResponse(stream, "401 Unauthorized", "Unauthorized");
                    logger.Warn("拒绝 OneBot 连接：accessToken 不匹配。");
                    return;
                }

                string key = GetHeader(request, "Sec-WebSocket-Key");
                if (string.IsNullOrEmpty(key))
                {
                    WriteTextResponse(stream, "400 Bad Request", "Missing Sec-WebSocket-Key");
                    return;
                }

                WriteWebSocketHandshake(stream, key);
                stream.ReadTimeout = Timeout.Infinite;

                string role = NormalizeRole(GetHeader(request, "X-Client-Role"));
                string selfId = GetHeader(request, "X-Self-ID");
                WebSocketConnection socket = null;
                socket = new WebSocketConnection(
                    stream,
                    delegate(string text) { HandleSocketText(connection, text); },
                    logger);

                connection = new OneBotConnection();
                connection.Id = Guid.NewGuid().ToString("N");
                connection.SelfId = selfId;
                connection.Role = role;
                connection.Direction = "reverse";
                connection.ConnectedAt = DateTime.Now;
                connection.Socket = socket;

                lock (connectionLock)
                {
                    connections.Add(connection);
                }

                logger.Info("OneBot 已连接: role=" + role + ", self_id=" + Display(selfId));
                ThreadPool.QueueUserWorkItem(delegate { QueryVersion(connection); });
                socket.ReadLoop();
            }
            catch (Exception exception)
            {
                if (!stopping) logger.Warn("OneBot 连接处理失败: " + exception.Message);
            }
            finally
            {
                if (connection != null)
                {
                    RemoveConnection(connection);
                    logger.Info("OneBot 已断开: role=" + connection.Role + ", self_id=" + Display(connection.SelfId));
                    try { connection.Socket.Dispose(); }
                    catch { }
                }
                try { client.Close(); }
                catch { }
            }
        }

        private void QueryVersion(OneBotConnection connection)
        {
            try
            {
                Dictionary<string, object> version = SendAction(
                    "get_version_info",
                    new Dictionary<string, object>(),
                    connection.SelfId,
                    config.actionTimeoutMs);
                logger.Info("OneBot 实现信息: " + JsonUtil.Serialize(version));
            }
            catch (Exception exception)
            {
                logger.Debug("无法读取 OneBot 版本: " + exception.Message);
            }
        }

        private void HandleSocketText(OneBotConnection connection, string text)
        {
            Dictionary<string, object> payload;
            try
            {
                payload = JsonUtil.DeserializeObject(text);
            }
            catch (Exception exception)
            {
                logger.Warn("忽略无效 OneBot JSON: " + exception.Message);
                return;
            }

            if (connection == null) return;
            if (payload.ContainsKey("echo"))
            {
                string echo = JsonUtil.GetString(payload, "echo");
                PendingAction action = null;
                lock (pendingLock)
                {
                    if (pending.TryGetValue(echo, out action))
                    {
                        pending.Remove(echo);
                    }
                }
                if (action != null)
                {
                    action.Response = payload;
                    action.Waiter.Set();
                }
                return;
            }

            if (!string.IsNullOrEmpty(JsonUtil.GetString(payload, "post_type")))
            {
                logger.Debug("忽略 OneBot 上报事件: post_type=" + JsonUtil.GetString(payload, "post_type"));
                return;
            }
        }

        public Dictionary<string, object> SendAction(
            string action,
            Dictionary<string, object> parameters,
            string selfId,
            int timeoutMs)
        {
            OneBotConnection connection = PickActionConnection(selfId);
            if (connection == null)
            {
                throw new OneBotActionException("No OneBot action connection is available", "failed", -1, null);
            }

            string echo = "manga-notice-" + Process.GetCurrentProcess().Id + "-" +
                DateTime.UtcNow.Ticks.ToString(CultureInfo.InvariantCulture) + "-" +
                Interlocked.Increment(ref sequence).ToString(CultureInfo.InvariantCulture);
            PendingAction actionState = new PendingAction();
            actionState.Connection = connection;
            lock (pendingLock)
            {
                pending[echo] = actionState;
            }

            Dictionary<string, object> request = new Dictionary<string, object>();
            request["action"] = action;
            request["params"] = parameters ?? new Dictionary<string, object>();
            request["echo"] = echo;

            try
            {
                connection.Socket.SendText(JsonUtil.Serialize(request));
            }
            catch (Exception exception)
            {
                lock (pendingLock) { pending.Remove(echo); }
                actionState.Waiter.Dispose();
                throw new OneBotActionException("OneBot 请求发送失败: " + exception.Message, "failed", -1, null);
            }

            bool completed;
            try
            {
                completed = actionState.Waiter.Wait(Math.Max(1000, timeoutMs));
            }
            finally
            {
                lock (pendingLock) { pending.Remove(echo); }
            }

            if (!completed)
            {
                actionState.Waiter.Dispose();
                throw new OneBotActionException("OneBot action timed out: " + action, "failed", -1, null);
            }

            Dictionary<string, object> response = actionState.Response;
            Exception failure = actionState.Error;
            actionState.Waiter.Dispose();

            if (failure != null)
            {
                throw new OneBotActionException(failure.Message, "failed", -1, null);
            }
            if (response == null)
            {
                throw new OneBotActionException("OneBot 未返回响应。", "failed", -1, null);
            }

            string status = JsonUtil.GetString(response, "status");
            int retcode = (int)JsonUtil.GetLong(response, "retcode", -1);
            object data = response.ContainsKey("data") ? response["data"] : null;
            if (string.Equals(status, "failed", StringComparison.OrdinalIgnoreCase))
            {
                throw new OneBotActionException("OneBot action failed: " + action, status, retcode, data);
            }
            if (!string.Equals(status, "ok", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(status, "async", StringComparison.OrdinalIgnoreCase))
            {
                throw new OneBotActionException("Unexpected OneBot response status: " + status, status, retcode, data);
            }

            return JsonUtil.AsDictionary(data);
        }

        public Dictionary<string, object> SendGroupMessage(
            string groupId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo)
        {
            Dictionary<string, object> parameters = new Dictionary<string, object>();
            parameters["group_id"] = NormalizeId(groupId);
            parameters["message"] = message;
            return SendAction("send_group_msg", parameters, selfId, config.actionTimeoutMs);
        }

        public Dictionary<string, object> SendPrivateMessage(
            string userId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo)
        {
            Dictionary<string, object> parameters = new Dictionary<string, object>();
            parameters["user_id"] = NormalizeId(userId);
            parameters["message"] = message;
            return SendAction("send_private_msg", parameters, selfId, config.actionTimeoutMs);
        }

        private OneBotConnection PickActionConnection(string selfId)
        {
            List<OneBotConnection> snapshot = SnapshotConnections();
            List<OneBotConnection> candidates = new List<OneBotConnection>();
            for (int i = 0; i < snapshot.Count; i++)
            {
                OneBotConnection connection = snapshot[i];
                if (!connection.Socket.IsOpen || string.Equals(connection.Role, "Event", StringComparison.OrdinalIgnoreCase))
                {
                    continue;
                }
                if (!string.IsNullOrEmpty(selfId) &&
                    !string.Equals(connection.SelfId, selfId, StringComparison.Ordinal))
                {
                    continue;
                }
                candidates.Add(connection);
            }

            candidates.Sort(delegate(OneBotConnection left, OneBotConnection right)
            {
                return RoleRank(left.Role).CompareTo(RoleRank(right.Role));
            });
            return candidates.Count > 0 ? candidates[0] : null;
        }

        private static int RoleRank(string role)
        {
            if (string.Equals(role, "Universal", StringComparison.OrdinalIgnoreCase)) return 0;
            if (string.Equals(role, "API", StringComparison.OrdinalIgnoreCase)) return 1;
            return 2;
        }

        private List<OneBotConnection> SnapshotConnections()
        {
            lock (connectionLock)
            {
                return new List<OneBotConnection>(connections);
            }
        }

        private void RemoveConnection(OneBotConnection connection)
        {
            lock (connectionLock)
            {
                connections.Remove(connection);
            }
            FailConnectionPending(connection, new InvalidOperationException("OneBot 连接已关闭。"));
        }

        private void FailConnectionPending(OneBotConnection connection, Exception exception)
        {
            List<KeyValuePair<string, PendingAction>> failed = new List<KeyValuePair<string, PendingAction>>();
            lock (pendingLock)
            {
                foreach (KeyValuePair<string, PendingAction> item in pending)
                {
                    if (object.ReferenceEquals(item.Value.Connection, connection))
                    {
                        failed.Add(item);
                    }
                }
                for (int i = 0; i < failed.Count; i++)
                {
                    pending.Remove(failed[i].Key);
                }
            }
            for (int i = 0; i < failed.Count; i++)
            {
                failed[i].Value.Error = exception;
                failed[i].Value.Waiter.Set();
            }
        }

        private void FailAllPending(Exception exception)
        {
            List<PendingAction> failed = new List<PendingAction>();
            lock (pendingLock)
            {
                foreach (KeyValuePair<string, PendingAction> item in pending)
                {
                    failed.Add(item.Value);
                }
                pending.Clear();
            }
            for (int i = 0; i < failed.Count; i++)
            {
                failed[i].Error = exception;
                failed[i].Waiter.Set();
            }
        }

        public Dictionary<string, object> Health()
        {
            Dictionary<string, object> result = new Dictionary<string, object>();
            result["ok"] = true;
            result["mode"] = config.mode;
            result["uptimeSeconds"] = Math.Round((DateTime.UtcNow - startedAt).TotalSeconds);

            List<Dictionary<string, object>> connectionHealth = new List<Dictionary<string, object>>();
            List<OneBotConnection> snapshot = SnapshotConnections();
            for (int i = 0; i < snapshot.Count; i++)
            {
                Dictionary<string, object> item = new Dictionary<string, object>();
                item["role"] = snapshot[i].Role;
                item["direction"] = snapshot[i].Direction;
                item["selfId"] = snapshot[i].SelfId;
                item["connectedAt"] = snapshot[i].ConnectedAt.ToString("o", CultureInfo.InvariantCulture);
                connectionHealth.Add(item);
            }
            result["connections"] = connectionHealth;
            lock (pendingLock) { result["pendingActions"] = pending.Count; }
            return result;
        }

        private static HttpRequestData ReadHttpRequest(NetworkStream stream)
        {
            MemoryStream buffer = new MemoryStream();
            int matched = 0;
            while (buffer.Length < 65536)
            {
                int value = stream.ReadByte();
                if (value < 0) break;
                buffer.WriteByte((byte)value);
                if ((matched == 0 && value == '\r') ||
                    (matched == 1 && value == '\n') ||
                    (matched == 2 && value == '\r') ||
                    (matched == 3 && value == '\n'))
                {
                    matched++;
                    if (matched == 4) break;
                }
                else
                {
                    matched = value == '\r' ? 1 : 0;
                }
            }
            if (buffer.Length == 0) return null;

            string raw = Encoding.UTF8.GetString(buffer.ToArray());
            string[] lines = raw.Split(new string[] { "\r\n" }, StringSplitOptions.None);
            if (lines.Length == 0) return null;

            string[] parts = lines[0].Split(' ');
            if (parts.Length < 2) return null;

            HttpRequestData request = new HttpRequestData();
            request.Method = parts[0];
            request.Target = parts[1];
            request.Headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            request.Query = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            string target = request.Target;
            if (target.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                target.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
            {
                Uri absolute;
                if (Uri.TryCreate(target, UriKind.Absolute, out absolute)) target = absolute.PathAndQuery;
            }
            int question = target.IndexOf('?');
            request.Path = question >= 0 ? target.Substring(0, question) : target;
            string query = question >= 0 ? target.Substring(question + 1) : "";
            ParseQuery(query, request.Query);

            for (int i = 1; i < lines.Length; i++)
            {
                int separator = lines[i].IndexOf(':');
                if (separator <= 0) continue;
                string name = lines[i].Substring(0, separator).Trim();
                string value = lines[i].Substring(separator + 1).Trim();
                request.Headers[name] = value;
            }
            return request;
        }

        private static void ParseQuery(string query, Dictionary<string, string> output)
        {
            if (string.IsNullOrEmpty(query)) return;
            string[] pairs = query.Split('&');
            for (int i = 0; i < pairs.Length; i++)
            {
                int separator = pairs[i].IndexOf('=');
                string key = separator >= 0 ? pairs[i].Substring(0, separator) : pairs[i];
                string value = separator >= 0 ? pairs[i].Substring(separator + 1) : "";
                output[Uri.UnescapeDataString(key)] = Uri.UnescapeDataString(value);
            }
        }

        private static string RequestToken(HttpRequestData request)
        {
            string authorization = GetHeader(request, "Authorization");
            if (!string.IsNullOrEmpty(authorization) &&
                authorization.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
            {
                return authorization.Substring("Bearer ".Length).Trim();
            }
            string queryToken;
            return request.Query.TryGetValue("access_token", out queryToken) ? queryToken : "";
        }

        private static bool FixedTimeEquals(string left, string right)
        {
            byte[] leftBytes = Encoding.UTF8.GetBytes(left ?? "");
            byte[] rightBytes = Encoding.UTF8.GetBytes(right ?? "");
            int difference = leftBytes.Length ^ rightBytes.Length;
            int length = Math.Min(leftBytes.Length, rightBytes.Length);
            for (int i = 0; i < length; i++)
            {
                difference |= leftBytes[i] ^ rightBytes[i];
            }
            return difference == 0;
        }

        private static string NormalizeRole(string role)
        {
            if (string.IsNullOrEmpty(role)) return "Universal";
            if (string.Equals(role, "API", StringComparison.OrdinalIgnoreCase)) return "API";
            if (string.Equals(role, "Event", StringComparison.OrdinalIgnoreCase)) return "Event";
            return "Universal";
        }

        private static string NormalizePath(string path)
        {
            string normalized = string.IsNullOrEmpty(path) ? "/" : path;
            if (!normalized.StartsWith("/", StringComparison.Ordinal)) normalized = "/" + normalized;
            if (normalized.Length > 1 && normalized.EndsWith("/", StringComparison.Ordinal))
            {
                normalized = normalized.Substring(0, normalized.Length - 1);
            }
            return normalized;
        }

        private static IPAddress ResolveBindAddress(string host)
        {
            if (string.IsNullOrEmpty(host) || host == "*" || host == "0.0.0.0") return IPAddress.Any;
            if (string.Equals(host, "localhost", StringComparison.OrdinalIgnoreCase)) return IPAddress.Loopback;
            IPAddress parsed;
            if (IPAddress.TryParse(host, out parsed)) return parsed;
            IPAddress[] addresses = Dns.GetHostAddresses(host);
            for (int i = 0; i < addresses.Length; i++)
            {
                if (addresses[i].AddressFamily == AddressFamily.InterNetwork) return addresses[i];
            }
            throw new InvalidOperationException("无法解析 onebot.host: " + host);
        }

        private static object NormalizeId(string value)
        {
            long number;
            if (long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number)) return number;
            return value ?? "";
        }

        private static string Display(string value)
        {
            return string.IsNullOrEmpty(value) ? "(未提供)" : value;
        }

        private static string GetHeader(HttpRequestData request, string name)
        {
            string value;
            return request.Headers.TryGetValue(name, out value) ? value : "";
        }

        private static void WriteWebSocketHandshake(NetworkStream stream, string key)
        {
            string accept;
            using (SHA1 sha1 = SHA1.Create())
            {
                byte[] hash = sha1.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
                accept = Convert.ToBase64String(hash);
            }
            string response =
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: " + accept + "\r\n\r\n";
            byte[] bytes = Encoding.ASCII.GetBytes(response);
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
        }

        private static void WriteTextResponse(NetworkStream stream, string status, string text)
        {
            WriteHttpResponse(stream, status, "text/plain; charset=utf-8", Encoding.UTF8.GetBytes(text ?? ""), true);
        }

        private static void WriteHttpResponse(
            NetworkStream stream,
            string status,
            string contentType,
            byte[] body,
            bool close)
        {
            StringBuilder headers = new StringBuilder();
            headers.Append("HTTP/1.1 ").Append(status).Append("\r\n");
            headers.Append("Content-Type: ").Append(contentType).Append("\r\n");
            headers.Append("Content-Length: ").Append(body == null ? 0 : body.Length).Append("\r\n");
            headers.Append("Cache-Control: no-store\r\n");
            headers.Append("Connection: ").Append(close ? "close" : "keep-alive").Append("\r\n\r\n");
            byte[] headerBytes = Encoding.ASCII.GetBytes(headers.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (body != null && body.Length > 0)
            {
                stream.Write(body, 0, body.Length);
            }
            stream.Flush();
        }
    }
}
