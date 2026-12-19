import crypto from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import { URL } from "node:url";
import WebSocket, { WebSocketServer } from "ws";

const ROLE_NAMES = new Set(["API", "Event", "Universal"]);

export class OneBotActionError extends Error {
  constructor(message, { status, retcode, data } = {}) {
    super(message);
    this.name = "OneBotActionError";
    this.status = status;
    this.retcode = retcode;
    this.data = data;
  }
}

function safeEqual(left, right) {
  const leftBuffer = Buffer.from(String(left));
  const rightBuffer = Buffer.from(String(right));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function normalizeRole(value) {
  if (value === undefined || value === null || value === "") {
    return "Universal";
  }

  const text = String(value);
  const matched = [...ROLE_NAMES].find((role) => role.toLowerCase() === text.toLowerCase());
  return matched ?? "Universal";
}

function requestToken(req, url) {
  const authorization = req.headers.authorization;
  if (authorization?.startsWith("Bearer ")) {
    return authorization.slice("Bearer ".length);
  }
  return url.searchParams.get("access_token") ?? "";
}

function normalizeId(value) {
  if (value === undefined || value === null) {
    return value;
  }

  const text = String(value);
  const number = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(number) ? number : text;
}

export class OneBotClient extends EventEmitter {
  constructor({ config, logger }) {
    super();
    this.config = config;
    this.logger = logger;
    this.connections = new Set();
    this.pending = new Map();
    this.sequence = 0;
    this.server = null;
    this.wss = null;
    this.forwardSocket = null;
    this.reconnectTimer = null;
    this.reconnectDelay = 3000;
    this.stopping = false;
    this.channel = "onebot";
  }

  async start() {
    this.stopping = false;
    if (this.config.mode === "reverse") {
      await this.startReverse();
      return;
    }
    this.startForward();
  }

  async startReverse() {
    const { host, port, path: wsPath, accessToken } = this.config;
    this.server = http.createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (req.method === "GET" && url.pathname === "/healthz") {
        const body = JSON.stringify(this.health());
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "no-store",
        });
        res.end(body);
        return;
      }

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
    });

    this.wss = new WebSocketServer({ noServer: true });
    this.server.on("upgrade", (req, socket, head) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const expectedPath = wsPath.endsWith("/") ? wsPath.slice(0, -1) : wsPath;
      const actualPath = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;

      if (actualPath !== expectedPath) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      if (accessToken && !safeEqual(requestToken(req, url), accessToken)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        this.attachSocket(ws, {
          selfId: req.headers["x-self-id"] ? String(req.headers["x-self-id"]) : null,
          role: normalizeRole(req.headers["x-client-role"]),
          direction: "reverse",
        });
      });
    });

    await new Promise((resolve, reject) => {
      const onError = (error) => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(port, host);
    });

    const address = this.server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    this.logger.info("OneBot reverse WebSocket is listening", {
      address: `ws://${host}:${actualPort}${wsPath}`,
      health: `http://${host}:${actualPort}/healthz`,
    });
  }

  startForward() {
    if (this.stopping || this.reconnectTimer) {
      return;
    }

    const headers = {
      "User-Agent": "manga-notice/1.0",
    };
    if (this.config.accessToken) {
      headers.Authorization = `Bearer ${this.config.accessToken}`;
    }

    let opened = false;
    const socket = new WebSocket(this.config.forwardUrl, { headers });
    this.forwardSocket = socket;

    socket.on("open", () => {
      opened = true;
      this.reconnectDelay = 3000;
      this.attachSocket(socket, {
        selfId: null,
        role: "Universal",
        direction: "forward",
      });
    });

    socket.on("error", (error) => {
      this.logger.warn("OneBot forward WebSocket error", { message: error.message });
    });

    socket.on("close", (code, reason) => {
      this.logger.warn("OneBot forward WebSocket closed", {
        code,
        reason: reason.toString(),
        opened,
      });
      this.forwardSocket = null;
      this.scheduleReconnect();
    });
  }

  scheduleReconnect() {
    if (this.stopping || this.reconnectTimer) {
      return;
    }

    const delay = this.reconnectDelay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.startForward();
    }, delay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 30000);
    this.logger.info("Scheduling OneBot reconnect", { delayMs: delay });
  }

  attachSocket(ws, metadata) {
    const connection = {
      id: crypto.randomUUID(),
      ws,
      selfId: metadata.selfId,
      role: metadata.role,
      direction: metadata.direction,
      connectedAt: Date.now(),
    };
    this.connections.add(connection);

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        this.logger.warn("Ignoring unsupported binary OneBot message");
        return;
      }

      let payload;
      try {
        payload = JSON.parse(data.toString());
      } catch {
        this.logger.warn("Ignoring invalid OneBot JSON");
        return;
      }

      if (payload && typeof payload === "object" && payload.echo !== undefined) {
        const echo = String(payload.echo);
        const pending = this.pending.get(echo);
        if (pending) {
          this.pending.delete(echo);
          clearTimeout(pending.timer);
          pending.resolve(payload);
          return;
        }
      }

      if (payload && typeof payload === "object" && payload.post_type) {
        this.emit("event", payload, { selfId: connection.selfId });
        return;
      }
    });

    ws.on("close", (code, reason) => {
      this.connections.delete(connection);
      this.rejectConnectionRequests(connection, new Error("OneBot connection closed"));
      this.emit("disconnect", {
        selfId: connection.selfId,
        role: connection.role,
        direction: connection.direction,
        code,
        reason: reason.toString(),
      });
      this.logger.info("OneBot connection closed", {
        selfId: connection.selfId,
        role: connection.role,
        code,
      });
    });

    ws.on("error", (error) => {
      this.logger.warn("OneBot WebSocket connection error", {
        selfId: connection.selfId,
        role: connection.role,
        message: error.message,
      });
    });

    this.emit("connection", {
      selfId: connection.selfId,
      role: connection.role,
      direction: connection.direction,
    });
    this.logger.info("OneBot connection established", {
      selfId: connection.selfId,
      role: connection.role,
      direction: connection.direction,
    });
  }

  rejectConnectionRequests(connection, error) {
    for (const [echo, pending] of this.pending) {
      if (pending.connection === connection) {
        this.pending.delete(echo);
        clearTimeout(pending.timer);
        pending.reject(error);
      }
    }
  }

  pickActionConnection(selfId) {
    const candidates = [...this.connections].filter(
      (connection) => connection.ws.readyState === WebSocket.OPEN && connection.role !== "Event",
    );
    const matching = selfId
      ? candidates.filter((connection) => String(connection.selfId) === String(selfId))
      : candidates;
    const pool = matching.length > 0 ? matching : selfId ? [] : candidates;

    pool.sort((left, right) => {
      const rank = { Universal: 0, API: 1 };
      return (rank[left.role] ?? 2) - (rank[right.role] ?? 2);
    });
    return pool[0] ?? null;
  }

  async sendAction(action, params = {}, { selfId = null, timeoutMs = this.config.actionTimeoutMs } = {}) {
    const connection = this.pickActionConnection(selfId);
    if (!connection) {
      throw new OneBotActionError("No OneBot action connection is available", { status: "failed" });
    }

    const echo = `manga-notice-${process.pid}-${Date.now()}-${++this.sequence}`;
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(echo);
        reject(
          new OneBotActionError(`OneBot action timed out: ${action}`, {
            status: "failed",
          }),
        );
      }, timeoutMs);

      this.pending.set(echo, { resolve, reject, timer, connection });
      connection.ws.send(JSON.stringify({ action, params, echo }), (error) => {
        if (!error) {
          return;
        }

        const pending = this.pending.get(echo);
        if (pending) {
          this.pending.delete(echo);
          clearTimeout(pending.timer);
          pending.reject(error);
        }
      });
    });

    if (response.status === "failed") {
      throw new OneBotActionError(`OneBot action failed: ${action}`, {
        status: response.status,
        retcode: response.retcode,
        data: response.data,
      });
    }

    if (response.status !== "ok" && response.status !== "async") {
      throw new OneBotActionError(`Unexpected OneBot response status: ${response.status}`, {
        status: response.status,
        retcode: response.retcode,
        data: response.data,
      });
    }

    return response.data;
  }

  async sendGroupMessage(groupId, message, { selfId = null } = {}) {
    return this.sendAction(
      "send_group_msg",
      {
        group_id: normalizeId(groupId),
        message,
      },
      { selfId },
    );
  }

  async sendPrivateMessage(userId, message, { selfId = null } = {}) {
    return this.sendAction(
      "send_private_msg",
      {
        user_id: normalizeId(userId),
        message,
      },
      { selfId },
    );
  }

  async getGroupMemberName(groupId, userId, { selfId = null } = {}) {
    if (!groupId || !userId) {
      return "";
    }
    try {
      const data = await this.sendAction(
        "get_group_member_info",
        {
          group_id: normalizeId(groupId),
          user_id: normalizeId(userId),
        },
        { selfId },
      );
      return String(data?.card || data?.nickname || "").trim();
    } catch (error) {
      this.logger.debug("Unable to fetch OneBot group member info", {
        message: error.message,
      });
      return "";
    }
  }

  health() {
    return {
      ok: true,
      mode: this.config.mode,
      uptimeSeconds: Math.round(process.uptime()),
      connections: [...this.connections].map((connection) => ({
        role: connection.role,
        direction: connection.direction,
        connectedAt: new Date(connection.connectedAt).toISOString(),
      })),
      pendingActions: this.pending.size,
    };
  }

  async stop() {
    this.stopping = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.forwardSocket) {
      this.forwardSocket.close();
      this.forwardSocket = null;
    }
    for (const connection of [...this.connections]) {
      connection.ws.close();
    }
    this.connections.clear();

    for (const [echo, pending] of this.pending) {
      this.pending.delete(echo);
      clearTimeout(pending.timer);
      pending.reject(new Error("OneBot client stopped"));
    }

    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      await new Promise((resolve) => this.server.close(() => resolve()));
      this.server = null;
    }
  }
}
