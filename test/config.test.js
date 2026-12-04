import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../src/config.js";

async function withTempConfig(data, envOverrides, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manga-config-test-"));
  const configPath = path.join(dir, "config.json");
  await fs.writeFile(configPath, JSON.stringify(data), "utf8");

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
    return await fn(dir, configPath);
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
