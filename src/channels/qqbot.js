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

/**
 * HTTP-only QQ Official Bot client.
 * Does not open a Gateway WebSocket so it can share an appId with another bot safely.
 */
export class QQBotClient {
  constructor({ config, logger, fetchImpl = globalThis.fetch }) {
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.accessToken = "";
    this.accessTokenExpiresAt = 0;
    this.channel = "qqbot";
  }

  async start() {
    if (!this.config.enabled) {
      this.logger.info("QQ official Bot HTTP channel is disabled");
      return;
    }
    if (!this.config.appId || !this.config.clientSecret) {
      throw new Error("qqbot.enabled is true, but qqbot.appId or qqbot.clientSecret is empty");
    }

    this.logger.info("QQ official Bot HTTP client ready (no Gateway WebSocket)", {
      appId: this.config.appId,
      apiBaseUrl: this.config.apiBaseUrl,
    });
  }

  async stop() {
    // No persistent connections to close in HTTP-only mode.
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

  async sendGroupMessage(groupId, message) {
    const content = extractText(message);
    if (!content) {
      return {};
    }

    return this.request(
      "POST",
      `/v2/groups/${encodeURIComponent(groupId)}/messages`,
      { msg_type: 0, content },
    );
  }
}
