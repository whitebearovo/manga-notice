import fs from "node:fs/promises";
import path from "node:path";

const SENDING = "sending";
const PENDING_ACK = "pending-ack";

export class MangaApiError extends Error {
  constructor(message, { status = 0, code = "", cause } = {}) {
    super(message, { cause });
    this.name = "MangaApiError";
    this.status = status;
    this.code = code;
  }
}

export function splitMessageText(text, maxChars) {
  const normalized = String(text ?? "").replace(/\r\n?/g, "\n");
  const limit = Math.max(1, Number(maxChars) || 1);
  const parts = [];
  let offset = 0;

  while (offset < normalized.length) {
    const remaining = normalized.length - offset;
    if (remaining <= limit) {
      parts.push(normalized.slice(offset));
      break;
    }

    let length = limit;
    const chunk = normalized.slice(offset, offset + limit);
    const newline = chunk.lastIndexOf("\n");
    const space = chunk.lastIndexOf(" ");
    if (newline >= Math.floor(limit / 2)) {
      length = newline + 1;
    } else if (space >= Math.floor(limit / 2)) {
      length = space + 1;
    }

    if (length < limit) {
      const lastCode = normalized.charCodeAt(offset + length - 1);
      if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
        length -= 1;
      }
    }
    if (length <= 0) {
      length = limit;
    }

    parts.push(normalized.slice(offset, offset + length));
    offset += length;
  }

  return parts;
}

function textMessage(text) {
  return [{ type: "text", data: { text } }];
}

export class MangaNotificationMonitor {
  constructor({
    config,
    client,
    clients,
    rootDir = process.cwd(),
    logger,
    fetchImpl = globalThis.fetch,
    channelEnabled = true,
    statePath,
  }) {
    this.config = config;
    this.client = client ?? clients?.[config.channel];
    this.rootDir = rootDir;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.channelEnabled = channelEnabled;
    this.statePath = statePath ?? path.resolve(rootDir, config.stateFile);
    this.pendingState = null;
    this.timer = null;
    this.initialTimer = null;
    this.running = false;
    this.stopping = false;
  }

  async initState() {
    if (!String(this.config.apiToken ?? "").trim()) {
      throw new Error("Manga notifications are enabled, but MANGA_API_TOKEN is empty");
    }

    this.pendingState = await this.loadState();
    if (!this.pendingState || this.pendingState.phase !== PENDING_ACK) {
      this.validateSendTarget();
    }
  }

  async start() {
    if (!this.config.enabled) {
      this.logger.info("Manga notifications are disabled in config");
      return;
    }

    await this.initState();

    this.stopping = false;
    const initialDelayMs = Math.min(Math.max(3000, this.config.intervalMs), 15000);
    // Do NOT call .unref(): in HTTP-only qqbot mode these timers keep the Node.js event loop alive.
    this.initialTimer = setTimeout(() => void this.runOnce(), initialDelayMs);
    this.timer = setInterval(() => void this.runOnce(), this.config.intervalMs);
    this.logger.info("Manga notification monitor started", {
      channel: this.config.channel,
      intervalMs: this.config.intervalMs,
      state: this.pendingState?.phase ?? "empty",
    });
  }

  async runSingleCheck() {
    await this.initState();
    return this.runOnce();
  }

  async runOnce() {
    if (this.running) {
      return false;
    }
    this.running = true;
    try {
      await this.runCycle();
      return true;
    } catch (error) {
      const causeDetail =
        error.cause?.cause?.code ||
        error.cause?.cause?.message ||
        error.cause?.code ||
        error.cause?.message;
      this.logger.warn("Manga notification check failed", {
        status: error instanceof MangaApiError ? error.status : undefined,
        code: error instanceof MangaApiError ? error.code : undefined,
        message: error.message,
        ...(causeDetail ? { cause: causeDetail } : {}),
      });
      return false;
    } finally {
      this.running = false;
    }
  }

  async runCycle() {
    const state = this.pendingState;
    if (state?.phase === PENDING_ACK) {
      await this.acknowledge(state);
      return;
    }
    if (state?.phase === SENDING) {
      await this.sendPendingAndAcknowledge(state);
      return;
    }
    if (state) {
      this.logger.warn("Ignoring manga notification state with an unknown phase", {
        phase: state.phase,
      });
      await this.clearState();
    }

    await this.pull();
  }

