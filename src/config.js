import fs from "node:fs";
import path from "node:path";

const defaults = {
  manga: {
    enabled: true,
    apiBaseUrl: "https://yoru-manga-reader.pages.dev",
    apiToken: "",
    channel: "qqbot",
    targetType: "group",
    targetId: "",
    intervalMs: 180000,
    requestTimeoutMs: 15000,
    maxMessageChars: 1800,
    stateFile: ".cache/manga-notifications.json",
  },
  qqbot: {
    enabled: true,
    appId: "",
    clientSecret: "",
    apiBaseUrl: "https://api.bot.qq.com",
    actionTimeoutMs: 15000,
  },
  onebot: {
    mode: "reverse",
    host: "127.0.0.1",
    port: 3002,
    path: "/onebot/v11/ws",
    accessToken: "",
    forwardUrl: "ws://127.0.0.1:3000/",
    actionTimeoutMs: 15000,
  },
};

function parseNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBool(value) {
  return !["0", "false", "no"].includes(String(value).trim().toLowerCase());
}

const ENV_ONLY_TRIGGER_KEYS = [
  "MANGA_API_TOKEN",
  "MANGA_TARGET_ID",
  "QQ_GROUP_ID",
  "QQBOT_APP_ID",
  "MANGA_NOTIFICATIONS_ENABLED",
  "MANGA_CHANNEL",
  "MANGA_STATE_FILE",
];

function hasEnvConfig() {
  return ENV_ONLY_TRIGGER_KEYS.some((key) => process.env[key] !== undefined && process.env[key] !== "");
}

