using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;

namespace MangaNotice
{
    public sealed class MangaApiException : Exception
    {
        public int StatusCode { get; private set; }
        public string ApiCode { get; private set; }

        public MangaApiException(string message, int statusCode, string apiCode, Exception innerException)
            : base(message, innerException)
        {
            StatusCode = statusCode;
            ApiCode = apiCode ?? "";
        }
    }

    public sealed class MangaPendingState
    {
        public int version { get; set; }
        public string phase { get; set; }
        public string batchText { get; set; }
        public List<string> parts { get; set; }
        public Dictionary<string, string> signatures { get; set; }
        public int sentParts { get; set; }
        public string createdAtUtc { get; set; }
        public string updatedAtUtc { get; set; }
    }

    public sealed class MangaNotificationMonitor
    {
        private const string PhaseSending = "sending";
        private const string PhasePendingAck = "pending-ack";

        private readonly AppConfig rootConfig;
        private readonly MangaNotificationSection config;
        private readonly Dictionary<string, IMessageClient> clients;
        private readonly AppLogger logger;
        private readonly object stateLock = new object();
        private MangaPendingState pending;
        private Timer timer;
        private int running;

        static MangaNotificationMonitor()
        {
            ServicePointManager.Expect100Continue = false;
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        }

        public MangaNotificationMonitor(
            AppConfig rootConfig,
            Dictionary<string, IMessageClient> clients,
            AppLogger logger)
        {
            this.rootConfig = rootConfig;
            config = rootConfig.manga;
            this.clients = clients ?? new Dictionary<string, IMessageClient>();
            this.logger = logger;
        }

        public bool IsRunning
        {
            get { return timer != null; }
        }

        public bool Start()
        {
            if (!config.enabled)
            {
                logger.Info("漫画更新提醒未启用（manga.enabled = false）。");
                return false;
            }

            if (string.IsNullOrWhiteSpace(config.apiToken))
            {
                logger.Error("漫画更新提醒已启用，但 manga.apiToken / MANGA_API_TOKEN 为空。");
                return false;
            }

            try
            {
                pending = LoadState();
            }
            catch (Exception exception)
            {
                logger.Error("读取漫画通知状态失败: " + exception.Message);
                return false;
            }

            if (pending == null || !string.Equals(pending.phase, PhasePendingAck, StringComparison.Ordinal))
            {
                string validationError = ValidateSendTarget();
                if (validationError != null)
                {
                    logger.Error(validationError);
                    return false;
                }
            }

            int initialDelayMs = Math.Min(Math.Max(3000, config.intervalMs), 15000);
            timer = new Timer(Poll, null, initialDelayMs, config.intervalMs);
            logger.Info("漫画更新提醒已启动: channel=" + config.channel +
                ", intervalMs=" + config.intervalMs +
                ", state=" + (pending == null ? "empty" : pending.phase));
            return true;
        }

        public bool TriggerNow()
        {
            if (timer == null) return false;
            if (running != 0) return false;
            ThreadPool.QueueUserWorkItem(Poll);
            return true;
        }

        private void Poll(object unused)
        {
            RunOnce();
        }

        public void RunOnce()
        {
            if (Interlocked.CompareExchange(ref running, 1, 0) != 0) return;
            try
            {
                RunCycle();
            }
            catch (MangaApiException exception)
            {
                logger.Warn("漫画通知 API 请求失败: status=" + exception.StatusCode +
                    ", code=" + DisplayCode(exception.ApiCode) +
                    ", message=" + exception.Message);
            }
            catch (Exception exception)
            {
                logger.Warn("漫画通知检查失败: " + exception.Message);
            }
            finally
            {
                Interlocked.Exchange(ref running, 0);
            }
        }

