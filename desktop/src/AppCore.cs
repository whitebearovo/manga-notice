using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Web.Script.Serialization;

namespace MangaNotice
{
    public sealed class LogEntry
    {
        public DateTime Timestamp { get; set; }
        public string Level { get; set; }
        public string Message { get; set; }
    }

    public sealed class AppLogger : IDisposable
    {
        private readonly object writeLock = new object();

        public event Action<LogEntry> EntryWritten;

        public AppLogger()
        {
            Directory.CreateDirectory(AppPaths.LogsDirectory);
        }

        public void Debug(string message) { Write("DEBUG", message); }
        public void Info(string message) { Write("INFO", message); }
        public void Warn(string message) { Write("WARN", message); }
        public void Error(string message) { Write("ERROR", message); }

        public void Write(string level, string message)
        {
            LogEntry entry = new LogEntry();
            entry.Timestamp = DateTime.Now;
            entry.Level = level;
            entry.Message = message == null ? "" : message;

            string line = string.Format(
                "{0:yyyy-MM-dd HH:mm:ss.fff} {1,-5} {2}\r\n",
                entry.Timestamp,
                entry.Level,
                entry.Message);

            lock (writeLock)
            {
                try
                {
                    string filePath = Path.Combine(
                        AppPaths.LogsDirectory,
                        string.Format("manga-notice-{0:yyyyMMdd}.log", entry.Timestamp));
                    File.AppendAllText(filePath, line, new UTF8Encoding(false));
                }
                catch
                {
                }
            }

            Action<LogEntry> handler = EntryWritten;
            if (handler != null)
            {
                try { handler(entry); }
                catch { }
            }
        }

        public void Dispose()
        {
        }
    }

    public static class AppPaths
    {
        public static readonly string BaseDirectory;
        public static readonly string DataDirectory;
        public static readonly string ConfigPath;
        public static readonly string LogsDirectory;

        static AppPaths()
        {
            BaseDirectory = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
            DataDirectory = IsWritableDirectory(BaseDirectory)
                ? BaseDirectory
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MangaNotice");

            Directory.CreateDirectory(DataDirectory);
            ConfigPath = Path.Combine(DataDirectory, "config.json");
            LogsDirectory = Path.Combine(DataDirectory, "logs");
            Directory.CreateDirectory(LogsDirectory);
        }

        private static bool IsWritableDirectory(string directory)
        {
            try
            {
                string probe = Path.Combine(directory, ".write-test-" + Guid.NewGuid().ToString("N") + ".tmp");
                File.WriteAllText(probe, "test");
                File.Delete(probe);
                return true;
            }
            catch
            {
                return false;
            }
        }
    }

    public sealed class MangaNotificationSection
    {
        public bool enabled { get; set; }
        public string apiBaseUrl { get; set; }
        public string apiToken { get; set; }
        public string channel { get; set; }
        public string targetType { get; set; }
        public string targetId { get; set; }
        public int intervalMs { get; set; }
        public int requestTimeoutMs { get; set; }
        public int maxMessageChars { get; set; }
        public string stateFile { get; set; }
    }

    public sealed class QQBotSection
    {
        public bool enabled { get; set; }
        public string appId { get; set; }
        public string clientSecret { get; set; }
        public string apiBaseUrl { get; set; }
        public int actionTimeoutMs { get; set; }
    }

    public sealed class OneBotSection
    {
        public string mode { get; set; }
        public string host { get; set; }
        public int port { get; set; }
        public string path { get; set; }
        public string accessToken { get; set; }
        public string forwardUrl { get; set; }
        public int actionTimeoutMs { get; set; }
    }

    public sealed class AppConfig
    {
        public MangaNotificationSection manga { get; set; }
        public QQBotSection qqbot { get; set; }
        public OneBotSection onebot { get; set; }

        public static AppConfig LoadOrCreate(string path)
        {
            if (!File.Exists(path))
            {
                AppConfig created = CreateDefault();
                created.Save(path);
                return created;
            }

            JavaScriptSerializer serializer = JsonUtil.NewSerializer();
            AppConfig config = serializer.Deserialize<AppConfig>(File.ReadAllText(path, Encoding.UTF8));
            if (config == null)
            {
                throw new InvalidOperationException("config.json could not be parsed.");
            }
            config.ApplyDefaults();
            return config;
        }

