import test from "node:test";
import assert from "node:assert/strict";
import { CommandRouter } from "../src/bot/command-router.js";

function captureLogger() {
  return {
    debug() {},
    info() {},
    warn() {},
    error() {},
  };
}

function makeRouter(overrides = {}) {
  const replies = [];
  const accounts = [];
  const steamMonitor = {
    async addAccount(rawInput, { alias, target }) {
      const account = {
        steamId: "76561198000000001",
        personaName: "Alice",
        alias,
        targets: [target],
        lastKnown: { initialized: true, playing: false },
      };
      accounts.push(account);
      return {
        account,
        summary: {
          steamId: account.steamId,
          personaName: "Alice",
          playing: false,
          onlineState: "online",
          isPublic: rawInput !== "private_user",
        },
        alreadyMonitored: false,
        isPublic: rawInput !== "private_user",
      };
    },
    listAccounts() {
      return accounts;
    },
    async queryStatus() {
      return accounts.map((account) => ({
        account,
        summary: {
          steamId: account.steamId,
          personaName: "Alice",
          playing: true,
          gameName: "Baldur's Gate 3",
          onlineState: "in-game",
          isPublic: true,
        },
      }));
    },
    async removeAccount(query) {
      if (query === "1" || query === "Alice") {
        return accounts.pop() ?? null;
      }
      return null;
    },
    async runOnce() {
      return { skipped: false, checked: accounts.length, notifications: 1 };
    },
  };

  const client = {
    async sendGroupMessage(id, message, options) {
      replies.push({ type: "group", id, text: message[0].data.text, options });
    },
    async sendPrivateMessage(id, message, options) {
      replies.push({ type: "private", id, text: message[0].data.text, options });
    },
  };

  const router = new CommandRouter({
    config: {
      commands: {
        enabled: true,
        prefix: "/",
        cooldownMs: 0,
        allowPrivate: true,
        allowGroup: true,
        requireMentionInGroup: false,
        ...overrides.commands,
      },
      steam: {
        enabled: true,
        ...overrides.steam,
      },
    },
    clients: { qqbot: client },
    steamMonitor,
    logger: captureLogger(),
  });

  return { router, replies };
}

function groupEvent(text, id = "msg-1") {
  return {
    post_type: "message",
    message_type: "group",
    channel: "qqbot",
    self_id: "bot-1",
    user_id: "user-1",
    group_id: "group-1",
    message_id: id,
    message: [{ type: "text", data: { text } }],
  };
}

test("CommandRouter handles ping, steam add/list/status/check/del and replies passively", async () => {
  const { router, replies } = makeRouter();

  await router.handleEvent(groupEvent("/ping", "m1"));
  assert.equal(replies.at(-1).text, "pong");
  assert.deepEqual(replies.at(-1).options, { replyTo: "m1" });

  await router.handleEvent(groupEvent("/steam add private_user 小A", "m2"));
  assert.match(replies.at(-1).text, /已新增 Steam 監控帳號/);
  assert.match(replies.at(-1).text, /遊戲詳細資訊/);

  await router.handleEvent(groupEvent("/steam list", "m3"));
  assert.match(replies.at(-1).text, /小A（Alice）/);

  await router.handleEvent(groupEvent("/steam", "m4"));
  assert.match(replies.at(-1).text, /Baldur's Gate 3/);

  await router.handleEvent(groupEvent("/steam check", "m5"));
  assert.match(replies.at(-1).text, /發送 1 則狀態通知/);

  await router.handleEvent(groupEvent("/steam del 1", "m6"));
  assert.match(replies.at(-1).text, /已移除 Steam 監控帳號/);
});

test("CommandRouter enforces group mention and allowPrivate settings", async () => {
  const { router, replies } = makeRouter({
    commands: { requireMentionInGroup: true, allowPrivate: false },
  });

  await router.handleEvent(groupEvent("/ping"));
  assert.equal(replies.length, 0);

  await router.handleEvent({
    post_type: "message",
    message_type: "private",
    channel: "qqbot",
    user_id: "user-1",
    message_id: "pm-1",
    message: [{ type: "text", data: { text: "/ping" } }],
  });
  assert.equal(replies.length, 0);

  await router.handleEvent({
    ...groupEvent("/ping", "m-at"),
    message: [
      { type: "at", data: { qq: "bot-1" } },
      { type: "text", data: { text: " /ping" } },
    ],
  });
  assert.equal(replies.length, 1);
  assert.equal(replies[0].text, "pong");
});
