import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SteamMonitor, formatDuration } from "../src/services/steam-monitor.js";

function captureLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

async function makeStatePath() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "steam-monitor-test-"));
  return path.join(dir, "steam.json");
}

function makeSummary({ steamId = "76561198000000001", name = "Alice", playing = false, gameId = "", gameName = "", isPublic = true } = {}) {
  return {
    steamId,
    personaName: name,
    profileUrl: `https://steamcommunity.com/profiles/${steamId}/`,
    onlineState: playing ? "in-game" : "online",
    personaState: 1,
    privacyState: isPublic ? "public" : "private",
    isPublic,
    playing,
    gameId,
    gameName,
  };
}

test("formatDuration renders seconds, minutes, and hours", () => {
  assert.equal(formatDuration(45000), "45 秒");
  assert.equal(formatDuration(125000), "2 分鐘");
  assert.equal(formatDuration(3900000), "1 小時 5 分鐘");
});

test("SteamMonitor persists accounts and broadcasts start, switch, and stop transitions with duration", async () => {
  const statePath = await makeStatePath();
  let nowMs = Date.parse("2026-12-19T10:00:00.000Z");
  let currentSummary = makeSummary({ playing: false });
  const sent = [];

  const steamClient = {
    hasApiKey: true,
    async resolveAccount() {
      return currentSummary;
    },
    async fetchPlayerSummaries() {
      return new Map([[currentSummary.steamId, currentSummary]]);
    },
  };
  const clients = {
    qqbot: {
      async sendGroupMessage(id, message) {
        sent.push({ id, text: message[0].data.text });
      },
    },
  };

  const target = { channel: "qqbot", type: "group", id: "group-1" };
  const monitor = new SteamMonitor({
    config: {
      enabled: true,
      intervalMs: 60000,
      stateFile: statePath,
      notifyStart: true,
      notifySwitch: true,
      notifyStop: true,
      accounts: [],
    },
    clients,
    steamClient,
    statePath,
    logger: captureLogger(),
    nowFn: () => nowMs,
  });

  // Add account while idle (baseline set, no notification).
  const added = await monitor.addAccount("76561198000000001", { alias: "小A", target });
  assert.equal(added.alreadyMonitored, false);
  assert.equal(sent.length, 0);

  // Start playing Game A.
  nowMs += 5 * 60 * 1000;
  currentSummary = makeSummary({ playing: true, gameId: "100", gameName: "Game A" });
  const r1 = await monitor.runOnce();
  assert.equal(r1.notifications, 1);
  assert.match(sent[0].text, /開始遊玩：Game A/);
  assert.match(sent[0].text, /小A（Alice）/);

  // Switch to Game B after 10 minutes.
  nowMs += 10 * 60 * 1000;
  currentSummary = makeSummary({ playing: true, gameId: "200", gameName: "Game B" });
  const r2 = await monitor.runOnce();
  assert.equal(r2.notifications, 1);
  assert.match(sent[1].text, /切換遊戲：Game A → Game B/);
  assert.match(sent[1].text, /10 分鐘/);

  // Transient lookup failure must NOT trigger stop notification.
  const failingMonitor = new SteamMonitor({
    config: {
      enabled: true,
      intervalMs: 60000,
      stateFile: statePath,
      notifyStart: true,
      notifySwitch: true,
      notifyStop: true,
      accounts: [],
    },
    clients,
    steamClient: {
      hasApiKey: false,
      async resolveAccount() {
        return currentSummary;
      },
      async fetchPlayerSummaries() {
        return new Map();
      },
    },
    statePath,
    logger: captureLogger(),
    nowFn: () => nowMs + 60 * 1000,
  });
  const rFail = await failingMonitor.runOnce();
  assert.equal(rFail.notifications, 0);
  assert.equal(sent.length, 2);

  // Stop playing after 25 minutes.
  nowMs += 25 * 60 * 1000;
  currentSummary = makeSummary({ playing: false });
  const r3 = await monitor.runOnce();
  assert.equal(r3.notifications, 1);
  assert.match(sent[2].text, /結束遊玩：Game B/);
  assert.match(sent[2].text, /25 分鐘/);

  // Remove account by index.
  const removed = await monitor.removeAccount("1", { target });
  assert.equal(removed.steamId, "76561198000000001");
  assert.equal(monitor.listAccounts({ target }).length, 0);

  // Verify persisted state is empty.
  const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
  assert.equal(saved.accounts.length, 0);
});
