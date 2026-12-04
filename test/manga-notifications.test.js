import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  MangaNotificationMonitor,
  splitMessageText,
} from "../src/services/manga-notifications.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mangaConfig(overrides = {}) {
  return {
    enabled: true,
    apiBaseUrl: "https://manga.example.test",
    apiToken: "test-secret-token",
    channel: "qqbot",
    targetType: "group",
    targetId: "group-openid",
    intervalMs: 180000,
    requestTimeoutMs: 1000,
    maxMessageChars: 1800,
    stateFile: ".cache/manga-notifications.json",
    ...overrides,
  };
}

function pullResponse(text, signatures = { sassakoi: "chapter-62.5" }) {
  return {
    ok: true,
    hasUpdates: true,
    requiresAck: true,
    batch: { text },
    signatures,
  };
}

function ackResponse(signatures) {
  return {
    ok: true,
    acked: signatures,
    ignored: [],
    ackedCount: Object.keys(signatures).length,
  };
}

function captureLogger() {
  const lines = [];
  const write = (level) => (message, meta) => {
    lines.push(`${level} ${message} ${JSON.stringify(meta ?? {})}`);
  };
  return {
    lines,
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
}

async function makeStatePath() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "manga-notification-test-"));
  return path.join(directory, "state.json");
}

function createClient(sent, failureAt = -1) {
  return {
    async sendGroupMessage(groupId, message) {
      if (failureAt >= 0 && sent.length === failureAt) {
        throw new Error("QQ send failed");
      }
      sent.push({ groupId, message });
      return { id: `message-${sent.length}` };
    },
  };
}

function isAck(url) {
  return String(url).endsWith("/api/notifications/qq/ack");
}

test("baseline-created does not send or ACK", async () => {
  const statePath = await makeStatePath();
  const sent = [];
  let ackCalls = 0;
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) ackCalls += 1;
      return jsonResponse({ ok: true, hasUpdates: false, reason: "baseline-created" });
    },
  });

  assert.equal(await monitor.runOnce(), true);
  assert.equal(sent.length, 0);
  assert.equal(ackCalls, 0);
});

test("no-updates does not send or ACK", async () => {
  const statePath = await makeStatePath();
  const sent = [];
  let ackCalls = 0;
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) ackCalls += 1;
      return jsonResponse({ ok: true, hasUpdates: false, reason: "no-updates" });
    },
  });

  assert.equal(await monitor.runOnce(), true);
  assert.equal(sent.length, 0);
  assert.equal(ackCalls, 0);
});

test("sends updates with decimal chapters, preserves signatures, then ACKs", async () => {
  const statePath = await makeStatePath();
  const sent = [];
  let pullCalls = 0;
  let ackBody;
  let authorization;
  const signatures = { sassakoi: "chapter-62.5" };
  const text = "《戀語輕唱》更新至第 62.5 話\nhttps://manga.example.test/read/sassakoi/62.5";
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url, options) => {
      authorization = options.headers.Authorization;
      if (isAck(url)) {
        ackBody = JSON.parse(options.body);
        return jsonResponse(ackResponse(signatures));
      }
      pullCalls += 1;
      return jsonResponse(pullResponse(text, signatures));
    },
  });

  assert.equal(await monitor.runOnce(), true);
  assert.equal(pullCalls, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].groupId, "group-openid");
  assert.match(sent[0].message[0].data.text, /62\.5/);
  assert.deepEqual(ackBody, { signatures });
  assert.equal(authorization, "Bearer test-secret-token");
  await assert.rejects(fs.access(statePath), { code: "ENOENT" });
});

test("QQ send failure keeps the batch and never ACKs", async () => {
  const statePath = await makeStatePath();
  const sent = [];
  let ackCalls = 0;
  const signatures = { sassakoi: "chapter-62.5" };
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent, 0),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) {
        ackCalls += 1;
        return jsonResponse(ackResponse(signatures));
      }
      return jsonResponse(pullResponse("更新至 62.5", signatures));
    },
  });

  assert.equal(await monitor.runOnce(), false);
  assert.equal(ackCalls, 0);
  const state = JSON.parse(await fs.readFile(statePath, "utf8"));
  assert.equal(state.phase, "sending");
  assert.equal(state.sentParts, 0);
  assert.deepEqual(state.signatures, signatures);
});

