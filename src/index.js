import { once } from "node:events";
import { loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { QQBotClient } from "./channels/qqbot.js";
import { MangaNotificationMonitor } from "./services/manga-notifications.js";
import { SteamClient } from "./services/steam-client.js";
import { SteamMonitor } from "./services/steam-monitor.js";
import { CommandRouter } from "./bot/command-router.js";

function shouldEnableOneBot(config) {
  if (config.onebot.enabled === true) {
    return true;
  }
  if (config.manga.channel === "onebot") {
    return true;
  }
  return config.steam.targets.some((target) => target.channel === "onebot");
}

function shouldEnableGateway(config, runOnceMode) {
  if (runOnceMode) {
    return false;
  }
  if (config.qqbot.gatewayEnabled === true) {
    return true;
  }
  if (config.qqbot.gatewayEnabled === false) {
    return false;
  }
  return Boolean(config.steam.enabled && config.commands.enabled);
}

function buildSteamDefaultTargets(config) {
  if (config.steam.targets.length > 0) {
    return config.steam.targets;
  }
  if (config.manga.targetId) {
    return [
      {
        channel: config.manga.channel,
        type: config.manga.targetType,
        id: config.manga.targetId,
      },
    ];
  }
  return [];
}

async function waitForOneBotConnection(client, timeoutMs) {
  if (client.pickActionConnection()) {
    return;
  }
  await Promise.race([
    once(client, "connection"),
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error("Timed out waiting for OneBot connection")), timeoutMs);
    }),
  ]);
}

async function main() {
  const runOnceMode = process.argv.includes("--once");
  const config = loadConfig();

  if (runOnceMode && config.manga.channel === "onebot" && config.onebot.mode === "reverse") {
    throw new Error("--once mode requires qqbot HTTP mode (or onebot forward mode)");
  }

  const enableGateway = shouldEnableGateway(config, runOnceMode);
  const clients = {};
  const needQQBot =
    config.qqbot.enabled &&
    (config.manga.channel === "qqbot" ||
      enableGateway ||
      config.steam.targets.some((target) => target.channel === "qqbot"));

  if (needQQBot) {
    clients.qqbot = new QQBotClient({
      config: config.qqbot,
      logger,
      enableGateway,
    });
  }

  if (shouldEnableOneBot(config)) {
    const { OneBotClient } = await import("./channels/onebot.js");
    clients.onebot = new OneBotClient({ config: config.onebot, logger });
  }

  const mangaClient = clients[config.manga.channel];
  const mangaChannelEnabled = config.manga.channel === "qqbot" ? config.qqbot.enabled : true;

  const mangaMonitor = new MangaNotificationMonitor({
    config: config.manga,
    rootDir: config.rootDir,
    client: mangaClient,
    channelEnabled: mangaChannelEnabled,
    logger,
  });

  const steamClient = new SteamClient({ config: config.steam, logger });
  const steamMonitor = new SteamMonitor({
    config: config.steam,
    clients,
    steamClient,
    defaultTargets: buildSteamDefaultTargets(config),
    rootDir: config.rootDir,
    logger,
  });

  if (!runOnceMode && config.commands.enabled) {
    const router = new CommandRouter({
      config,
      clients,
      steamMonitor,
      logger,
    });
    for (const [channel, client] of Object.entries(clients)) {
      if (typeof client.on === "function") {
        client.on("event", (event) => {
          void router.handleEvent(event).catch((error) => {
            logger.error("Unhandled command event error", { channel, message: error.message });
          });
        });
      }
    }
  }

  await Promise.all(Object.values(clients).map((client) => client.start()));

  if (runOnceMode) {
    try {
      if (config.manga.channel === "onebot" && clients.onebot) {
        await waitForOneBotConnection(clients.onebot, config.onebot.actionTimeoutMs);
      }
      const ok = await mangaMonitor.runSingleCheck();
      await Promise.allSettled(Object.values(clients).map((client) => client.stop()));
      process.exit(ok ? 0 : 1);
    } catch (error) {
      await Promise.allSettled(Object.values(clients).map((client) => client.stop()));
      throw error;
    }
  }

  await mangaMonitor.start();
  await steamMonitor.start();

  const shutdown = async (signal) => {
    logger.info(`Received ${signal}, shutting down`);
    mangaMonitor.stop();
    steamMonitor.stop();
    await Promise.allSettled(Object.values(clients).map((client) => client.stop()));
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  logger.info("Manga notice bot is ready", {
    channel: config.manga.channel,
    mangaEnabled: config.manga.enabled,
    mangaIntervalMs: config.manga.intervalMs,
    steamEnabled: config.steam.enabled,
    steamIntervalMs: config.steam.intervalMs,
    steamMode: steamClient.hasApiKey ? "web-api" : "xml-fallback",
    commandsEnabled: config.commands.enabled,
    gatewayEnabled: enableGateway,
  });
}

main().catch((error) => {
  logger.error("Manga notice startup failed", { message: error.message, stack: error.stack });
  process.exit(1);
});
