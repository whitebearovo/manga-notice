import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { QQBotClient, QQBotApiError, normalizeQQBotEvent } from "../src/channels/qqbot.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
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

function qqConfig(overrides = {}) {
  return {
    enabled: true,
    appId: "test-app-id",
    clientSecret: "test-client-secret",
    apiBaseUrl: "https://api.example.test",
    actionTimeoutMs: 2000,
    ...overrides,
  };
}

test("fetches access token once, caches it, and sends group text messages via HTTP", async () => {
  const requests = [];
  const logger = captureLogger();
  const client = new QQBotClient({
    config: qqConfig(),
    logger,
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith("/app/getAppAccessToken")) {
        return jsonResponse({ access_token: "token-1", expires_in: 7200 });
      }
      return jsonResponse({ id: "msg-1" });
    },
  });

  await client.start();
  await client.sendGroupMessage("group-openid-1", [{ type: "text", data: { text: "Part 1" } }]);
  await client.sendGroupMessage("group-openid-1", "Part 2");
  await client.stop();

  const tokenRequests = requests.filter((r) => r.url.endsWith("/app/getAppAccessToken"));
  const msgRequests = requests.filter((r) => r.url.endsWith("/v2/groups/group-openid-1/messages"));
  assert.equal(tokenRequests.length, 1);
  assert.equal(msgRequests.length, 2);
  assert.equal(msgRequests[0].options.headers.Authorization, "QQBot token-1");
  assert.deepEqual(JSON.parse(msgRequests[0].options.body), { msg_type: 0, content: "Part 1" });
  assert.deepEqual(JSON.parse(msgRequests[1].options.body), { msg_type: 0, content: "Part 2" });
  assert.doesNotMatch(logger.lines.join("\n"), /test-client-secret|token-1/);
});

test("refreshes access token and retries once on HTTP 401", async () => {
  let tokenCount = 0;
  let messageAttempts = 0;
  const authHeaders = [];
  const client = new QQBotClient({
    config: qqConfig(),
    logger: captureLogger(),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/app/getAppAccessToken")) {
        tokenCount += 1;
        return jsonResponse({ access_token: `token-${tokenCount}`, expires_in: 7200 });
      }
      messageAttempts += 1;
      authHeaders.push(options.headers.Authorization);
      if (messageAttempts === 1) {
        return jsonResponse({ message: "unauthorized" }, 401);
      }
      return jsonResponse({ id: "msg-ok" });
    },
  });

  const result = await client.sendGroupMessage("group-openid-1", "Retry test");
  assert.equal(result.id, "msg-ok");
  assert.equal(tokenCount, 2);
  assert.equal(messageAttempts, 2);
  assert.deepEqual(authHeaders, ["QQBot token-1", "QQBot token-2"]);
});

test("start rejects empty appId or clientSecret when enabled, and throws QQBotApiError on failure", async () => {
  const invalidClient = new QQBotClient({
    config: qqConfig({ appId: "", clientSecret: "" }),
    logger: captureLogger(),
  });
  await assert.rejects(invalidClient.start(), /appId or qqbot\.clientSecret is empty/);

  const failingClient = new QQBotClient({
    config: qqConfig(),
    logger: captureLogger(),
    fetchImpl: async (url) => {
      if (url.endsWith("/app/getAppAccessToken")) {
        return jsonResponse({ access_token: "token-1", expires_in: 7200 });
      }
      return jsonResponse({ err_code: 5001, message: "bad request" }, 400);
    },
  });

  await assert.rejects(
    failingClient.sendGroupMessage("group-openid-1", "hello"),
    (error) => error instanceof QQBotApiError && error.code === 5001,
  );
});

class FakeWebSocket extends EventEmitter {
  static OPEN = 1;
  static CLOSED = 3;

  constructor(url) {
    super();
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    setImmediate(() => {
      this.readyState = FakeWebSocket.OPEN;
      this.emit("open");
      this.emit(
        "message",
        Buffer.from(JSON.stringify({ op: 10, d: { heartbeat_interval: 30000 } })),
      );
    });
  }

  send(raw, callback) {
    const payload = JSON.parse(raw.toString());
    this.sent.push(payload);
    if (payload.op === 2) {
      setImmediate(() => {
        this.emit(
          "message",
          Buffer.from(
            JSON.stringify({
              op: 0,
              s: 1,
              t: "READY",
              d: { session_id: "sess-1", user: { id: "bot-openid" }, shard: [0, 1] },
            }),
          ),
        );
      });
    }
    callback?.();
  }

  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", code, Buffer.from(reason));
  }

  terminate() {
    this.close(1006, "terminated");
  }
}

