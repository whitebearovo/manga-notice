using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Text;

namespace MangaNotice
{
    public sealed class QQBotApiException : Exception
    {
        public int StatusCode { get; private set; }
        public string ApiCode { get; private set; }

        public QQBotApiException(string message, int statusCode, string apiCode, Exception innerException)
            : base(message, innerException)
        {
            StatusCode = statusCode;
            ApiCode = apiCode ?? "";
        }
    }

    /// <summary>
    /// HTTP-only QQ Official Bot client.
    /// Does not connect to the Gateway WebSocket so it can share an appId with another bot safely.
    /// </summary>
    public sealed class QQBotClient : IMessageClient
    {
        private readonly QQBotSection config;
        private readonly AppLogger logger;
        private readonly object tokenLock = new object();
        private string accessToken = "";
        private DateTime accessTokenExpiresAtUtc = DateTime.MinValue;

        static QQBotClient()
        {
            ServicePointManager.Expect100Continue = false;
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        }

        public QQBotClient(QQBotSection config, AppLogger logger)
        {
            this.config = config;
            this.logger = logger;
        }

        public string ChannelName
        {
            get { return "qqbot"; }
        }

        public bool IsRunning { get; private set; }

        public string StatusText
        {
            get
            {
                if (!config.enabled) return "未启用";
                return IsRunning ? "HTTP API 就绪 (免 WebSocket)" : "已停止";
            }
        }

        public void Start()
        {
            if (!config.enabled)
            {
                logger.Info("QQ 官方 Bot HTTP 渠道未启用。");
                IsRunning = false;
                return;
            }
            if (string.IsNullOrWhiteSpace(config.appId) || string.IsNullOrWhiteSpace(config.clientSecret))
            {
                throw new InvalidOperationException(
                    "qqbot.enabled 为 true，但 qqbot.appId 或 qqbot.clientSecret 为空。");
            }

            IsRunning = true;
            logger.Info("QQ 官方 Bot HTTP 客户端已就绪（免 WebSocket 模式）: appId=" + config.appId);
        }

        public void Stop()
        {
            if (!IsRunning) return;
            IsRunning = false;
            logger.Info("QQ 官方 Bot HTTP 客户端已停止。");
        }

        public Dictionary<string, object> SendGroupMessage(
            string groupId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo)
        {
            return SendOfficialMessage("group", groupId, message);
        }

        public Dictionary<string, object> SendPrivateMessage(
            string userId,
            List<Dictionary<string, object>> message,
            string selfId,
            string replyTo)
        {
            return SendOfficialMessage("private", userId, message);
        }

        private Dictionary<string, object> SendOfficialMessage(
            string targetType,
            string targetId,
            List<Dictionary<string, object>> message)
        {
            if (!config.enabled)
            {
                throw new InvalidOperationException("QQ 官方 Bot 渠道未启用（qqbot.enabled=false）。");
            }
            if (string.IsNullOrWhiteSpace(config.appId) || string.IsNullOrWhiteSpace(config.clientSecret))
            {
                throw new InvalidOperationException("QQ 官方 Bot 未配置 appId 或 clientSecret。");
            }

            string text = ExtractText(message);
            if (text.Length == 0)
            {
                return new Dictionary<string, object>();
            }

            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["msg_type"] = 0;
            payload["content"] = text;
            return PostMessage(targetType, targetId, payload);
        }

        private static string ExtractText(List<Dictionary<string, object>> message)
        {
            if (message == null || message.Count == 0) return "";
            StringBuilder builder = new StringBuilder();
            for (int i = 0; i < message.Count; i++)
            {
                Dictionary<string, object> segment = message[i];
                if (segment == null) continue;
                string type = JsonUtil.GetString(segment, "type");
                if (!string.Equals(type, "text", StringComparison.Ordinal)) continue;
                Dictionary<string, object> data = JsonUtil.AsDictionary(
                    segment.ContainsKey("data") ? segment["data"] : null);
                builder.Append(JsonUtil.GetString(data, "text"));
            }
            return builder.ToString().Trim();
        }

        private Dictionary<string, object> PostMessage(
            string targetType,
            string targetId,
            Dictionary<string, object> payload)
        {
            string scope = string.Equals(targetType, "group", StringComparison.Ordinal)
                ? "groups"
                : "users";
            return ApiRequest(
                "POST",
                "/v2/" + scope + "/" + Uri.EscapeDataString(targetId) + "/messages",
                payload,
                true,
                true);
        }

