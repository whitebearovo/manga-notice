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
  let failStatusCard = Boolean(overrides.failStatusCard);

  const steamMonitor = {
    async addAccount(rawInput, { alias, target, boundUser }) {
      const nickname = alias || boundUser?.nickname || "";
      const account = {
        steamId: "76561198000000001",
        personaName: "Alice",
        alias,
        bindings: {
          [`${target.channel}:${target.type}:${target.id}`]: {
            userId: boundUser?.userId || "",
            nickname,
          },
        },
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
        hasNickname: Boolean(nickname),
      };
    },
    async setNickname(nickname, { target }) {
      const account = accounts[0];
      if (!account) return null;
      const key = `${target.channel}:${target.type}:${target.id}`;
      account.bindings[key] = { ...account.bindings[key], nickname };
      return account;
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
    async renderStatusCard() {
      if (failStatusCard) {
        throw new Error("render failed");
      }
      return Buffer.from("STATUSPNG");
    },
    async removeAccount(query, { userId }) {
      if (!query && userId) {
        return accounts.pop() ?? null;
      }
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
      replies.push({ type: "group", id, message, text: message[0]?.data?.text ?? "", options });
    },
    async sendPrivateMessage(id, message, options) {
      replies.push({ type: "private", id, message, text: message[0]?.data?.text ?? "", options });
    },
    ...(overrides.getGroupMemberName
      ? { getGroupMemberName: overrides.getGroupMemberName }
      : {}),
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
        cardEnabled: true,
        ...overrides.steam,
      },
    },
    clients: { qqbot: client, onebot: client },
    steamMonitor,
    logger: captureLogger(),
  });

  return {
    router,
    replies,
    setFailStatusCard(value) {
      failStatusCard = value;
    },
  };
}

function groupEvent(text, id = "msg-1", extras = {}) {
  return {
    post_type: "message",
    message_type: "group",
    channel: "qqbot",
    self_id: "bot-1",
    user_id: "user-1",
    group_id: "group-1",
    message_id: id,
    message: [{ type: "text", data: { text } }],
    ...extras,
  };
}

test("CommandRouter handles ping, QQ Official nickname tip, /steam name, image card status with fallback, and /steam del", async () => {
  const { router, replies, setFailStatusCard } = makeRouter();

  await router.handleEvent(groupEvent("/ping", "m1"));
  assert.equal(replies.at(-1).text, "pong");
  assert.deepEqual(replies.at(-1).options, { replyTo: "m1" });

  // Adding on QQ Official Bot without explicit nickname shows tip and privacy tip.
  await router.handleEvent(groupEvent("/steam add private_user", "m2"));
  assert.match(replies.at(-1).text, /已新增並綁定 Steam 監控帳號/);
  assert.match(replies.at(-1).text, /\/steam name/);
  assert.match(replies.at(-1).text, /遊戲詳細資訊/);

  // Update nickname via /steam name.
  await router.handleEvent(groupEvent("/steam name 我的群昵称", "m3"));
  assert.match(replies.at(-1).text, /我的群昵称（Alice）/);

  await router.handleEvent(groupEvent("/steam list", "m4"));
  assert.match(replies.at(-1).text, /我的群昵称（Alice）/);

  // Status defaults to image card.
  await router.handleEvent(groupEvent("/steam", "m5"));
  assert.equal(replies.at(-1).message[0].type, "image");
  assert.equal(replies.at(-1).message[0].data.name, "steam-status.png");

  // Status card failure falls back to text.
  setFailStatusCard(true);
  await router.handleEvent(groupEvent("/steam", "m6"));
  assert.equal(replies.at(-1).message[0].type, "text");
  assert.match(replies.at(-1).text, /Baldur's Gate 3/);

  await router.handleEvent(groupEvent("/steam check", "m7"));
  assert.match(replies.at(-1).text, /發送 1 則狀態通知/);

  // Unbind self without arg.
  await router.handleEvent(groupEvent("/steam del", "m8"));
  assert.match(replies.at(-1).text, /已移除 Steam 監控帳號/);
});

test("CommandRouter captures OneBot sender.card nickname automatically", async () => {
  const { router, replies } = makeRouter();
  await router.handleEvent(
    groupEvent("/steam add 76561198000000001", "ob1", {
      channel: "onebot",
      sender: { card: "群名片小红", nickname: "QQ昵称" },
    }),
  );
  assert.match(replies.at(-1).text, /群名片小红（Alice）/);
  assert.doesNotMatch(replies.at(-1).text, /\/steam name/);
});

test("CommandRouter calls client.getGroupMemberName on QQ Official Bot when sender_name is absent", async () => {
  const lookups = [];
  const { router, replies } = makeRouter({
    getGroupMemberName: async (groupId, userId) => {
      lookups.push({ groupId, userId });
      return "API获取的群昵称";
    },
  });

  await router.handleEvent(groupEvent("/steam add 76561198000000001", "qq-api-1"));
  assert.deepEqual(lookups, [{ groupId: "group-1", userId: "user-1" }]);
  assert.match(replies.at(-1).text, /API获取的群昵称（Alice）/);
  assert.doesNotMatch(replies.at(-1).text, /\/steam name/);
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