        public void Save(string path)
        {
            File.WriteAllText(path, JsonUtil.SerializeIndented(this), new UTF8Encoding(false));
        }

        public static AppConfig CreateDefault()
        {
            AppConfig config = new AppConfig();

            config.manga = new MangaNotificationSection();
            config.manga.enabled = true;
            config.manga.apiBaseUrl = "https://yoru-manga-reader.pages.dev";
            config.manga.apiToken = "";
            config.manga.channel = "qqbot";
            config.manga.targetType = "group";
            config.manga.targetId = "";
            config.manga.intervalMs = 180000;
            config.manga.requestTimeoutMs = 15000;
            config.manga.maxMessageChars = 1800;
            config.manga.stateFile = ".cache/manga-notifications.json";

            config.qqbot = new QQBotSection();
            config.qqbot.enabled = true;
            config.qqbot.appId = "";
            config.qqbot.clientSecret = "";
            config.qqbot.apiBaseUrl = "https://api.bot.qq.com";
            config.qqbot.actionTimeoutMs = 15000;

            config.onebot = new OneBotSection();
            config.onebot.mode = "reverse";
            config.onebot.host = "127.0.0.1";
            config.onebot.port = 3002;
            config.onebot.path = "/onebot/v11/ws";
            config.onebot.accessToken = "";
            config.onebot.forwardUrl = "ws://127.0.0.1:3000/";
            config.onebot.actionTimeoutMs = 15000;

            return config;
        }

        public void ApplyDefaults()
        {
            AppConfig defaults = CreateDefault();
            if (manga == null) manga = defaults.manga;
            if (qqbot == null) qqbot = defaults.qqbot;
            if (onebot == null) onebot = defaults.onebot;

            if (manga.apiBaseUrl == null || manga.apiBaseUrl.Trim().Length == 0)
                manga.apiBaseUrl = defaults.manga.apiBaseUrl;
            if (manga.apiToken == null) manga.apiToken = "";
            if (manga.channel == null || manga.channel.Trim().Length == 0)
                manga.channel = defaults.manga.channel;
            if (manga.targetType == null || manga.targetType.Trim().Length == 0)
                manga.targetType = defaults.manga.targetType;
            if (manga.targetId == null) manga.targetId = "";
            if (manga.intervalMs < 30000) manga.intervalMs = defaults.manga.intervalMs;
            if (manga.requestTimeoutMs < 1000) manga.requestTimeoutMs = defaults.manga.requestTimeoutMs;
            if (manga.maxMessageChars < 500) manga.maxMessageChars = defaults.manga.maxMessageChars;
            if (manga.stateFile == null || manga.stateFile.Trim().Length == 0)
                manga.stateFile = defaults.manga.stateFile;

            if (qqbot.appId == null) qqbot.appId = "";
            if (qqbot.clientSecret == null) qqbot.clientSecret = "";
            if (qqbot.apiBaseUrl == null || qqbot.apiBaseUrl.Trim().Length == 0)
                qqbot.apiBaseUrl = defaults.qqbot.apiBaseUrl;
            if (qqbot.actionTimeoutMs < 1000) qqbot.actionTimeoutMs = defaults.qqbot.actionTimeoutMs;

            if (onebot.mode == null || onebot.mode.Trim().Length == 0) onebot.mode = defaults.onebot.mode;
            if (onebot.host == null || onebot.host.Trim().Length == 0) onebot.host = defaults.onebot.host;
            if (onebot.port <= 0) onebot.port = defaults.onebot.port;
            if (onebot.path == null || onebot.path.Trim().Length == 0) onebot.path = defaults.onebot.path;
            if (onebot.accessToken == null) onebot.accessToken = "";
            if (onebot.forwardUrl == null) onebot.forwardUrl = defaults.onebot.forwardUrl;
            if (onebot.actionTimeoutMs < 1000) onebot.actionTimeoutMs = defaults.onebot.actionTimeoutMs;

            ApplyEnvironmentOverrides();

            manga.apiBaseUrl = manga.apiBaseUrl.Trim().TrimEnd('/');
            manga.apiToken = manga.apiToken.Trim();
            manga.channel = manga.channel.Trim().ToLowerInvariant();
            manga.targetType = manga.targetType.Trim().ToLowerInvariant();
            manga.targetId = manga.targetId.Trim();
            qqbot.appId = qqbot.appId.Trim();
            qqbot.clientSecret = qqbot.clientSecret.Trim();
            qqbot.apiBaseUrl = qqbot.apiBaseUrl.Trim().TrimEnd('/');
            onebot.mode = (onebot.mode ?? "reverse").Trim().ToLowerInvariant();
            if (!onebot.path.StartsWith("/", StringComparison.Ordinal)) onebot.path = "/" + onebot.path;

            if (manga.channel != "qqbot" && manga.channel != "onebot")
                throw new InvalidOperationException("manga.channel must be qqbot or onebot.");
            if (manga.targetType != "group")
                throw new InvalidOperationException("manga.targetType must be group.");
        }

