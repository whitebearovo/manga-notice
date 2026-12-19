import { EventEmitter } from "node:events";

const MESSAGE_EVENTS = new Set([
  "C2C_MESSAGE_CREATE",
  "GROUP_AT_MESSAGE_CREATE",
  "GROUP_MESSAGE_CREATE",
]);

export class QQBotApiError extends Error {
  constructor(message, { status, code, traceId, response } = {}) {
    super(message);
    this.name = "QQBotApiError";
    this.status = status;
    this.code = code;
    this.traceId = traceId;
    this.response = response;
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function stripBotMentions(content) {
  return String(content ?? "")
    .replace(/<@!?[^>]+>/g, "")
    .trim();
}

function stableString(value) {
  if (value === undefined || value === null) {
    return "";
  }
  return String(value);
}

export function extractText(message) {
  if (typeof message === "string") {
    return message.trim();
  }
  if (Array.isArray(message)) {
    return message
      .filter((segment) => segment && segment.type === "text")
      .map((segment) => String(segment.data?.text ?? ""))
      .join("")
      .trim();
  }
  if (message && typeof message === "object" && message.type === "text") {
    return String(message.data?.text ?? "").trim();
  }
  return "";
}

export function normalizeQQBotEvent(eventType, data, selfId) {
  if (!MESSAGE_EVENTS.has(eventType) || !data || typeof data !== "object") {
    return null;
  }

  const author = data.author && typeof data.author === "object" ? data.author : {};
  const isGroup = eventType !== "C2C_MESSAGE_CREATE";
  const userId = isGroup
    ? author.member_openid ?? author.user_openid ?? author.id
    : author.user_openid ?? author.id;
  const groupId = isGroup ? data.group_openid ?? author.group_openid : undefined;
  const message = [];

  if (eventType === "GROUP_AT_MESSAGE_CREATE" && selfId) {
    message.push({ type: "at", data: { qq: String(selfId) } });
  }

  const content = stripBotMentions(data.content);
  if (content) {
    message.push({ type: "text", data: { text: content } });
  }

  return {
    time: Number(data.timestamp) || Math.floor(Date.now() / 1000),
    self_id: selfId ?? "",
    post_type: "message",
    message_type: isGroup ? "group" : "private",
    sub_type: eventType === "C2C_MESSAGE_CREATE" ? "friend" : "normal",
    channel: "qqbot",
    raw_event_type: eventType,
    message_id: stableString(data.id),
    user_id: stableString(userId),
    sender_name: stableString(
      author.member_nickname ?? data.member?.nick ?? author.nick ?? author.username,
    ),
    ...(isGroup ? { group_id: stableString(groupId) } : {}),
    message,
    message_scene: data.message_scene ?? null,
  };
}

/**
 * QQ Official Bot client supporting HTTP-only mode (default) and optional Gateway WebSocket.
 */
export class QQBotClient extends EventEmitter {
  constructor({
    config,
    logger,
    fetchImpl = globalThis.fetch,
    WebSocketImpl = null,
    enableGateway = false,
  }) {
    super();
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.WebSocketImpl = WebSocketImpl;
    this.enableGateway = Boolean(enableGateway);
    this.accessToken = "";
    this.accessTokenExpiresAt = 0;
    this.gatewayUrl = "";
    this.socket = null;
    this.sessionId = "";
    this.sequence = null;
    this.selfId = "";
    this.heartbeatTimer = null;
    this.heartbeatPending = false;
    this.replySequences = new Map();
    this.reconnectDelay = 3000;
    this.stopping = true;
    this.loopPromise = null;
    this.channel = "qqbot";
  }

  async start() {
    if (!this.config.enabled) {
      this.logger.info("QQ official Bot channel is disabled");
      return;
    }
    if (!this.config.appId || !this.config.clientSecret) {
      throw new Error("qqbot.enabled is true, but qqbot.appId or qqbot.clientSecret is empty");
    }

    if (!this.enableGateway) {
      this.logger.info("QQ official Bot HTTP client ready (no Gateway WebSocket)", {
        appId: this.config.appId,
        apiBaseUrl: this.config.apiBaseUrl,
      });
      return;
    }

    if (!this.WebSocketImpl) {
      const wsModule = await import("ws");
      this.WebSocketImpl = wsModule.default;
    }

    this.stopping = false;
    this.loopPromise = this.connectLoop();
    this.logger.info("QQ official Bot WebSocket client started", {
      appId: this.config.appId,
      intents: this.config.intents ?? 33554432,
      apiBaseUrl: this.config.apiBaseUrl,
    });
  }

  async connectLoop() {
    while (!this.stopping) {
      try {
        await this.connectOnce();
        this.reconnectDelay = 3000;
      } catch (error) {
        if (!this.stopping) {
          this.logger.warn("QQ official gateway connection failed", { message: error.message });
        }
      }

      if (this.stopping) {
        break;
      }
      const delay = this.reconnectDelay;
      this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
      this.logger.info("Scheduling QQ official gateway reconnect", { delayMs: delay });
      await sleep(delay);
    }
  }

  async connectOnce() {
    await this.ensureAccessToken();
    if (!this.gatewayUrl) {
      const gateway = await this.request("GET", "/gateway/bot");
      this.gatewayUrl = stableString(gateway.url);
    }
    if (!this.gatewayUrl) {
      throw new Error("QQ official gateway response did not include a WebSocket URL");
    }

    const socket = new this.WebSocketImpl(this.gatewayUrl, {
      headers: { "User-Agent": "manga-notice/1.0" },
    });
    this.socket = socket;
    this.logger.info("Connecting to QQ official WebSocket gateway", { url: this.gatewayUrl });

    await new Promise((resolve, reject) => {
      let opened = false;
      let settled = false;
      const openTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          socket.terminate();
        } catch {}
        reject(new Error("QQ official gateway connection timed out"));
      }, this.config.actionTimeoutMs);

      socket.once("open", () => {
        opened = true;
        clearTimeout(openTimer);
        this.reconnectDelay = 3000;
        this.logger.info("QQ official WebSocket connected");
      });

      socket.on("message", (raw, isBinary) => {
        if (isBinary) {
          this.logger.warn("Ignoring binary QQ official gateway frame");
          return;
        }
        let payload;
        try {
          payload = JSON.parse(raw.toString());
        } catch {
          this.logger.warn("Ignoring invalid QQ official gateway JSON");
          return;
        }
        this.handleGatewayPayload(payload).catch((error) => {
          this.logger.warn("QQ official gateway payload handling failed", {
            message: error.message,
          });
        });
      });

      socket.on("error", (error) => {
        this.logger.warn("QQ official WebSocket error", { message: error.message });
        if (!opened && !settled) {
          settled = true;
          clearTimeout(openTimer);
          reject(error);
        }
      });

      socket.on("close", (code, reason) => {
        clearTimeout(openTimer);
        this.stopHeartbeat();
        if (this.socket === socket) {
          this.socket = null;
        }
        this.logger.warn("QQ official WebSocket closed", {
          code,
          reason: reason?.toString?.() ?? "",
          session: Boolean(this.sessionId),
        });
        if (settled) {
          resolve();
          return;
        }
        settled = true;
        if (opened) {
          resolve();
        } else {
          reject(new Error(`QQ official gateway closed before ready (${code})`));
        }
      });
    });
  }

  async handleGatewayPayload(payload) {
    if (Number.isInteger(payload?.s)) {
      this.sequence = payload.s;
    }

    if (payload.op === 10) {
      const heartbeatInterval = Number(payload.d?.heartbeat_interval) || 45000;
      this.startHeartbeat(heartbeatInterval);
      await this.sendGatewayAuthentication();
      return;
    }

    if (payload.op === 0) {
      if (payload.t === "READY") {
        this.sessionId = stableString(payload.d?.session_id);
        this.selfId = stableString(payload.d?.user?.id);
        this.emit("connection", { selfId: this.selfId, sessionId: this.sessionId });
        this.logger.info("QQ official gateway ready", {
          selfId: this.selfId,
          shard: payload.d?.shard,
        });
        return;
      }
      if (payload.t === "RESUMED") {
        this.logger.info("QQ official gateway session resumed", { sessionId: this.sessionId });
        return;
      }

      const event = normalizeQQBotEvent(payload.t, payload.d, this.selfId || this.config.appId);
      if (event) {
        this.emit("event", event, { selfId: event.self_id });
      }
      return;
    }

    if (payload.op === 11) {
      this.heartbeatPending = false;
      return;
    }

    if (payload.op === 7) {
      this.logger.info("QQ official gateway requested reconnect");
      this.closeSocket(4000, "reconnect");
      return;
    }

    if (payload.op === 9) {
      this.logger.warn("QQ official gateway invalidated the session", { payload: payload.d });
      this.sessionId = "";
      this.sequence = null;
      this.accessToken = "";
      this.accessTokenExpiresAt = 0;
      this.closeSocket(4001, "invalid session");
    }
  }

  async sendGatewayAuthentication() {
    const token = `QQBot ${await this.ensureAccessToken()}`;
    if (this.sessionId && this.sequence !== null) {
      await this.sendGateway(6, {
        token,
        session_id: this.sessionId,
        seq: this.sequence,
      });
      return;
    }

    await this.sendGateway(2, {
      token,
      intents: this.config.intents ?? 33554432,
      shard: [this.config.shardIndex ?? 0, this.config.shardCount ?? 1],
      properties: {
        $os: "linux",
        $browser: "manga-notice",
        $device: "manga-notice",
      },
    });
  }

  sendGateway(op, data) {
    const socket = this.socket;
    if (!socket || socket.readyState !== this.WebSocketImpl.OPEN) {
      throw new Error("QQ official gateway WebSocket is not open");
    }
    return new Promise((resolve, reject) => {
      socket.send(JSON.stringify({ op, d: data }), (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  startHeartbeat(intervalMs) {
    this.stopHeartbeat();
    this.heartbeatPending = false;
    this.heartbeatTimer = setInterval(() => {
      if (this.heartbeatPending) {
        this.logger.warn("QQ official heartbeat was not acknowledged; reconnecting");
        this.closeSocket(4000, "heartbeat timeout");
        return;
      }
      this.heartbeatPending = true;
      this.sendGateway(1, this.sequence).catch((error) => {
        this.logger.warn("Unable to send QQ official heartbeat", { message: error.message });
        this.closeSocket(4000, "heartbeat failed");
      });
    }, intervalMs);
    this.heartbeatTimer.unref?.();
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    this.heartbeatPending = false;
  }

  closeSocket(code, reason) {
    const socket = this.socket;
    if (!socket) return;
    try {
      socket.close(code, reason);
    } catch {
      try {
        socket.terminate();
      } catch {}
    }
  }

  async stop() {
    this.stopping = true;
    this.stopHeartbeat();
    this.closeSocket(1000, "shutdown");
    if (this.socket) {
      try {
        this.socket.terminate();
      } catch {}
      this.socket = null;
    }
    if (this.loopPromise) {
      await Promise.race([this.loopPromise, sleep(3000)]);
      this.loopPromise = null;
    }
  }

  async ensureAccessToken(force = false) {
    if (!force && this.accessToken && Date.now() < this.accessTokenExpiresAt - 60000) {
      return this.accessToken;
    }

    const response = await this.fetchImpl(`${this.config.apiBaseUrl}/app/getAppAccessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        appId: this.config.appId,
        clientSecret: this.config.clientSecret,
      }),
      signal: AbortSignal.timeout(this.config.actionTimeoutMs),
    });
    const data = await this.readResponse(response);
    if (data.code !== undefined || data.access_token === undefined) {
      throw new QQBotApiError("Unable to obtain QQ official Bot access token", {
        status: response.status,
        code: data.code,
        response: data,
      });
    }

    this.accessToken = stableString(data.access_token);
    this.accessTokenExpiresAt = Date.now() + Math.max(60, Number(data.expires_in) || 7200) * 1000;
    this.logger.info("QQ official Bot access token refreshed");
    return this.accessToken;
  }

  async request(method, apiPath, body, { authenticated = true, retryAuth = true, timeoutMs } = {}) {
    const headers = { "Content-Type": "application/json; charset=utf-8" };
    if (authenticated) {
      headers.Authorization = `QQBot ${await this.ensureAccessToken()}`;
    }

    const response = await this.fetchImpl(`${this.config.apiBaseUrl}${apiPath}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs ?? this.config.actionTimeoutMs),
    });
    const data = await this.readResponse(response);

    if (authenticated && response.status === 401 && retryAuth) {
      await this.ensureAccessToken(true);
      return this.request(method, apiPath, body, {
        authenticated,
        retryAuth: false,
        timeoutMs,
      });
    }

    if (!response.ok || (data && data.err_code !== undefined && Number(data.err_code) !== 0)) {
      throw new QQBotApiError(
        `QQ official API ${method} ${apiPath} failed: ${data?.message ?? response.statusText}`,
        {
          status: response.status,
          code: data?.err_code ?? data?.code,
          traceId: data?.trace_id,
          response: data,
        },
      );
    }

    return data ?? {};
  }

  async readResponse(response) {
    if (response.status === 204) {
      return {};
    }
    const text = await response.text();
    if (!text) {
      return {};
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new QQBotApiError("QQ official API returned invalid JSON", {
        status: response.status,
        response: text,
      });
    }
  }

  applyPassiveReply(payload, replyTo) {
    if (!replyTo) {
      return;
    }
    const nextSequence = (this.replySequences.get(replyTo) ?? 0) + 1;
    this.replySequences.set(replyTo, nextSequence);
    const cleanup = setTimeout(() => this.replySequences.delete(replyTo), 10 * 60 * 1000);
    cleanup.unref?.();
    payload.msg_id = replyTo;
    payload.msg_seq = nextSequence;
  }

  async uploadImageBase64(targetType, targetId, fileReference, fileName = "steam-card.png") {
    const raw = stableString(fileReference).trim();
    if (!raw) {
      throw new Error("Official QQ image segment is missing its file data");
    }
    const base64 = raw.startsWith("base64://") ? raw.slice("base64://".length) : raw;
    const scope = targetType === "group" ? "groups" : "users";
    const uploaded = await this.request(
      "POST",
      `/v2/${scope}/${encodeURIComponent(targetId)}/files`,
      {
        file_type: 1,
        file_name: stableString(fileName || "steam-card.png"),
        file_data: base64,
        srv_send_msg: false,
      },
      { timeoutMs: Math.max(30000, this.config.actionTimeoutMs) },
    );
    if (!uploaded.file_info) {
      throw new Error("QQ official image upload did not return file_info");
    }
    return uploaded.file_info;
  }

  async sendOfficialMessage(targetType, targetId, message, options = {}) {
    const content = extractText(message);
    const images = Array.isArray(message)
      ? message.filter((segment) => segment && segment.type === "image")
      : message && typeof message === "object" && message.type === "image"
        ? [message]
        : [];
    if (!content && images.length === 0) {
      return {};
    }

    const replyTo = stableString(options.replyTo ?? options.messageId);
    const scope = targetType === "group" ? "groups" : "users";
    let lastResult = {};

    if (content) {
      const payload = { msg_type: 0, content };
      this.applyPassiveReply(payload, replyTo);
      lastResult = await this.request(
        "POST",
        `/v2/${scope}/${encodeURIComponent(targetId)}/messages`,
        payload,
      );
    }

    for (const image of images) {
      const fileInfo = await this.uploadImageBase64(
        targetType,
        targetId,
        image.data?.file,
        image.data?.name || image.data?.file_name || "steam-card.png",
      );
      const payload = {
        msg_type: 7,
        media: { file_info: fileInfo },
      };
      this.applyPassiveReply(payload, replyTo);
      lastResult = await this.request(
        "POST",
        `/v2/${scope}/${encodeURIComponent(targetId)}/messages`,
        payload,
      );
    }

    return lastResult;
  }

  async sendGroupMessage(groupId, message, options = {}) {
    return this.sendOfficialMessage("group", groupId, message, options);
  }

  async getGroupMemberName(groupId, userId) {
    if (!groupId || !userId) {
      return "";
    }
    try {
      const data = await this.request(
        "GET",
        `/v2/groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`,
      );
      return stableString(data.member_nickname || data.nick || data.username).trim();
    } catch (error) {
      this.logger.debug("Unable to fetch QQ official group member info", {
        code: error.code,
        status: error.status,
        message: error.message,
      });
      return "";
    }
  }

  async sendPrivateMessage(userId, message, options = {}) {
    return this.sendOfficialMessage("private", userId, message, options);
  }
}
