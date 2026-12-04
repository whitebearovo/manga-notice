import { once } from "node:events";
import { loadConfig } from "./config.js";
import { logger } from "./logger.js";
import { QQBotClient } from "./channels/qqbot.js";
import { MangaNotificationMonitor } from "./services/manga-notifications.js";

async function createChannelClient(config) {
  if (config.manga.channel === "qqbot") {
    return new QQBotClient({ config: config.qqbot, logger });
  }
  const { OneBotClient } = await import("./channels/onebot.js");
  return new OneBotClient({ config: config.onebot, logger });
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

  const client = await createChannelClient(config);
  const channelEnabled = config.manga.channel === "qqbot" ? config.qqbot.enabled : true;

  const mangaMonitor = new MangaNotificationMonitor({
    config: config.manga,
    rootDir: config.rootDir,
    client,
    channelEnabled,
    logger,
  });

  await client.start();

  if (runOnceMode) {
    try {
      if (config.manga.channel === "onebot") {
        await waitForOneBotConnection(client, config.onebot.actionTimeoutMs);
      }
      const ok = await mangaMonitor.runSingleCheck();
      await client.stop();
      process.exit(ok ? 0 : 1);
    } catch (error) {
      await client.stop();
      throw error;
    }
  }

  await mangaMonitor.start();

  const shutdown = async (signal) => {
    logger.info(`Received ${signal}, shutting down`);
    mangaMonitor.stop();
    await Promise.allSettled([client.stop()]);
    process.exit(0);
  };

  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  logger.info("Manga notice bot is ready", {
    channel: config.manga.channel,
    enabled: config.manga.enabled,
    intervalMs: config.manga.intervalMs,
  });
}

main().catch((error) => {
  logger.error("Manga notice startup failed", { message: error.message, stack: error.stack });
  process.exit(1);
});