        private void ApplyEnvironmentOverrides()
        {
            string enabled = Environment.GetEnvironmentVariable("MANGA_NOTIFICATIONS_ENABLED");
            if (!string.IsNullOrWhiteSpace(enabled))
            {
                manga.enabled = ParseEnvironmentBool(enabled, manga.enabled);
            }

            string apiBaseUrl = Environment.GetEnvironmentVariable("MANGA_API_BASE_URL");
            if (!string.IsNullOrWhiteSpace(apiBaseUrl)) manga.apiBaseUrl = apiBaseUrl.Trim();

            string apiToken = Environment.GetEnvironmentVariable("MANGA_API_TOKEN");
            if (!string.IsNullOrWhiteSpace(apiToken)) manga.apiToken = apiToken.Trim();

            string channel = Environment.GetEnvironmentVariable("MANGA_CHANNEL");
            if (!string.IsNullOrWhiteSpace(channel)) manga.channel = channel.Trim();

            string targetId = Environment.GetEnvironmentVariable("MANGA_TARGET_ID");
            if (string.IsNullOrWhiteSpace(targetId))
            {
                targetId = Environment.GetEnvironmentVariable("QQ_GROUP_ID");
            }
            if (!string.IsNullOrWhiteSpace(targetId)) manga.targetId = targetId.Trim();

            string intervalMs = Environment.GetEnvironmentVariable("MANGA_INTERVAL_MS");
            int parsedInterval;
            if (!string.IsNullOrWhiteSpace(intervalMs) && int.TryParse(intervalMs.Trim(), out parsedInterval))
            {
                manga.intervalMs = Math.Max(30000, parsedInterval);
            }

            string qqEnabled = Environment.GetEnvironmentVariable("QQBOT_OFFICIAL_ENABLED");
            if (!string.IsNullOrWhiteSpace(qqEnabled))
            {
                qqbot.enabled = ParseEnvironmentBool(qqEnabled, qqbot.enabled);
            }

            string appId = Environment.GetEnvironmentVariable("QQBOT_APP_ID");
            if (!string.IsNullOrWhiteSpace(appId)) qqbot.appId = appId.Trim();

            string clientSecret = Environment.GetEnvironmentVariable("QQBOT_CLIENT_SECRET");
            if (!string.IsNullOrWhiteSpace(clientSecret)) qqbot.clientSecret = clientSecret.Trim();

            string qqApiBaseUrl = Environment.GetEnvironmentVariable("QQBOT_API_BASE_URL");
            if (!string.IsNullOrWhiteSpace(qqApiBaseUrl)) qqbot.apiBaseUrl = qqApiBaseUrl.Trim();

            string onebotToken = Environment.GetEnvironmentVariable("ONEBOT_ACCESS_TOKEN");
            if (string.IsNullOrWhiteSpace(onebotToken))
            {
                onebotToken = Environment.GetEnvironmentVariable("QQBOT_ACCESS_TOKEN");
            }
            if (!string.IsNullOrWhiteSpace(onebotToken)) onebot.accessToken = onebotToken;

            string onebotPort = Environment.GetEnvironmentVariable("ONEBOT_PORT");
            if (string.IsNullOrWhiteSpace(onebotPort))
            {
                onebotPort = Environment.GetEnvironmentVariable("QQBOT_PORT");
            }
            int parsedPort;
            if (!string.IsNullOrWhiteSpace(onebotPort) && int.TryParse(onebotPort.Trim(), out parsedPort) && parsedPort > 0)
            {
                onebot.port = parsedPort;
            }
        }

