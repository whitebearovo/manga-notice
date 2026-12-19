import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

async function withEnv(envOverrides, fn) {
  const previous = new Map();
  for (const [key, value] of Object.entries(envOverrides)) {
    previous.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }

  try {
    return await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

async function withTempConfig(data, envOverrides, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manga-config-test-"));
  const configPath = path.join(dir, "config.json");
  await fs.writeFile(configPath, JSON.stringify(data), "utf8");
  return withEnv(envOverrides, () => fn(dir, configPath));
}

test("loadConfig applies defaults and normalizes values", async () => {
  await withTempConfig(
    {
      manga: {
        apiBaseUrl: "https://manga.example.test///",
        intervalMs: 1000,
      },
      qqbot: {
        apiBaseUrl: "https://api.bot.qq.com/",
      },
      onebot: {
        path: "onebot/v11/ws",
      },
    },
    {
      MANGA_NOTIFICATIONS_ENABLED: undefined,
      MANGA_API_BASE_URL: undefined,
      MANGA_API_TOKEN: undefined,
      MANGA_CHANNEL: undefined,
      MANGA_TARGET_ID: undefined,
      QQ_GROUP_ID: undefined,
      QQBOT_APP_ID: undefined,
      QQBOT_CLIENT_SECRET: undefined,
    },
    (dir, configPath) => {
      const config = loadConfig({ rootDir: dir, configPath });
      assert.equal(config.manga.enabled, true);
      assert.equal(config.manga.apiBaseUrl, "https://manga.example.test");
      assert.equal(config.manga.intervalMs, 30000);
      assert.equal(config.manga.channel, "qqbot");
      assert.equal(config.qqbot.apiBaseUrl, "https://api.bot.qq.com");
      assert.equal(config.onebot.port, 3002);
      assert.equal(config.onebot.path, "/onebot/v11/ws");
    },
  );
});

test("loadConfig applies environment overrides and validates channel", async () => {
  await withTempConfig(
    { manga: {}, qqbot: {}, onebot: {} },
    {
      MANGA_API_TOKEN: "env-manga-token",
      QQ_GROUP_ID: "env-group-openid",
      QQBOT_APP_ID: "env-app-id",
      QQBOT_CLIENT_SECRET: "env-secret",
      MANGA_CHANNEL: "qqbot",
    },
    (dir, configPath) => {
      const config = loadConfig({ rootDir: dir, configPath });
      assert.equal(config.manga.apiToken, "env-manga-token");
      assert.equal(config.manga.targetId, "env-group-openid");
      assert.equal(config.qqbot.appId, "env-app-id");
      assert.equal(config.qqbot.clientSecret, "env-secret");
    },
  );

  await withTempConfig(
    { manga: { channel: "discord" } },
    { MANGA_CHANNEL: undefined },
    (dir, configPath) => {
      assert.throws(() => loadConfig({ rootDir: dir, configPath }), /manga\.channel/);
    },
  );
});

test("loadConfig supports env-only startup without config.json and rejects missing explicit path", async () => {
  const emptyDir = await fs.mkdtemp(path.join(os.tmpdir(), "manga-env-only-test-"));

  await withEnv(
    {
      MANGA_API_TOKEN: "docker-api-token",
      QQ_GROUP_ID: "docker-group-openid",
      QQBOT_APP_ID: "docker-app-id",
      QQBOT_CLIENT_SECRET: "docker-secret",
      MANGA_STATE_FILE: "/data/manga-notifications.json",
      ONEBOT_HOST: "0.0.0.0",
      MANGA_MAX_MESSAGE_CHARS: "1500",
      MANGA_REQUEST_TIMEOUT_MS: "10000",
      MANGA_NOTICE_CONFIG: undefined,
      QQBOT_CONFIG: undefined,
    },
    () => {
      const config = loadConfig({ rootDir: emptyDir });
      assert.equal(config.manga.apiToken, "docker-api-token");
      assert.equal(config.manga.targetId, "docker-group-openid");
      assert.equal(config.manga.stateFile, "/data/manga-notifications.json");
      assert.equal(config.manga.maxMessageChars, 1500);
      assert.equal(config.manga.requestTimeoutMs, 10000);
      assert.equal(config.qqbot.appId, "docker-app-id");
      assert.equal(config.qqbot.clientSecret, "docker-secret");
      assert.equal(config.onebot.host, "0.0.0.0");
    },
  );

  await withEnv(
    {
      MANGA_API_TOKEN: undefined,
      MANGA_TARGET_ID: undefined,
      QQ_GROUP_ID: undefined,
      QQBOT_APP_ID: undefined,
      MANGA_NOTIFICATIONS_ENABLED: undefined,
      MANGA_CHANNEL: undefined,
      MANGA_STATE_FILE: undefined,
      MANGA_NOTICE_CONFIG: undefined,
      QQBOT_CONFIG: undefined,
      STEAM_ENABLED: undefined,
      STEAM_API_KEY: undefined,
      STEAM_ACCOUNTS: undefined,
      STEAM_STATE_FILE: undefined,
    },
    () => {
      assert.throws(() => loadConfig({ rootDir: emptyDir }), /Missing/);
      assert.throws(
        () => loadConfig({ rootDir: emptyDir, configPath: path.join(emptyDir, "missing.json") }),
        /Missing/,
      );
    },
  );
});

test("loadConfig parses Steam env overrides and ignores empty numeric strings", async () => {
  await withTempConfig(
    { manga: { requestTimeoutMs: 15000 } },
    {
      MANGA_REQUEST_TIMEOUT_MS: "",
      MANGA_INTERVAL_MS: "",
      STEAM_ENABLED: "true",
      STEAM_API_KEY: "steam-test-key",
      STEAM_INTERVAL_MS: "45000",
      STEAM_ACCOUNTS: "76561198000000001:小A,gabelogannewell",
      QQBOT_GATEWAY_ENABLED: "true",
      COMMANDS_PREFIX: "!",
    },
    (dir, configPath) => {
      const config = loadConfig({ rootDir: dir, configPath });
      assert.equal(config.manga.requestTimeoutMs, 15000);
      assert.equal(config.manga.intervalMs, 180000);
      assert.equal(config.steam.enabled, true);
      assert.equal(config.steam.apiKey, "steam-test-key");
      assert.equal(config.steam.intervalMs, 45000);
      assert.deepEqual(config.steam.accounts, [
        { input: "76561198000000001", alias: "小A" },
        "gabelogannewell",
      ]);
      assert.equal(config.qqbot.gatewayEnabled, true);
      assert.equal(config.commands.prefix, "!");
    },
  );
});