export function loadConfig({ rootDir = process.cwd(), configPath } = {}) {
  const explicitPath = configPath ?? process.env.MANGA_NOTICE_CONFIG ?? process.env.QQBOT_CONFIG;
  const resolvedPath = explicitPath ?? path.join(rootDir, "config.json");

  let raw;
  if (!fs.existsSync(resolvedPath)) {
    if (explicitPath) {
      throw new Error(`Missing ${resolvedPath}.`);
    }
    if (!hasEnvConfig()) {
      throw new Error(
        `Missing ${resolvedPath}. Run "npm run init" first, or configure via environment variables.`,
      );
    }
    raw = {};
  } else {
    raw = JSON.parse(fs.readFileSync(resolvedPath, "utf8").replace(/^\uFEFF/, ""));
  }

  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Configuration root must be a JSON object");
  }

  const config = {
    rootDir,
    configPath: resolvedPath,
    manga: { ...defaults.manga, ...raw.manga },
    qqbot: { ...defaults.qqbot, ...raw.qqbot },
    onebot: { ...defaults.onebot, ...raw.onebot },
  };

  if (process.env.MANGA_NOTIFICATIONS_ENABLED !== undefined) {
    config.manga.enabled = parseBool(process.env.MANGA_NOTIFICATIONS_ENABLED);
  }
  if (process.env.MANGA_API_BASE_URL) {
    config.manga.apiBaseUrl = process.env.MANGA_API_BASE_URL;
  }
  if (process.env.MANGA_API_TOKEN) {
    config.manga.apiToken = process.env.MANGA_API_TOKEN;
  }
  if (process.env.MANGA_CHANNEL) {
    config.manga.channel = process.env.MANGA_CHANNEL;
  }
  if (process.env.MANGA_TARGET_ID || process.env.QQ_GROUP_ID) {
    config.manga.targetId = process.env.MANGA_TARGET_ID || process.env.QQ_GROUP_ID;
  }
  if (process.env.MANGA_INTERVAL_MS !== undefined) {
    config.manga.intervalMs = parseNumber(process.env.MANGA_INTERVAL_MS, config.manga.intervalMs);
  }
  if (process.env.MANGA_REQUEST_TIMEOUT_MS !== undefined) {
    config.manga.requestTimeoutMs = parseNumber(
      process.env.MANGA_REQUEST_TIMEOUT_MS,
      config.manga.requestTimeoutMs,
    );
  }
  if (process.env.MANGA_MAX_MESSAGE_CHARS !== undefined) {
    config.manga.maxMessageChars = parseNumber(
      process.env.MANGA_MAX_MESSAGE_CHARS,
      config.manga.maxMessageChars,
    );
  }
  if (process.env.MANGA_STATE_FILE) {
    config.manga.stateFile = process.env.MANGA_STATE_FILE;
  }

  if (process.env.QQBOT_OFFICIAL_ENABLED !== undefined) {
    config.qqbot.enabled = parseBool(process.env.QQBOT_OFFICIAL_ENABLED);
  }
  if (process.env.QQBOT_APP_ID) {
    config.qqbot.appId = process.env.QQBOT_APP_ID;
  }
  if (process.env.QQBOT_CLIENT_SECRET) {
    config.qqbot.clientSecret = process.env.QQBOT_CLIENT_SECRET;
  }
  if (process.env.QQBOT_API_BASE_URL) {
    config.qqbot.apiBaseUrl = process.env.QQBOT_API_BASE_URL;
  }

  if (process.env.ONEBOT_MODE) {
    config.onebot.mode = process.env.ONEBOT_MODE;
  }
  if (process.env.ONEBOT_HOST) {
    config.onebot.host = process.env.ONEBOT_HOST;
  }
  if (process.env.ONEBOT_PATH) {
    config.onebot.path = process.env.ONEBOT_PATH;
  }
  if (process.env.ONEBOT_ACCESS_TOKEN || process.env.QQBOT_ACCESS_TOKEN) {
    config.onebot.accessToken = process.env.ONEBOT_ACCESS_TOKEN || process.env.QQBOT_ACCESS_TOKEN;
  }
  if (process.env.ONEBOT_FORWARD_URL || process.env.QQBOT_FORWARD_URL) {
    config.onebot.forwardUrl = process.env.ONEBOT_FORWARD_URL || process.env.QQBOT_FORWARD_URL;
  }
  if (process.env.ONEBOT_PORT || process.env.QQBOT_PORT) {
    config.onebot.port = parseNumber(
      process.env.ONEBOT_PORT || process.env.QQBOT_PORT,
      config.onebot.port,
    );
  }

  config.manga.apiBaseUrl = String(
    config.manga.apiBaseUrl || defaults.manga.apiBaseUrl,
  ).replace(/\/+$/, "");
  config.manga.apiToken = String(config.manga.apiToken || "").trim();
  config.manga.channel = String(config.manga.channel || "qqbot").toLowerCase();
  config.manga.targetType = String(config.manga.targetType || "group").toLowerCase();
  config.manga.targetId = String(config.manga.targetId || "").trim();
  config.manga.intervalMs = Math.max(30000, parseNumber(config.manga.intervalMs, 180000));
  config.manga.requestTimeoutMs = Math.max(
    1000,
    parseNumber(config.manga.requestTimeoutMs, 15000),
  );
  config.manga.maxMessageChars = Math.max(500, parseNumber(config.manga.maxMessageChars, 1800));
  config.manga.stateFile = String(config.manga.stateFile || ".cache/manga-notifications.json");

  config.qqbot.appId = String(config.qqbot.appId || "").trim();
  config.qqbot.clientSecret = String(config.qqbot.clientSecret || "").trim();
  config.qqbot.apiBaseUrl = String(
    config.qqbot.apiBaseUrl || defaults.qqbot.apiBaseUrl,
  ).replace(/\/+$/, "");
  config.qqbot.actionTimeoutMs = Math.max(
    1000,
    parseNumber(config.qqbot.actionTimeoutMs, 15000),
  );

  config.onebot.mode = String(config.onebot.mode || "reverse").toLowerCase();
  config.onebot.path = String(config.onebot.path || "/onebot/v11/ws");
  config.onebot.path = config.onebot.path.startsWith("/")
    ? config.onebot.path
    : `/${config.onebot.path}`;
  config.onebot.actionTimeoutMs = Math.max(
    1000,
    parseNumber(config.onebot.actionTimeoutMs, 15000),
  );

  if (!["qqbot", "onebot"].includes(config.manga.channel)) {
    throw new Error('manga.channel must be either "qqbot" or "onebot"');
  }
  if (config.manga.targetType !== "group") {
    throw new Error('manga.targetType must be "group"');
  }
  if (!["reverse", "forward"].includes(config.onebot.mode)) {
    throw new Error('onebot.mode must be either "reverse" or "forward"');
  }

  return config;
}