test("normalizeQQBotEvent strips mentions and handles C2C and group events", () => {
  const priv = normalizeQQBotEvent(
    "C2C_MESSAGE_CREATE",
    {
      id: "m1",
      content: "<@!bot-openid> /steam",
      author: { user_openid: "u1" },
    },
    "bot-openid",
  );
  assert.equal(priv.message_type, "private");
  assert.equal(priv.user_id, "u1");
  assert.deepEqual(priv.message, [{ type: "text", data: { text: "/steam" } }]);

  const grp = normalizeQQBotEvent(
    "GROUP_AT_MESSAGE_CREATE",
    {
      id: "m2",
      content: "<@!bot-openid> /steam list",
      group_openid: "g1",
      author: {
        member_openid: "u2",
        username: "全局昵称",
        member_nickname: "群名片昵称",
      },
    },
    "bot-openid",
  );
  assert.equal(grp.message_type, "group");
  assert.equal(grp.group_id, "g1");
  assert.equal(grp.sender_name, "群名片昵称");
  assert.equal(grp.message[0].type, "at");
  assert.equal(grp.message[1].data.text, "/steam list");
});

test("QQBotClient supports optional Gateway WebSocket and passive replies", async () => {
  const bodies = [];
  const client = new QQBotClient({
    config: qqConfig({ intents: 33554432, shardIndex: 0, shardCount: 1 }),
    logger: captureLogger(),
    enableGateway: true,
    WebSocketImpl: FakeWebSocket,
    fetchImpl: async (url, options) => {
      if (url.endsWith("/app/getAppAccessToken")) {
        return jsonResponse({ access_token: "token-gw", expires_in: 7200 });
      }
      if (url.endsWith("/gateway/bot")) {
        return jsonResponse({ url: "wss://gateway.example.test/websocket" });
      }
      bodies.push({ url, body: JSON.parse(options.body) });
      return jsonResponse({ id: "reply-1" });
    },
  });

  const events = [];
  client.on("event", (event) => events.push(event));
  const ready = new Promise((resolve) => client.once("connection", resolve));

  await client.start();
  await ready;

  // Simulate incoming GROUP_AT_MESSAGE_CREATE.
  await client.handleGatewayPayload({
    op: 0,
    s: 2,
    t: "GROUP_AT_MESSAGE_CREATE",
    d: {
      id: "incoming-1",
      content: "<@!bot-openid> /ping",
      group_openid: "g-open-1",
      author: { member_openid: "u-open-1" },
    },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].message_id, "incoming-1");

  await client.sendGroupMessage("g-open-1", "pong", { replyTo: "incoming-1" });
  await client.sendPrivateMessage("u-open-1", "hi", { replyTo: "incoming-2" });
  await client.stop();

  assert.deepEqual(bodies[0].body, {
    msg_type: 0,
    content: "pong",
    msg_id: "incoming-1",
    msg_seq: 1,
  });
  assert.equal(bodies[1].url.endsWith("/v2/users/u-open-1/messages"), true);
  assert.equal(bodies[1].body.msg_id, "incoming-2");
  assert.equal(bodies[1].body.msg_seq, 1);
});

test("QQBotClient uploads base64 images and sends msg_type 7 media messages", async () => {
  const requests = [];
  const client = new QQBotClient({
    config: qqConfig(),
    logger: captureLogger(),
    fetchImpl: async (url, options) => {
      requests.push({ url, body: options?.body ? JSON.parse(options.body) : null });
      if (url.endsWith("/app/getAppAccessToken")) {
        return jsonResponse({ access_token: "token-img", expires_in: 7200 });
      }
      if (url.endsWith("/v2/groups/g-1/files")) {
        return jsonResponse({ file_info: "file-info-123" });
      }
      return jsonResponse({ id: "media-msg-1" });
    },
  });

  await client.sendGroupMessage(
    "g-1",
    [{ type: "image", data: { file: "base64://UE5H", name: "steam-card.png" } }],
    { replyTo: "msg-orig" },
  );

  const upload = requests.find((r) => r.url.endsWith("/v2/groups/g-1/files"));
  const send = requests.find((r) => r.url.endsWith("/v2/groups/g-1/messages"));
  assert.ok(upload);
  assert.deepEqual(upload.body, {
    file_type: 1,
    file_name: "steam-card.png",
    file_data: "UE5H",
    srv_send_msg: false,
  });
  assert.ok(send);
  assert.deepEqual(send.body, {
    msg_type: 7,
    media: { file_info: "file-info-123" },
    msg_id: "msg-orig",
    msg_seq: 1,
  });
});

test("QQBotClient.getGroupMemberName queries member endpoint and returns empty string on permission error", async () => {
  const client = new QQBotClient({
    config: qqConfig(),
    logger: captureLogger(),
    fetchImpl: async (url) => {
      if (url.endsWith("/app/getAppAccessToken")) {
        return jsonResponse({ access_token: "token-member", expires_in: 7200 });
      }
      if (url.endsWith("/v2/groups/g-1/members/u-1")) {
        return jsonResponse({ member_openid: "u-1", username: "小明", member_nickname: "群昵称小明" });
      }
      if (url.endsWith("/v2/groups/g-1/members/u-denied")) {
        return jsonResponse({ err_code: 11253, message: "no permission" }, 403);
      }
      return jsonResponse({}, 404);
    },
  });

  assert.equal(await client.getGroupMemberName("g-1", "u-1"), "群昵称小明");
  assert.equal(await client.getGroupMemberName("g-1", "u-denied"), "");
});