        private void RunCycle()
        {
            MangaPendingState state = SnapshotState();
            if (state != null)
            {
                if (string.Equals(state.phase, PhasePendingAck, StringComparison.Ordinal))
                {
                    Acknowledge(state);
                    return;
                }
                if (string.Equals(state.phase, PhaseSending, StringComparison.Ordinal))
                {
                    SendPendingAndAcknowledge(state);
                    return;
                }

                logger.Warn("忽略无法识别的漫画通知状态阶段: " + DisplayValue(state.phase));
                ClearStateFile();
                ReplaceState(null);
            }

            Pull();
        }

        private void Pull()
        {
            MangaApiClient api = new MangaApiClient(config);
            Dictionary<string, object> response = api.Pull();
            if (!GetBool(response, "ok", false))
            {
                throw new InvalidOperationException("漫画 Pull 响应未返回 ok=true。");
            }

            bool hasUpdates = GetBool(response, "hasUpdates", false);
            if (!hasUpdates)
            {
                string reason = JsonUtil.GetString(response, "reason");
                int checkedSeries = (int)JsonUtil.GetLong(response, "checkedSeries", 0);
                logger.Info("漫画通知 Pull: reason=" + DisplayValue(reason) +
                    ", checkedSeries=" + checkedSeries);
                return;
            }

            if (!GetBool(response, "requiresAck", false))
            {
                throw new InvalidOperationException("漫画 Pull 有更新，但未返回 requiresAck=true。");
            }

            Dictionary<string, object> batch = JsonUtil.AsDictionary(
                response.ContainsKey("batch") ? response["batch"] : null);
            string text = JsonUtil.GetString(batch, "text");
            Dictionary<string, string> signatures = ToSignatures(
                response.ContainsKey("signatures") ? response["signatures"] : null);
            if (string.IsNullOrWhiteSpace(text))
            {
                throw new InvalidOperationException("漫画 Pull 的 batch.text 为空。");
            }
            if (signatures.Count == 0)
            {
                throw new InvalidOperationException("漫画 Pull 的 signatures 为空。");
            }

            MangaPendingState state = new MangaPendingState();
            state.version = 1;
            state.phase = PhaseSending;
            state.batchText = text;
            state.parts = SplitMessageText(text, config.maxMessageChars);
            state.signatures = signatures;
            state.sentParts = 0;
            state.createdAtUtc = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
            state.updatedAtUtc = state.createdAtUtc;

            SaveState(state);
            ReplaceState(state);
            logger.Info("漫画通知收到更新: signatures=" + signatures.Count +
                ", parts=" + state.parts.Count +
                ", channel=" + config.channel);

            SendPendingAndAcknowledge(state);
        }

        private void SendPendingAndAcknowledge(MangaPendingState state)
        {
            if (state.parts == null || state.parts.Count == 0)
            {
                state.parts = SplitMessageText(state.batchText, config.maxMessageChars);
            }
            if (state.sentParts < 0) state.sentParts = 0;
            if (state.sentParts > state.parts.Count) state.sentParts = state.parts.Count;

            IMessageClient client = GetSendClient();
            while (state.sentParts < state.parts.Count)
            {
                List<Dictionary<string, object>> message = CreateTextMessage(state.parts[state.sentParts]);
                client.SendGroupMessage(config.targetId, message, "", "");
                state.sentParts += 1;
                state.updatedAtUtc = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
                try
                {
                    SaveState(state);
                }
                catch (Exception exception)
                {
                    logger.Warn("漫画消息已发送，但发送进度落盘失败: part=" +
                        state.sentParts + "/" + state.parts.Count +
                        ", message=" + exception.Message);
                }
                logger.Info("漫画通知分段发送成功: part=" +
                    state.sentParts + "/" + state.parts.Count);
            }

            state.phase = PhasePendingAck;
            state.updatedAtUtc = DateTime.UtcNow.ToString("o", CultureInfo.InvariantCulture);
            SaveState(state);
            ReplaceState(state);
            Acknowledge(state);
        }

