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
    gatewayEnabled: null,
    appId: "",
    clientSecret: "",
    intents: 33554432,
    shardIndex: 0,
    shardCount: 1,
    apiBaseUrl: "https://api.bot.qq.com",
    actionTimeoutMs: 15000,
  },
  onebot: {
    enabled: null,
    mode: "reverse",
    host: "127.0.0.1",
    port: 3002,
    path: "/onebot/v11/ws",
    accessToken: "",
    forwardUrl: "ws://127.0.0.1:3000/",
    actionTimeoutMs: 15000,
  },
  commands: {
    enabled: true,
    prefix: "/",
    cooldownMs: 2000,
    allowPrivate: true,
    allowGroup: true,
    requireMentionInGroup: false,
  },
  steam: {
    enabled: true,
    apiKey: "",
    apiBaseUrl: "https://api.steampowered.com",
    communityBaseUrl: "https://steamcommunity.com",
    storeBaseUrl: "https://store.steampowered.com",
    gameLanguage: "schinese",
    cardEnabled: true,
    intervalMs: 60000,
    requestTimeoutMs: 15000,
    stateFile: ".cache/steam-monitor.json",
    notifyStart: true,
    notifySwitch: true,
    notifyStop: true,
    targets: [],
    accounts: [],
  },
};

function parseNumber(value, fallback) {
  if (value === "" || value === null || value === undefined) {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function parseBool(value) {
  return !["0", "false", "no"].includes(String(value).trim().toLowerCase());
}

function parseOptionalBool(value) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }
  return parseBool(value);
}

function parseSteamAccountsEnv(value) {
  return String(value ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const colonIndex = entry.lastIndexOf(":");
      if (colonIndex > 0 && !entry.slice(colonIndex + 1).includes("/")) {
        const left = entry.slice(0, colonIndex).trim();
        const right = entry.slice(colonIndex + 1).trim();
        const lowerLeft = left.toLowerCase();
        if (lowerLeft !== "http" && lowerLeft !== "https" && lowerLeft !== "friend" && right) {
          return { input: left, alias: right };
        }
      }
      return entry;
    });
}

function normalizeTarget(target, defaultChannel) {
  if (!target || typeof target !== "object") {
    return null;
  }
  const id = String(target.id ?? "").trim();
  if (!id) {
    return null;
  }
  const channel = String(target.channel ?? defaultChannel).trim().toLowerCase();
  const type = String(target.type ?? "group").trim().toLowerCase();
  if (!["qqbot", "onebot"].includes(channel) || !["group", "private"].includes(type)) {
    return null;
  }
  return { channel, type, id };
}