        private static bool ParseEnvironmentBool(string value, bool fallback)
        {
            bool parsed;
            if (bool.TryParse(value, out parsed)) return parsed;
            string normalized = value.Trim().ToLowerInvariant();
            if (normalized == "1" || normalized == "yes") return true;
            if (normalized == "0" || normalized == "no") return false;
            return fallback;
        }
    }

    internal static class JsonUtil
    {
        public static JavaScriptSerializer NewSerializer()
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 64 * 1024 * 1024;
            serializer.RecursionLimit = 100;
            return serializer;
        }

        public static Dictionary<string, object> DeserializeObject(string json)
        {
            Dictionary<string, object> value = NewSerializer().Deserialize<Dictionary<string, object>>(json);
            return value ?? new Dictionary<string, object>();
        }

        public static string Serialize(object value)
        {
            return NewSerializer().Serialize(value);
        }

        public static string SerializeIndented(object value)
        {
            return FormatJson(Serialize(value));
        }

        private static string FormatJson(string json)
        {
            StringBuilder output = new StringBuilder(json.Length + 256);
            int depth = 0;
            bool inString = false;
            bool escaped = false;

            for (int i = 0; i < json.Length; i++)
            {
                char current = json[i];
                if (inString)
                {
                    output.Append(current);
                    if (escaped) escaped = false;
                    else if (current == '\\') escaped = true;
                    else if (current == '"') inString = false;
                    continue;
                }

                if (current == '"')
                {
                    inString = true;
                    output.Append(current);
                    continue;
                }

                if (current == '{' || current == '[')
                {
                    output.Append(current);
                    char next = NextNonWhitespace(json, i + 1);
                    char closing = current == '{' ? '}' : ']';
                    if (next != closing)
                    {
                        depth++;
                        AppendIndent(output, depth);
                    }
                    continue;
                }

                if (current == '}' || current == ']')
                {
                    char previous = PreviousNonWhitespace(json, i - 1);
                    char opening = current == '}' ? '{' : '[';
                    if (previous != opening)
                    {
                        depth--;
                        AppendIndent(output, depth);
                    }
                    output.Append(current);
                    continue;
                }

                if (current == ',')
                {
                    output.Append(current);
                    AppendIndent(output, depth);
                    continue;
                }

                if (current == ':')
                {
                    output.Append(": ");
                    continue;
                }

                if (!char.IsWhiteSpace(current)) output.Append(current);
            }

            return output.ToString();
        }

        private static char NextNonWhitespace(string json, int index)
        {
            while (index < json.Length)
            {
                if (!char.IsWhiteSpace(json[index])) return json[index];
                index++;
            }
            return '\0';
        }

        private static char PreviousNonWhitespace(string json, int index)
        {
            while (index >= 0)
            {
                if (!char.IsWhiteSpace(json[index])) return json[index];
                index--;
            }
            return '\0';
        }

        private static void AppendIndent(StringBuilder output, int depth)
        {
            output.Append(Environment.NewLine);
            output.Append(' ', depth * 2);
        }

        public static string GetString(Dictionary<string, object> source, string key)
        {
            if (source == null || !source.ContainsKey(key) || source[key] == null) return "";
            return Convert.ToString(source[key], System.Globalization.CultureInfo.InvariantCulture);
        }

        public static long GetLong(Dictionary<string, object> source, string key, long fallback)
        {
            if (source == null || !source.ContainsKey(key) || source[key] == null) return fallback;
            long value;
            return long.TryParse(Convert.ToString(source[key], System.Globalization.CultureInfo.InvariantCulture), out value) ? value : fallback;
        }

        public static Dictionary<string, object> AsDictionary(object value)
        {
            return value as Dictionary<string, object> ?? new Dictionary<string, object>();
        }

        public static object[] AsArray(object value)
        {
            return value as object[] ?? new object[0];
        }
    }
}
