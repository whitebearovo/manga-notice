using System;
using System.Collections.Generic;

namespace MangaNotice
{
    public sealed class BotRuntime
    {
        private readonly AppConfig config;
        private readonly AppLogger logger;
        private readonly OneBotClient oneBotClient;
        private readonly QQBotClient qqBotClient;
        private readonly Dictionary<string, IMessageClient> clients;
        private MangaNotificationMonitor mangaMonitor;

        public BotRuntime(AppConfig config, AppLogger logger)
        {
            this.config = config;
            this.logger = logger;
            oneBotClient = new OneBotClient(config.onebot, logger);
            qqBotClient = new QQBotClient(config.qqbot, logger);
            clients = new Dictionary<string, IMessageClient>();
            clients["onebot"] = oneBotClient;
            clients["qqbot"] = qqBotClient;
        }

        public AppConfig Config
        {
            get { return config; }
        }

        public bool IsRunning { get; private set; }

        public string ProtocolBadge
        {
            get
            {
                return string.Equals(config.manga.channel, "onebot", StringComparison.Ordinal)
                    ? "ONEBOT v11"
                    : "QQ 官方 HTTP";
            }
        }

        public string ChannelSummary
        {
            get
            {
                if (string.Equals(config.manga.channel, "onebot", StringComparison.Ordinal))
                {
                    string target = string.IsNullOrEmpty(config.manga.targetId) ? "未填写群号" : "群 " + config.manga.targetId;
                    return "OneBot  " + oneBotClient.Endpoint + Environment.NewLine + target;
                }

                string openId = string.IsNullOrEmpty(config.manga.targetId)
                    ? "未填写 group_openid"
                    : "群 " + ShortenId(config.manga.targetId);
                return "QQ 官方  " + qqBotClient.StatusText + Environment.NewLine + openId;
            }
        }

        public string ScheduleSummary
        {
            get
            {
                int seconds = Math.Max(1, config.manga.intervalMs / 1000);
                string host = config.manga.apiBaseUrl;
                Uri parsed;
                if (Uri.TryCreate(config.manga.apiBaseUrl, UriKind.Absolute, out parsed))
                {
                    host = parsed.Host;
                }
                return "每 " + seconds + " 秒轮询  ·  " + host;
            }
        }

        public void Start()
        {
            if (IsRunning) return;

            if (string.Equals(config.manga.channel, "onebot", StringComparison.Ordinal))
            {
                oneBotClient.Start();
            }
            else
            {
                qqBotClient.Start();
            }

            mangaMonitor = new MangaNotificationMonitor(config, clients, logger);
            bool started = mangaMonitor.Start();
            if (!started)
            {
                mangaMonitor = null;
                StopActiveChannel();
                throw new InvalidOperationException("漫画更新提醒未启动，请检查日志与 config.json 配置。");
            }

            IsRunning = true;
            logger.Info("漫画更新提醒 Bot 已就绪。");
        }

        public bool TriggerCheckNow()
        {
            if (!IsRunning || mangaMonitor == null) return false;
            return mangaMonitor.TriggerNow();
        }

        public void Stop()
        {
            if (!IsRunning && mangaMonitor == null) return;
            if (mangaMonitor != null)
            {
                mangaMonitor.Stop();
                mangaMonitor = null;
            }
            StopActiveChannel();
            IsRunning = false;
            logger.Info("漫画更新提醒 Bot 已停止。");
        }

        private void StopActiveChannel()
        {
            try { qqBotClient.Stop(); }
            catch (Exception exception) { logger.Warn("停止 QQ 官方 HTTP 客户端时出错: " + exception.Message); }
            try { oneBotClient.Stop(); }
            catch (Exception exception) { logger.Warn("停止 OneBot 服务时出错: " + exception.Message); }
        }

        private static string ShortenId(string value)
        {
            if (string.IsNullOrEmpty(value) || value.Length <= 16) return value;
            return value.Substring(0, 8) + "..." + value.Substring(value.Length - 6);
        }
    }
}