        private void Acknowledge(MangaPendingState state)
        {
            if (state.signatures == null || state.signatures.Count == 0)
            {
                throw new InvalidOperationException("待 ACK 状态中没有 signatures。");
            }

            MangaApiClient api = new MangaApiClient(config);
            Dictionary<string, object> response = api.Ack(state.signatures);
            if (!GetBool(response, "ok", false))
            {
                throw new InvalidOperationException("漫画 ACK 响应未返回 ok=true。");
            }

            int expected = state.signatures.Count;
            int ackedCount = (int)JsonUtil.GetLong(response, "ackedCount", 0);
            Dictionary<string, string> acked = ToSignatures(
                response.ContainsKey("acked") ? response["acked"] : null);
            object[] ignored = JsonUtil.AsArray(
                response.ContainsKey("ignored") ? response["ignored"] : null);

            if (acked.Count > 0 && ackedCount != acked.Count)
            {
                logger.Warn("漫画 ACK 的 ackedCount 与 acked 数量不一致: ackedCount=" +
                    ackedCount + ", acked=" + acked.Count);
            }

            string ignoredSummary = DescribeIgnored(ignored);
            bool complete = ackedCount >= expected || ackedCount + ignored.Length >= expected;
            if (!complete)
            {
                logger.Warn("漫画 ACK 尚未完整确认，将保留 pending-ack 重试: expected=" +
                    expected + ", ackedCount=" + ackedCount +
                    ", ignored=" + ignored.Length +
                    (ignoredSummary.Length == 0 ? "" : ", reasons=" + ignoredSummary));
                return;
            }

            logger.Info("漫画通知 ACK 已完成: ackedCount=" + ackedCount +
                ", ignored=" + ignored.Length +
                (ignoredSummary.Length == 0 ? "" : ", reasons=" + ignoredSummary));
            ReplaceState(null);
            ClearStateFile();
        }

        private void SaveState(MangaPendingState state)
        {
            lock (stateLock)
            {
                string path = ResolveStatePath();
                string directory = Path.GetDirectoryName(path);
                if (!string.IsNullOrEmpty(directory)) Directory.CreateDirectory(directory);

                string json = JsonUtil.Serialize(state);
                string temporary = path + ".tmp";
                File.WriteAllText(temporary, json, new UTF8Encoding(false));
                if (!File.Exists(path))
                {
                    File.Move(temporary, path);
                    return;
                }

                try
                {
                    File.Replace(temporary, path, null);
                }
                catch
                {
                    File.Copy(temporary, path, true);
                    try { File.Delete(temporary); }
                    catch { }
                }
            }
        }

        private MangaPendingState LoadState()
        {
            string path = ResolveStatePath();
            if (!File.Exists(path)) return null;

            string json = File.ReadAllText(path, Encoding.UTF8);
            MangaPendingState state = JsonUtil.NewSerializer().Deserialize<MangaPendingState>(json);
            if (state == null) throw new InvalidOperationException("状态文件内容为空。");
            state.phase = state.phase ?? "";
            state.batchText = state.batchText ?? "";
            state.parts = state.parts ?? new List<string>();
            state.signatures = state.signatures ?? new Dictionary<string, string>();
            if (string.Equals(state.phase, PhaseSending, StringComparison.Ordinal) &&
                state.parts.Count == 0 &&
                state.batchText.Length > 0)
            {
                state.parts = SplitMessageText(state.batchText, config.maxMessageChars);
            }
            return state;
        }

        private void ClearStateFile()
        {
            lock (stateLock)
            {
                string path = ResolveStatePath();
                try
                {
                    if (File.Exists(path)) File.Delete(path);
                }
                catch (Exception exception)
                {
                    logger.Warn("清除漫画通知状态文件失败: " + exception.Message);
                }
            }
        }

        private string ResolveStatePath()
        {
            string configured = string.IsNullOrWhiteSpace(config.stateFile)
                ? ".cache/manga-notifications.json"
                : config.stateFile;
            return Path.IsPathRooted(configured)
                ? configured
                : Path.Combine(AppPaths.DataDirectory, configured);
        }

