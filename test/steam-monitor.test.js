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

function makeSummary({
  steamId = "76561198000000001",
  name = "Alice",
  playing = false,
  gameId = "",
  gameName = "",
  isPublic = true,
  avatarUrl = "https://cdn.steam.test/avatar.jpg",
} = {}) {
  return {
    steamId,
    personaName: name,
    profileUrl: `https://steamcommunity.com/profiles/${steamId}/`,
    onlineState: playing ? "in-game" : "online",
    personaState: 1,
    privacyState: isPublic ? "public" : "private",
    isPublic,
    avatarUrl,
    playing,
    gameId,
    gameName,
  };
}

test("formatDuration renders seconds, minutes, and hours", () => {
  assert.equal(formatDuration(45000), "45 秒");
  assert.equal(formatDuration(125000), "2 分钟");
  assert.equal(formatDuration(3900000), "1 小时 5 分钟");
});

test("SteamMonitor binds users/nicknames, sends image cards, and falls back to text on error", async () => {
  const statePath = await makeStatePath();
  let nowMs = Date.parse("2026-12-19T10:00:00.000Z");
  let currentSummary = makeSummary({ playing: false });
  const sent = [];
  const cardPayloads = [];
  let failCardRender = false;

  const steamClient = {
    hasApiKey: true,
    async resolveAccount() {
      return currentSummary;
    },
    async fetchPlayerSummaries() {
      return new Map([[currentSummary.steamId, currentSummary]]);
    },
    async fetchLocalizedGameName(gameId, fallback) {
      if (gameId === "359550") return "彩虹六号：围攻";
      return fallback;
    },
    async fetchAvatarDataUri() {
      return "data:image/jpeg;base64,AAAA";
    },
  };
  const clients = {
    qqbot: {
      async sendGroupMessage(id, message) {
        sent.push({ id, message });
      },
    },
  };

  const target = { channel: "qqbot", type: "group", id: "group-1" };
  const monitor = new SteamMonitor({
    config: {
      enabled: true,
      cardEnabled: true,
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
    renderCardImpl: async (payload) => {
      if (failCardRender) {
        throw new Error("rsvg-convert missing");
      }
      cardPayloads.push(payload);
      return Buffer.from("PNGDATA");
    },
  });

  // Add account bound to user-1 with initial nickname.
  const added = await monitor.addAccount("76561198000000001", {
    target,
    boundUser: { userId: "user-1", nickname: "初始群名" },
  });
  assert.equal(added.hasNickname, true);
  assert.equal(sent.length, 0);

  // Update nickname for user-1's bound account.
  const renamed = await monitor.setNickname("小A", { target, userId: "user-1" });
  assert.equal(renamed.bindings["qqbot:group:group-1"].nickname, "小A");

  // Start playing Game A (localized to Chinese).
  nowMs += 5 * 60 * 1000;
  currentSummary = makeSummary({
    playing: true,
    gameId: "359550",
    gameName: "Rainbow Six Siege",
  });
  const r1 = await monitor.runOnce();
  assert.equal(r1.notifications, 1);
  assert.equal(sent[0].message[0].type, "image");
  assert.equal(cardPayloads[0].primaryName, "小A");
  assert.equal(cardPayloads[0].secondaryName, "Alice");
  assert.equal(cardPayloads[0].gameName, "彩虹六号：围攻");
  assert.equal(cardPayloads[0].accentTone, "ingame");

  // Switch to Game B with card render failure -> falls back to text!
  failCardRender = true;
  nowMs += 10 * 60 * 1000;
  currentSummary = makeSummary({ playing: true, gameId: "200", gameName: "Game B" });
  const r2 = await monitor.runOnce();
  assert.equal(r2.notifications, 1);
  assert.equal(sent[1].message[0].type, "text");
  assert.match(sent[1].message[0].data.text, /小A（Alice）/);
  assert.match(sent[1].message[0].data.text, /彩虹六号：围攻 → Game B/);
  assert.match(sent[1].message[0].data.text, /10 分钟/);

  // Stop playing with card rendering restored.
  failCardRender = false;
  nowMs += 1 * 60 * 1000;
  currentSummary = makeSummary({ playing: false });
  const r3 = await monitor.runOnce();
  assert.equal(r3.notifications, 1);
  assert.equal(sent[2].message[0].type, "image");
  assert.equal(cardPayloads[1].statusPrefix, "已退出");
  assert.equal(cardPayloads[1].statusHighlight, "在线");
  assert.equal(cardPayloads[1].accentTone, "online");
  assert.equal(cardPayloads[1].detailText, "本次游玩 1 分钟");

  // Remove account by omitting query (unbind user-1).
  const removed = await monitor.removeAccount("", { target, userId: "user-1" });
  assert.equal(removed.steamId, "76561198000000001");
  assert.equal(monitor.listAccounts({ target }).length, 0);

  const saved = JSON.parse(await fs.readFile(statePath, "utf8"));
  assert.equal(saved.accounts.length, 0);
});