test("ACK failure retries ACK without pulling or sending the message again", async () => {
  const statePath = await makeStatePath();
  const sent = [];
  const signatures = { sassakoi: "chapter-62.5" };
  let pullCalls = 0;
  let ackAttempts = 0;
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) {
        ackAttempts += 1;
        if (ackAttempts === 1) {
          return jsonResponse({ ok: false, error: "temporary" }, 503);
        }
        return jsonResponse(ackResponse(signatures));
      }
      pullCalls += 1;
      return jsonResponse(pullResponse("更新至 62.5", signatures));
    },
  });

  assert.equal(await monitor.runOnce(), false);
  assert.equal(sent.length, 1);
  assert.equal(pullCalls, 1);
  assert.equal(ackAttempts, 1);

  assert.equal(await monitor.runOnce(), true);
  assert.equal(sent.length, 1);
  assert.equal(pullCalls, 1);
  assert.equal(ackAttempts, 2);
  await assert.rejects(fs.access(statePath), { code: "ENOENT" });
});

test("splits long batches and ACKs only after every part is sent", async () => {
  const statePath = await makeStatePath();
  const events = [];
  const signatures = { sassakoi: "chapter-62.5", another: "chapter-63" };
  const text = [
    "【夜頁漫畫更新】",
    "《戀語輕唱》更新至第 62.5 話「電話、報告、戀人」",
    "《另一部作品》更新至第 63 話",
    "https://manga.example.test/read/sassakoi/62.5",
  ].join("\n");
  const client = {
    async sendGroupMessage(groupId, message) {
      events.push(`send:${message[0].data.text}`);
    },
  };
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig({ maxMessageChars: 45 }),
    client,
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) {
        events.push("ack");
        return jsonResponse(ackResponse(signatures));
      }
      return jsonResponse(pullResponse(text, signatures));
    },
  });

  assert.equal(await monitor.runOnce(), true);
  assert.ok(events.filter((event) => event.startsWith("send:")).length > 1);
  assert.equal(events.at(-1), "ack");
  assert.ok(splitMessageText(text, 45).every((part) => part.length <= 45));
});

test("concurrent timer runs share one pull, and logs never contain the token", async () => {
  const statePath = await makeStatePath();
  const logger = captureLogger();
  let pullCalls = 0;
  let releasePull;
  const pull = new Promise((resolve) => {
    releasePull = resolve;
  });
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig({ apiToken: "super-secret-token-value" }),
    client: createClient([]),
    logger,
    statePath,
    fetchImpl: async () => {
      pullCalls += 1;
      await pull;
      throw new Error("network unavailable");
    },
  });

  const first = monitor.runOnce();
  const second = monitor.runOnce();
  assert.equal(await second, false);
  releasePull();
  assert.equal(await first, false);
  assert.equal(pullCalls, 1);
  assert.doesNotMatch(logger.lines.join("\n"), /super-secret-token-value/);
});

test("runSingleCheck loads existing pending-ack state and completes ACK without pulling or resending", async () => {
  const statePath = await makeStatePath();
  const signatures = { sassakoi: "chapter-62.5" };
  await fs.writeFile(
    statePath,
    JSON.stringify({
      version: 1,
      phase: "pending-ack",
      batchText: "cached batch",
      parts: ["cached batch"],
      signatures,
      sentParts: 1,
    }),
    "utf8",
  );

  const sent = [];
  let pullCalls = 0;
  let ackCalls = 0;
  const monitor = new MangaNotificationMonitor({
    config: mangaConfig(),
    client: createClient(sent),
    logger: captureLogger(),
    statePath,
    fetchImpl: async (url) => {
      if (isAck(url)) {
        ackCalls += 1;
        return jsonResponse(ackResponse(signatures));
      }
      pullCalls += 1;
      return jsonResponse(pullResponse("should not pull", signatures));
    },
  });

  assert.equal(await monitor.runSingleCheck(), true);
  assert.equal(pullCalls, 0);
  assert.equal(sent.length, 0);
  assert.equal(ackCalls, 1);
  await assert.rejects(fs.access(statePath), { code: "ENOENT" });
});

test("start validates apiToken and start/stop cleans up timers", async () => {
  const statePath = await makeStatePath();
  const missingTokenMonitor = new MangaNotificationMonitor({
    config: mangaConfig({ apiToken: "" }),
    client: createClient([]),
    logger: captureLogger(),
    statePath,
  });
  await assert.rejects(missingTokenMonitor.start(), /MANGA_API_TOKEN is empty/);

  const monitor = new MangaNotificationMonitor({
    config: mangaConfig({ intervalMs: 60000 }),
    client: createClient([]),
    logger: captureLogger(),
    statePath,
    fetchImpl: async () => jsonResponse({ ok: true, hasUpdates: false, reason: "no-updates" }),
  });

  await monitor.start();
  assert.notEqual(monitor.initialTimer, null);
  assert.notEqual(monitor.timer, null);
  monitor.stop();
  assert.equal(monitor.initialTimer, null);
  assert.equal(monitor.timer, null);
  assert.equal(monitor.stopping, true);
});