        private string ValidateSendTarget()
        {
            if (string.IsNullOrWhiteSpace(config.targetId))
            {
                return "漫画更新提醒需要填写 manga.targetId / QQ_GROUP_ID。";
            }

            return ValidateChannel();
        }

        private string ValidateChannel()
        {
            IMessageClient ignored;
            if (!clients.TryGetValue(config.channel, out ignored))
            {
                return "漫画更新提醒找不到消息渠道: " + config.channel;
            }
            if (string.Equals(config.channel, "qqbot", StringComparison.Ordinal) &&
                !rootConfig.qqbot.enabled)
            {
                return "漫画更新提醒使用 QQ 官方渠道，但 qqbot.enabled 为 false。";
            }
            return null;
        }

        private IMessageClient GetSendClient()
        {
            string error = ValidateChannel();
            if (error != null) throw new InvalidOperationException(error);
            return clients[config.channel];
        }

        private MangaPendingState SnapshotState()
        {
            lock (stateLock) return pending;
        }

        private void ReplaceState(MangaPendingState state)
        {
            lock (stateLock) pending = state;
        }

        private static List<Dictionary<string, object>> CreateTextMessage(string text)
        {
            Dictionary<string, object> data = new Dictionary<string, object>();
            data["text"] = text;
            Dictionary<string, object> segment = new Dictionary<string, object>();
            segment["type"] = "text";
            segment["data"] = data;
            List<Dictionary<string, object>> message = new List<Dictionary<string, object>>();
            message.Add(segment);
            return message;
        }

        public static List<string> SplitMessageText(string text, int maxChars)
        {
            if (string.IsNullOrEmpty(text)) return new List<string>();
            int limit = Math.Max(1, maxChars);
            string normalized = text.Replace("\r\n", "\n").Replace('\r', '\n');
            List<string> parts = new List<string>();

            int offset = 0;
            while (offset < normalized.Length)
            {
                int remaining = normalized.Length - offset;
                if (remaining <= limit)
                {
                    parts.Add(normalized.Substring(offset));
                    break;
                }

                int length = limit;
                int newline = normalized.LastIndexOf('\n', offset + length - 1, length);
                if (newline >= offset + Math.Max(1, limit / 2))
                {
                    length = newline - offset + 1;
                }
                else
                {
                    int space = normalized.LastIndexOf(' ', offset + length - 1, length);
                    if (space >= offset + Math.Max(1, limit / 2))
                    {
                        length = space - offset + 1;
                    }
                }

                if (length <= 0) length = limit;
                if (length < limit && offset + length < normalized.Length &&
                    char.IsHighSurrogate(normalized[offset + length - 1]))
                {
                    length -= 1;
                }
                if (length <= 0) length = limit;

                string part = normalized.Substring(offset, length);
                if (part.Length > 0) parts.Add(part);
                offset += length;
            }

            return parts;
        }

        private static Dictionary<string, string> ToSignatures(object value)
        {
            Dictionary<string, string> result = new Dictionary<string, string>();
            Dictionary<string, object> source = value as Dictionary<string, object>;
            if (source == null) return result;
            foreach (KeyValuePair<string, object> item in source)
            {
                result[item.Key] = Convert.ToString(item.Value, CultureInfo.InvariantCulture);
            }
            return result;
        }

        private static string DescribeIgnored(object[] ignored)
        {
            List<string> reasons = new List<string>();
            for (int i = 0; i < ignored.Length; i++)
            {
                Dictionary<string, object> item = JsonUtil.AsDictionary(ignored[i]);
                string reason = JsonUtil.GetString(item, "reason");
                if (!string.IsNullOrEmpty(reason) && !reasons.Contains(reason))
                {
                    reasons.Add(reason);
                }
            }
            return string.Join(",", reasons.ToArray());
        }

        private static bool GetBool(Dictionary<string, object> source, string key, bool fallback)
        {
            if (source == null || !source.ContainsKey(key) || source[key] == null) return fallback;
            bool value;
            if (source[key] is bool) return (bool)source[key];
            return bool.TryParse(Convert.ToString(source[key], CultureInfo.InvariantCulture), out value)
                ? value
                : fallback;
        }