  async pull() {
    const response = await this.request("/api/notifications/qq/pull", {});
    if (response.ok !== true) {
      throw new Error("Manga pull response did not include ok=true");
    }
    if (response.hasUpdates !== true) {
      this.logger.info("Manga notification pull completed without updates", {
        reason: response.reason ?? "",
        checkedSeries: Number(response.checkedSeries) || 0,
      });
      return;
    }
    if (response.requiresAck !== true) {
      throw new Error("Manga pull returned updates without requiresAck=true");
    }

    const text = String(response.batch?.text ?? "");
    const signatures = response.signatures;
    if (!text.trim()) {
      throw new Error("Manga pull response has an empty batch.text");
    }
    if (!signatures || typeof signatures !== "object" || Object.keys(signatures).length === 0) {
      throw new Error("Manga pull response has empty signatures");
    }

    const now = new Date().toISOString();
    const state = {
      version: 1,
      phase: SENDING,
      batchText: text,
      parts: splitMessageText(text, this.config.maxMessageChars),
      signatures: { ...signatures },
      sentParts: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.saveState(state);
    this.pendingState = state;
    this.logger.info("Manga updates received", {
      signatures: Object.keys(signatures).length,
      parts: state.parts.length,
      channel: this.config.channel,
    });

    await this.sendPendingAndAcknowledge(state);
  }

  validateChannel() {
    if (!this.channelEnabled) {
      throw new Error(`Manga notification channel ${this.config.channel} is not enabled`);
    }
    if (!this.client) {
      throw new Error(`Manga notification channel is unavailable: ${this.config.channel}`);
    }
  }

  validateSendTarget() {
    if (!String(this.config.targetId ?? "").trim()) {
      throw new Error("Manga notifications require manga.targetId or QQ_GROUP_ID");
    }
    this.validateChannel();
  }

  async sendPendingAndAcknowledge(state) {
    if (!Array.isArray(state.parts) || state.parts.length === 0) {
      state.parts = splitMessageText(state.batchText, this.config.maxMessageChars);
    }
    state.sentParts = Math.max(0, Math.min(Number(state.sentParts) || 0, state.parts.length));
    this.validateSendTarget();

    while (state.sentParts < state.parts.length) {
      await this.client.sendGroupMessage(
        this.config.targetId,
        textMessage(state.parts[state.sentParts]),
      );
      state.sentParts += 1;
      state.updatedAt = new Date().toISOString();
      try {
        await this.saveState(state);
      } catch (error) {
        this.logger.warn("Manga message was sent but its progress could not be persisted", {
          part: state.sentParts,
          parts: state.parts.length,
          message: error.message,
        });
      }
      this.logger.info("Manga notification part sent", {
        part: state.sentParts,
        parts: state.parts.length,
      });
    }

    state.phase = PENDING_ACK;
    state.updatedAt = new Date().toISOString();
    this.pendingState = state;
    try {
      await this.saveState(state);
    } catch (error) {
      this.logger.warn("Unable to persist manga pending-ack state", {
        message: error.message,
      });
    }
    await this.acknowledge(state);
  }

  async acknowledge(state) {
    const signatures = state.signatures;
    if (!signatures || Object.keys(signatures).length === 0) {
      throw new Error("Manga pending-ack state has no signatures");
    }

    const response = await this.request("/api/notifications/qq/ack", { signatures });
    if (response.ok !== true) {
      throw new Error("Manga ACK response did not include ok=true");
    }

    const expected = Object.keys(signatures).length;
    const ackedCount = Number(response.ackedCount) || 0;
    const acked = response.acked && typeof response.acked === "object" ? response.acked : {};
    const ignored = Array.isArray(response.ignored) ? response.ignored : [];
    if (Object.keys(acked).length > 0 && ackedCount !== Object.keys(acked).length) {
      this.logger.warn("Manga ACK ackedCount does not match acked entries", {
        ackedCount,
        acked: Object.keys(acked).length,
      });
    }

    const reasons = [...new Set(ignored.map((item) => String(item?.reason ?? "")).filter(Boolean))];
    const complete = ackedCount >= expected || ackedCount + ignored.length >= expected;
    if (!complete) {
      this.logger.warn("Manga ACK was incomplete; keeping pending-ack state", {
        expected,
        ackedCount,
        ignored: ignored.length,
        reasons,
      });
      return;
    }

    this.pendingState = null;
    await this.clearState();
    this.logger.info("Manga notification acknowledged", {
      ackedCount,
      ignored: ignored.length,
      reasons,
    });
  }

  async request(apiPath, body) {
    const url = `${String(this.config.apiBaseUrl).replace(/\/+$/, "")}${apiPath}`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiToken}`,
          "Content-Type": "application/json; charset=utf-8",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      throw new MangaApiError("Manga notification API network error", {
        cause: error,
      });
    }

    const text = await response.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (error) {
        throw new MangaApiError("Manga notification API returned invalid JSON", {
          status: response.status,
          cause: error,
        });
      }
    }

    if (!response.ok) {
      const code = String(data?.code ?? "");
      const detail = String(data?.error ?? response.statusText ?? "request failed");
      const suffix = code ? ` ${code}` : "";
      throw new MangaApiError(`Manga notification API HTTP ${response.status}${suffix}: ${detail}`, {
        status: response.status,
        code,
      });
    }
    return data ?? {};
  }

  async loadState() {
    try {
      const raw = await fs.readFile(this.statePath, "utf8");
      const state = JSON.parse(raw);
      if (!state || typeof state !== "object") {
        throw new Error("state file is empty");
      }
      state.phase = String(state.phase ?? "");
      state.batchText = String(state.batchText ?? "");
      state.parts = Array.isArray(state.parts) ? state.parts.map(String) : [];
      state.signatures =
        state.signatures && typeof state.signatures === "object" ? state.signatures : {};
      if (state.phase === SENDING && state.parts.length === 0 && state.batchText) {
        state.parts = splitMessageText(state.batchText, this.config.maxMessageChars);
      }
      return state;
    } catch (error) {
      if (error.code === "ENOENT") {
        return null;
      }
      throw new Error(`Unable to read manga notification state: ${error.message}`);
    }
  }

  async saveState(state) {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await fs.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await fs.rename(temporary, this.statePath);
  }

  async clearState() {
    try {
      await fs.unlink(this.statePath);
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.logger.warn("Unable to clear manga notification state", {
          message: error.message,
        });
      }
    }
  }

  stop() {
    this.stopping = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.initialTimer) {
      clearTimeout(this.initialTimer);
      this.initialTimer = null;
    }
  }
}
