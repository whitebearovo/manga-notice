import test from "node:test";
import assert from "node:assert/strict";
import { QQBotClient, QQBotApiError } from "../src/channels/qqbot.js";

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