        private static string DisplayCode(string value)
        {
            return string.IsNullOrEmpty(value) ? "(none)" : value;
        }

        private static string DisplayValue(string value)
        {
            return string.IsNullOrEmpty(value) ? "(none)" : value;
        }

        public void Stop()
        {
            Timer current = timer;
            timer = null;
            if (current != null)
            {
                try { current.Dispose(); }
                catch { }
            }
        }

        private sealed class MangaApiClient
        {
            private readonly MangaNotificationSection config;

            public MangaApiClient(MangaNotificationSection config)
            {
                this.config = config;
            }

            public Dictionary<string, object> Pull()
            {
                return Request("/api/notifications/qq/pull", new Dictionary<string, object>());
            }

            public Dictionary<string, object> Ack(Dictionary<string, string> signatures)
            {
                Dictionary<string, object> body = new Dictionary<string, object>();
                body["signatures"] = signatures;
                return Request("/api/notifications/qq/ack", body);
            }

            private Dictionary<string, object> Request(string path, Dictionary<string, object> body)
            {
                string url = config.apiBaseUrl.TrimEnd('/') + path;
                string bodyText = JsonUtil.Serialize(body);
                byte[] payload = Encoding.UTF8.GetBytes(bodyText);
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
                request.Method = "POST";
                request.Accept = "application/json";
                request.UserAgent = "manga-notice/1.0";
                request.KeepAlive = false;
                request.ProtocolVersion = HttpVersion.Version11;
                request.ServicePoint.Expect100Continue = false;
                request.Timeout = Math.Max(1000, config.requestTimeoutMs);
                request.ReadWriteTimeout = Math.Max(1000, config.requestTimeoutMs);
                request.ContentType = "application/json; charset=utf-8";
                request.Headers[HttpRequestHeader.Authorization] = "Bearer " + config.apiToken;
                request.ContentLength = payload.Length;

                try
                {
                    using (Stream stream = request.GetRequestStream())
                    {
                        stream.Write(payload, 0, payload.Length);
                    }
                    using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                    {
                        return ReadJson(response);
                    }
                }
                catch (WebException exception)
                {
                    HttpWebResponse errorResponse = exception.Response as HttpWebResponse;
                    if (errorResponse == null)
                    {
                        throw new MangaApiException(
                            "漫画更新 API 网络错误: " + exception.Message,
                            0,
                            "",
                            exception);
                    }

                    int status = (int)errorResponse.StatusCode;
                    string code = "";
                    string detail = errorResponse.StatusDescription;
                    try
                    {
                        Dictionary<string, object> error = ReadJson(errorResponse);
                        code = JsonUtil.GetString(error, "code");
                        string message = JsonUtil.GetString(error, "error");
                        if (!string.IsNullOrEmpty(message)) detail = message;
                    }
                    catch
                    {
                    }
                    finally
                    {
                        try { errorResponse.Dispose(); }
                        catch { }
                    }

                    string suffix = string.IsNullOrEmpty(code) ? "" : " " + code;
                    throw new MangaApiException(
                        "HTTP " + status + suffix + ": " + detail,
                        status,
                        code,
                        exception);
                }
                catch (Exception exception)
                {
                    throw new MangaApiException(
                        "漫画更新 API 请求失败: " + exception.Message,
                        0,
                        "",
                        exception);
                }
            }

            private static Dictionary<string, object> ReadJson(HttpWebResponse response)
            {
                using (Stream stream = response.GetResponseStream())
                {
                    if (stream == null) return new Dictionary<string, object>();
                    using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                    {
                        string text = reader.ReadToEnd();
                        if (string.IsNullOrWhiteSpace(text)) return new Dictionary<string, object>();
                        Dictionary<string, object> result =
                            JsonUtil.NewSerializer().Deserialize<Dictionary<string, object>>(text);
                        return result ?? new Dictionary<string, object>();
                    }
                }
            }
        }
    }
}