        private string EnsureAccessToken(bool force)
        {
            lock (tokenLock)
            {
                if (!force &&
                    !string.IsNullOrEmpty(accessToken) &&
                    DateTime.UtcNow < accessTokenExpiresAtUtc.AddMinutes(-1))
                {
                    return accessToken;
                }

                Dictionary<string, object> body = new Dictionary<string, object>();
                body["appId"] = config.appId;
                body["clientSecret"] = config.clientSecret;
                Dictionary<string, object> response = ApiRequest(
                    "POST",
                    "/app/getAppAccessToken",
                    body,
                    false,
                    false);
                string token = JsonUtil.GetString(response, "access_token");
                if (string.IsNullOrEmpty(token))
                {
                    throw new QQBotApiException(
                        "QQ 官方 access token 响应缺少 access_token。",
                        200,
                        JsonUtil.GetString(response, "code"),
                        null);
                }

                long expiresIn = JsonUtil.GetLong(response, "expires_in", 7200);
                accessToken = token;
                accessTokenExpiresAtUtc = DateTime.UtcNow.AddSeconds(Math.Max(60, expiresIn));
                logger.Info("QQ 官方 Bot access token 已刷新。");
                return accessToken;
            }
        }

        private Dictionary<string, object> ApiRequest(
            string method,
            string path,
            Dictionary<string, object> body,
            bool authenticated,
            bool retryAuth)
        {
            string authorization = authenticated ? "QQBot " + EnsureAccessToken(false) : "";
            string bodyText = body == null ? "" : JsonUtil.Serialize(body);
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(config.apiBaseUrl + path);
            request.Method = method;
            request.Accept = "application/json";
            request.UserAgent = "manga-notice/1.0";
            request.KeepAlive = false;
            request.ProtocolVersion = HttpVersion.Version11;
            request.ServicePoint.Expect100Continue = false;
            request.Timeout = Math.Max(5000, config.actionTimeoutMs);
            request.ReadWriteTimeout = Math.Max(5000, config.actionTimeoutMs);
            request.ContentType = "application/json; charset=utf-8";
            if (authenticated) request.Headers[HttpRequestHeader.Authorization] = authorization;

            if (bodyText.Length > 0)
            {
                byte[] payload = Encoding.UTF8.GetBytes(bodyText);
                request.ContentLength = payload.Length;
                using (Stream stream = request.GetRequestStream())
                {
                    stream.Write(payload, 0, payload.Length);
                }
            }

            try
            {
                using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                {
                    Dictionary<string, object> data = ReadJsonResponse(response);
                    string apiCode = JsonUtil.GetString(data, "err_code");
                    if (string.IsNullOrEmpty(apiCode)) apiCode = JsonUtil.GetString(data, "code");
                    if (!string.IsNullOrEmpty(apiCode) && apiCode != "0")
                    {
                        throw new QQBotApiException(
                            "QQ 官方 API " + method + " " + path + " 失败: " +
                            FirstNonEmpty(JsonUtil.GetString(data, "message"), apiCode),
                            (int)response.StatusCode,
                            apiCode,
                            null);
                    }
                    return data;
                }
            }
            catch (WebException exception)
            {
                HttpWebResponse errorResponse = exception.Response as HttpWebResponse;
                int status = errorResponse == null ? 0 : (int)errorResponse.StatusCode;
                string apiCode = "";
                string detail = exception.Message + " (status=" + exception.Status + ")";
                if (errorResponse != null)
                {
                    try
                    {
                        Dictionary<string, object> errorData = ReadJsonResponse(errorResponse);
                        apiCode = FirstNonEmpty(
                            JsonUtil.GetString(errorData, "err_code"),
                            JsonUtil.GetString(errorData, "code"));
                        detail = FirstNonEmpty(
                            JsonUtil.GetString(errorData, "message"),
                            JsonUtil.GetString(errorData, "msg"),
                            detail);
                    }
                    finally
                    {
                        errorResponse.Dispose();
                    }
                }

                if (authenticated && retryAuth && status == 401)
                {
                    EnsureAccessToken(true);
                    return ApiRequest(method, path, body, authenticated, false);
                }

                throw new QQBotApiException(
                    "QQ 官方 API " + method + " " + path + " 失败: " + detail,
                    status,
                    apiCode,
                    exception);
            }
        }

        private static Dictionary<string, object> ReadJsonResponse(HttpWebResponse response)
        {
            using (Stream stream = response.GetResponseStream())
            {
                if (stream == null) return new Dictionary<string, object>();
                using (StreamReader reader = new StreamReader(stream, Encoding.UTF8))
                {
                    string text = reader.ReadToEnd();
                    if (string.IsNullOrWhiteSpace(text)) return new Dictionary<string, object>();
                    try
                    {
                        return JsonUtil.DeserializeObject(text);
                    }
                    catch (Exception exception)
                    {
                        throw new QQBotApiException(
                            "QQ 官方 API 返回了无效 JSON。",
                            (int)response.StatusCode,
                            "",
                            exception);
                    }
                }
            }
        }

        private static string FirstNonEmpty(params string[] values)
        {
            for (int i = 0; i < values.Length; i++)
            {
                if (!string.IsNullOrEmpty(values[i])) return values[i];
            }
            return "";
        }
    }
}