const ENV_ONLY_TRIGGER_KEYS = [
  "MANGA_API_TOKEN",
  "MANGA_TARGET_ID",
  "QQ_GROUP_ID",
  "QQBOT_APP_ID",
  "MANGA_NOTIFICATIONS_ENABLED",
  "MANGA_CHANNEL",
  "MANGA_STATE_FILE",
  "STEAM_ENABLED",
  "STEAM_API_KEY",
  "STEAM_ACCOUNTS",
  "STEAM_STATE_FILE",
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
    commands: { ...defaults.commands, ...raw.commands },
    steam: {
      ...defaults.steam,
      ...raw.steam,
      targets: Array.isArray(raw.steam?.targets) ? raw.steam.targets : [],
      accounts: Array.isArray(raw.steam?.accounts) ? raw.steam.accounts : [],
    },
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
  if (process.env.QQBOT_GATEWAY_ENABLED !== undefined) {
    config.qqbot.gatewayEnabled = parseOptionalBool(process.env.QQBOT_GATEWAY_ENABLED);
  }
  if (process.env.QQBOT_INTENTS !== undefined) {
    config.qqbot.intents = parseNumber(process.env.QQBOT_INTENTS, config.qqbot.intents);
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

  if (process.env.COMMANDS_ENABLED !== undefined) {
    config.commands.enabled = parseBool(process.env.COMMANDS_ENABLED);
  }
  if (process.env.COMMANDS_PREFIX !== undefined && process.env.COMMANDS_PREFIX !== "") {
    config.commands.prefix = process.env.COMMANDS_PREFIX;
  }
  if (process.env.COMMANDS_ALLOW_PRIVATE !== undefined) {
    config.commands.allowPrivate = parseBool(process.env.COMMANDS_ALLOW_PRIVATE);
  }
  if (process.env.COMMANDS_ALLOW_GROUP !== undefined) {
    config.commands.allowGroup = parseBool(process.env.COMMANDS_ALLOW_GROUP);
  }
  if (process.env.COMMANDS_REQUIRE_MENTION !== undefined) {
    config.commands.requireMentionInGroup = parseBool(process.env.COMMANDS_REQUIRE_MENTION);
  }

  if (process.env.STEAM_ENABLED !== undefined) {
    config.steam.enabled = parseBool(process.env.STEAM_ENABLED);
  }
  if (process.env.STEAM_API_KEY !== undefined && process.env.STEAM_API_KEY !== "") {
    config.steam.apiKey = process.env.STEAM_API_KEY;
  }
  if (process.env.STEAM_API_BASE_URL) {
    config.steam.apiBaseUrl = process.env.STEAM_API_BASE_URL;
  }
  if (process.env.STEAM_COMMUNITY_BASE_URL) {
    config.steam.communityBaseUrl = process.env.STEAM_COMMUNITY_BASE_URL;
  }
  if (process.env.STEAM_STORE_BASE_URL) {
    config.steam.storeBaseUrl = process.env.STEAM_STORE_BASE_URL;
  }
  if (process.env.STEAM_GAME_LANGUAGE) {
    config.steam.gameLanguage = process.env.STEAM_GAME_LANGUAGE;
  }
  if (process.env.STEAM_CARD_ENABLED !== undefined) {
    config.steam.cardEnabled = parseBool(process.env.STEAM_CARD_ENABLED);
  }
  if (process.env.STEAM_INTERVAL_MS !== undefined) {
    config.steam.intervalMs = parseNumber(process.env.STEAM_INTERVAL_MS, config.steam.intervalMs);
  }
  if (process.env.STEAM_REQUEST_TIMEOUT_MS !== undefined) {
    config.steam.requestTimeoutMs = parseNumber(
      process.env.STEAM_REQUEST_TIMEOUT_MS,
      config.steam.requestTimeoutMs,
    );
  }
  if (process.env.STEAM_STATE_FILE) {
    config.steam.stateFile = process.env.STEAM_STATE_FILE;
  }
  if (process.env.STEAM_ACCOUNTS) {
    config.steam.accounts = parseSteamAccountsEnv(process.env.STEAM_ACCOUNTS);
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

  config.qqbot.gatewayEnabled =
    config.qqbot.gatewayEnabled === null || config.qqbot.gatewayEnabled === undefined
      ? null
      : Boolean(config.qqbot.gatewayEnabled);
  config.qqbot.appId = String(config.qqbot.appId || "").trim();
  config.qqbot.clientSecret = String(config.qqbot.clientSecret || "").trim();
  config.qqbot.intents = Math.max(0, parseNumber(config.qqbot.intents, 33554432));
  config.qqbot.shardIndex = Math.max(0, parseNumber(config.qqbot.shardIndex, 0));
  config.qqbot.shardCount = Math.max(1, parseNumber(config.qqbot.shardCount, 1));
  config.qqbot.apiBaseUrl = String(
    config.qqbot.apiBaseUrl || defaults.qqbot.apiBaseUrl,
  ).replace(/\/+$/, "");
  config.qqbot.actionTimeoutMs = Math.max(
    1000,
    parseNumber(config.qqbot.actionTimeoutMs, 15000),
  );

  config.onebot.enabled =
    config.onebot.enabled === null || config.onebot.enabled === undefined
      ? null
      : Boolean(config.onebot.enabled);
  config.onebot.mode = String(config.onebot.mode || "reverse").toLowerCase();
  config.onebot.path = String(config.onebot.path || "/onebot/v11/ws");
  config.onebot.path = config.onebot.path.startsWith("/")
    ? config.onebot.path
    : `/${config.onebot.path}`;
  config.onebot.actionTimeoutMs = Math.max(
    1000,
    parseNumber(config.onebot.actionTimeoutMs, 15000),
  );

  config.commands.enabled = config.commands.enabled !== false;
  config.commands.prefix = String(config.commands.prefix || "/");
  config.commands.cooldownMs = Math.max(0, parseNumber(config.commands.cooldownMs, 2000));
  config.commands.allowPrivate = config.commands.allowPrivate !== false;
  config.commands.allowGroup = config.commands.allowGroup !== false;
  config.commands.requireMentionInGroup = Boolean(config.commands.requireMentionInGroup);

  config.steam.enabled = config.steam.enabled !== false;
  config.steam.apiKey = String(config.steam.apiKey || "").trim();
  config.steam.apiBaseUrl = String(
    config.steam.apiBaseUrl || defaults.steam.apiBaseUrl,
  ).replace(/\/+$/, "");
  config.steam.communityBaseUrl = String(
    config.steam.communityBaseUrl || defaults.steam.communityBaseUrl,
  ).replace(/\/+$/, "");
  config.steam.storeBaseUrl = String(
    config.steam.storeBaseUrl || defaults.steam.storeBaseUrl,
  ).replace(/\/+$/, "");
  config.steam.gameLanguage = String(config.steam.gameLanguage || "schinese").trim();
  config.steam.cardEnabled = config.steam.cardEnabled !== false;
  config.steam.intervalMs = Math.max(15000, parseNumber(config.steam.intervalMs, 60000));
  config.steam.requestTimeoutMs = Math.max(
    1000,
    parseNumber(config.steam.requestTimeoutMs, 15000),
  );
  config.steam.stateFile = String(config.steam.stateFile || ".cache/steam-monitor.json");
  config.steam.notifyStart = config.steam.notifyStart !== false;
  config.steam.notifySwitch = config.steam.notifySwitch !== false;
  config.steam.notifyStop = config.steam.notifyStop !== false;
  config.steam.targets = config.steam.targets
    .map((target) => normalizeTarget(target, config.manga.channel))
    .filter(Boolean);

  if (!["qqbot", "onebot"].includes(config.manga.channel)) {
    throw new Error('manga.channel must be either "qqbot" or "onebot"');
  }
  if (config.manga.targetType !== "group") {
    throw new Error('manga.targetType must be "group"');
  }
  if (config.qqbot.shardIndex >= config.qqbot.shardCount) {
    throw new Error("qqbot.shardIndex must be smaller than qqbot.shardCount");
  }
  if (!["reverse", "forward"].includes(config.onebot.mode)) {
    throw new Error('onebot.mode must be either "reverse" or "forward"');
  }

  return config;
}
