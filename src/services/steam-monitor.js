import fs from "node:fs/promises";
import path from "node:path";

function textMessage(text) {
  return [{ type: "text", data: { text } }];
}

function targetKey(target) {
  return `${target.channel}:${target.type}:${target.id}`;
}

function normalizeTarget(target) {
  if (!target || typeof target !== "object") {
    return null;
  }
  const channel = String(target.channel ?? "").trim().toLowerCase();
  const type = String(target.type ?? "").trim().toLowerCase();
  const id = String(target.id ?? "").trim();
  if (!channel || !type || !id) {
    return null;
  }
  return { channel, type, id };
}

function mergeTargets(existing, additions) {
  const map = new Map();
  for (const raw of [...(existing ?? []), ...(additions ?? [])]) {
    const normalized = normalizeTarget(raw);
    if (normalized) {
      map.set(targetKey(normalized), normalized);
    }
  }
  return [...map.values()];
}

function hasTarget(account, target) {
  if (!target) {
    return true;
  }
  const key = targetKey(target);
  return (account.targets ?? []).some((item) => targetKey(item) === key);
}

function isDifferentGame(previous, current) {
  if (previous.gameId && current.gameId) {
    return String(previous.gameId) !== String(current.gameId);
  }
  return String(previous.gameName ?? "").trim() !== String(current.gameName ?? "").trim();
}

export function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return `${hours} 小時 ${minutes} 分鐘`;
  }
  if (minutes > 0) {
    return `${minutes} 分鐘`;
  }
  return `${seconds} 秒`;
}

export function formatAccountDisplayName(account) {
  const alias = String(account?.alias ?? "").trim();
  const personaName = String(account?.personaName ?? "").trim();
  if (alias && personaName && alias !== personaName) {
    return `${alias}（${personaName}）`;
  }
  return alias || personaName || String(account?.steamId ?? "未知帳號");
}

function formatStartedMessage(account, summary) {
  return [
    "【Steam 遊玩提醒】",
    `${formatAccountDisplayName(account)} 開始遊玩：${summary.gameName}`,
  ].join("\n");
}

function formatSwitchedMessage(account, previous, summary, elapsedMs) {
  const lines = [
    "【Steam 遊戲切換】",
    `${formatAccountDisplayName(account)} 切換遊戲：${previous.gameName} → ${summary.gameName}`,
  ];
  if (elapsedMs !== null) {
    lines.push(`上一款遊玩時長：${formatDuration(elapsedMs)}`);
  }
  return lines.join("\n");
}

function formatStoppedMessage(account, previous, elapsedMs) {
  const lines = [
    "【Steam 遊玩結束】",
    `${formatAccountDisplayName(account)} 結束遊玩：${previous.gameName}`,
  ];
  if (elapsedMs !== null) {
    lines.push(`本次遊玩時長：${formatDuration(elapsedMs)}`);
  }
  return lines.join("\n");
}

function buildBaseline(summary, nowIso) {
  return {
    initialized: true,
    playing: Boolean(summary.playing),
    gameId: summary.playing ? String(summary.gameId ?? "") : "",
    gameName: summary.playing ? String(summary.gameName ?? "") : "",
    startedAt: summary.playing ? nowIso : null,
    onlineState: String(summary.onlineState ?? ""),
    updatedAt: nowIso,
  };
}

export class SteamMonitor {
  constructor({
    config,
    clients,
    steamClient,
    defaultTargets = [],
    rootDir = process.cwd(),
    logger,
    statePath,
    nowFn = () => Date.now(),
  }) {
    this.config = config;
    this.clients = clients ?? {};
    this.steamClient = steamClient;
    this.defaultTargets = mergeTargets([], defaultTargets);
    this.rootDir = rootDir;
    this.logger = logger;
    this.statePath = statePath ?? path.resolve(rootDir, config.stateFile);
    this.nowFn = nowFn;
    this.accounts = [];
    this.timer = null;
    this.initialTimer = null;
    this.running = false;
    this.stopping = false;
    this.loaded = false;
  }

  nowIso() {
    return new Date(this.nowFn()).toISOString();
  }

  async init() {
    if (this.loaded) {
      return;
    }
    this.accounts = await this.loadState();
    this.loaded = true;
  }

  async mergeConfiguredAccounts() {
    const entries = Array.isArray(this.config.accounts) ? this.config.accounts : [];
    if (entries.length === 0) {
      return;
    }

    let changed = false;
    for (const rawEntry of entries) {
      const input =
        typeof rawEntry === "string"
          ? rawEntry.trim()
          : String(rawEntry?.steamId ?? rawEntry?.input ?? "").trim();
      if (!input) {
        continue;
      }
      const alias = typeof rawEntry === "object" ? String(rawEntry?.alias ?? "").trim() : "";
      const targets =
        typeof rawEntry === "object" && Array.isArray(rawEntry?.targets) && rawEntry.targets.length > 0
          ? mergeTargets([], rawEntry.targets)
          : this.defaultTargets;

      const existingById = this.accounts.find((account) => account.steamId === input);
      if (existingById) {
        const merged = mergeTargets(existingById.targets, targets);
        if (merged.length !== existingById.targets.length) {
          existingById.targets = merged;
          changed = true;
        }
        if (alias && !existingById.alias) {
          existingById.alias = alias;
          changed = true;
        }
        continue;
      }

      try {
        const summary = await this.steamClient.resolveAccount(input);
        const existing = this.accounts.find((account) => account.steamId === summary.steamId);
        if (existing) {
          const merged = mergeTargets(existing.targets, targets);
          if (merged.length !== existing.targets.length) {
            existing.targets = merged;
            changed = true;
          }
          if (alias && !existing.alias) {
            existing.alias = alias;
            changed = true;
          }
          if (summary.personaName && existing.personaName !== summary.personaName) {
            existing.personaName = summary.personaName;
            changed = true;
          }
        } else {
          const nowIso = this.nowIso();
          this.accounts.push({
            steamId: summary.steamId,
            personaName: summary.personaName,
            alias,
            targets: mergeTargets([], targets),
            addedAt: nowIso,
            lastKnown: buildBaseline(summary, nowIso),
          });
          changed = true;
        }
      } catch (error) {
        this.logger.warn("Failed to resolve configured Steam account", {
          input,
          message: error.message,
        });
      }
    }

    if (changed) {
      await this.saveState();
    }
  }

  async start() {
    if (!this.config.enabled) {
      this.logger.info("Steam monitor is disabled in config");
      return;
    }

    await this.init();
    await this.mergeConfiguredAccounts();

    this.stopping = false;
    const initialDelayMs = Math.min(Math.max(3000, this.config.intervalMs), 15000);
    // Do NOT call .unref(): keep the Node.js event loop alive even if manga notifications are disabled.
    this.initialTimer = setTimeout(() => void this.runOnce(), initialDelayMs);
    this.timer = setInterval(() => void this.runOnce(), this.config.intervalMs);
    this.logger.info("Steam monitor started", {
      intervalMs: this.config.intervalMs,
      accounts: this.accounts.length,
      mode: this.steamClient.hasApiKey ? "web-api" : "xml-fallback",
    });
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

  async addAccount(rawInput, { alias = "", target = null } = {}) {
    await this.init();
    const summary = await this.steamClient.resolveAccount(rawInput);
    const normalizedAlias = String(alias ?? "").trim();
    const normalizedTarget = normalizeTarget(target);
    const nowIso = this.nowIso();

    let account = this.accounts.find((item) => item.steamId === summary.steamId);
    const alreadyMonitored = Boolean(account);

    if (account) {
      account.personaName = summary.personaName;
      if (normalizedAlias) {
        account.alias = normalizedAlias;
      }
      if (normalizedTarget) {
        account.targets = mergeTargets(account.targets, [normalizedTarget]);
      }
      if (!account.lastKnown?.initialized) {
        account.lastKnown = buildBaseline(summary, nowIso);
      }
    } else {
      account = {
        steamId: summary.steamId,
        personaName: summary.personaName,
        alias: normalizedAlias,
        targets: normalizedTarget ? [normalizedTarget] : [...this.defaultTargets],
        addedAt: nowIso,
        lastKnown: buildBaseline(summary, nowIso),
      };
      this.accounts.push(account);
    }

    await this.saveState();
    return {
      account,
      summary,
      alreadyMonitored,
      isPublic: Boolean(summary.isPublic),
    };
  }

  async removeAccount(query, { target = null } = {}) {
    await this.init();
    const raw = String(query ?? "").trim();
    if (!raw) {
      return null;
    }

    const normalizedTarget = normalizeTarget(target);
    const scoped = this.listAccounts({ target: normalizedTarget });
    let matched = null;

    if (/^\d+$/.test(raw)) {
      const idx = Number(raw);
      if (idx >= 1 && idx <= scoped.length) {
        matched = scoped[idx - 1];
      }
    }
    if (!matched) {
      matched = scoped.find((account) => account.steamId === raw);
    }
    if (!matched) {
      const lower = raw.toLowerCase();
      matched = scoped.find(
        (account) =>
          String(account.alias ?? "").toLowerCase() === lower ||
          String(account.personaName ?? "").toLowerCase() === lower,
      );
    }
    if (!matched) {
      return null;
    }

    if (normalizedTarget) {
      const key = targetKey(normalizedTarget);
      matched.targets = (matched.targets ?? []).filter((item) => targetKey(item) !== key);
      if (matched.targets.length === 0) {
        this.accounts = this.accounts.filter((item) => item.steamId !== matched.steamId);
      }
    } else {
      this.accounts = this.accounts.filter((item) => item.steamId !== matched.steamId);
    }

    await this.saveState();
    return matched;
  }

  listAccounts({ target = null } = {}) {
    const normalizedTarget = normalizeTarget(target);
    return this.accounts.filter((account) => hasTarget(account, normalizedTarget));
  }

  async queryStatus({ target = null } = {}) {
    await this.init();
    const scoped = this.listAccounts({ target });
    if (scoped.length === 0) {
      return [];
    }

    const summaries = await this.steamClient.fetchPlayerSummaries(
      scoped.map((account) => account.steamId),
    );
    const nowIso = this.nowIso();
    let changed = false;

    const results = scoped.map((account) => {
      const summary = summaries.get(account.steamId) ?? null;
      if (summary) {
        if (summary.personaName && account.personaName !== summary.personaName) {
          account.personaName = summary.personaName;
          changed = true;
        }
        const prev = account.lastKnown;
        if (!prev?.initialized) {
          account.lastKnown = buildBaseline(summary, nowIso);
          changed = true;
        } else if (summary.playing && (!prev.playing || isDifferentGame(prev, summary))) {
          account.lastKnown = {
            initialized: true,
            playing: true,
            gameId: String(summary.gameId ?? ""),
            gameName: String(summary.gameName ?? ""),
            startedAt: prev.playing && !isDifferentGame(prev, summary) ? prev.startedAt : nowIso,
            onlineState: String(summary.onlineState ?? ""),
            updatedAt: nowIso,
          };
          changed = true;
        }
      }
      return { account, summary };
    });

    if (changed) {
      await this.saveState();
    }
    return results;
  }

  async runOnce() {
    if (this.running) {
      return { skipped: true, checked: 0, notifications: 0 };
    }
    this.running = true;
    try {
      await this.init();
      if (this.accounts.length === 0) {
        return { skipped: false, checked: 0, notifications: 0 };
      }

      const summaries = await this.steamClient.fetchPlayerSummaries(
        this.accounts.map((account) => account.steamId),
      );
      const nowMs = this.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      let changed = false;
      let notifications = 0;

      for (const account of this.accounts) {
        const summary = summaries.get(account.steamId);
        if (!summary) {
          // Lookup failed for this account; keep lastKnown intact to avoid false stop alerts.
          continue;
        }

        if (summary.personaName && account.personaName !== summary.personaName) {
          account.personaName = summary.personaName;
          changed = true;
        }

        const prev = account.lastKnown;
        if (!prev?.initialized) {
          account.lastKnown = buildBaseline(summary, nowIso);
          changed = true;
          continue;
        }

        const elapsedMs =
          prev.startedAt && Number.isFinite(Date.parse(prev.startedAt))
            ? Math.max(0, nowMs - Date.parse(prev.startedAt))
            : null;

        if (!prev.playing && summary.playing) {
          account.lastKnown = {
            initialized: true,
            playing: true,
            gameId: String(summary.gameId ?? ""),
            gameName: String(summary.gameName ?? ""),
            startedAt: nowIso,
            onlineState: String(summary.onlineState ?? ""),
            updatedAt: nowIso,
          };
          changed = true;
          if (this.config.notifyStart) {
            await this.broadcast(account, formatStartedMessage(account, summary));
            notifications += 1;
          }
        } else if (prev.playing && summary.playing && isDifferentGame(prev, summary)) {
          account.lastKnown = {
            initialized: true,
            playing: true,
            gameId: String(summary.gameId ?? ""),
            gameName: String(summary.gameName ?? ""),
            startedAt: nowIso,
            onlineState: String(summary.onlineState ?? ""),
            updatedAt: nowIso,
          };
          changed = true;
          if (this.config.notifySwitch) {
            await this.broadcast(account, formatSwitchedMessage(account, prev, summary, elapsedMs));
            notifications += 1;
          }
        } else if (prev.playing && !summary.playing) {
          account.lastKnown = {
            initialized: true,
            playing: false,
            gameId: "",
            gameName: "",
            startedAt: null,
            onlineState: String(summary.onlineState ?? ""),
            updatedAt: nowIso,
          };
          changed = true;
          if (this.config.notifyStop) {
            await this.broadcast(account, formatStoppedMessage(account, prev, elapsedMs));
            notifications += 1;
          }
        } else if (prev.onlineState !== String(summary.onlineState ?? "")) {
          account.lastKnown = {
            ...prev,
            onlineState: String(summary.onlineState ?? ""),
            updatedAt: nowIso,
          };
          changed = true;
        }
      }

      if (changed) {
        await this.saveState();
      }

      this.logger.info("Steam monitor check completed", {
        accounts: this.accounts.length,
        fetched: summaries.size,
        notifications,
      });

      return { skipped: false, checked: summaries.size, notifications };
    } catch (error) {
      this.logger.warn("Steam monitor check failed", {
        message: error.message,
      });
      return { skipped: false, checked: 0, notifications: 0, error };
    } finally {
      this.running = false;
    }
  }

  async broadcast(account, text) {
    const targets = Array.isArray(account.targets) ? account.targets : [];
    const message = textMessage(text);
    for (const target of targets) {
      const client = this.clients[target.channel];
      if (!client) {
        this.logger.warn("Skipping Steam notification for unavailable channel", {
          channel: target.channel,
          type: target.type,
        });
        continue;
      }
      try {
        if (target.type === "group") {
          await client.sendGroupMessage(target.id, message);
        } else if (target.type === "private") {
          await client.sendPrivateMessage(target.id, message);
        }
      } catch (error) {
        this.logger.warn("Failed to send Steam notification", {
          channel: target.channel,
          type: target.type,
          message: error.message,
        });
      }
    }
  }

  async loadState() {
    try {
      const raw = await fs.readFile(this.statePath, "utf8");
      const data = JSON.parse(raw.replace(/^\uFEFF/, ""));
      if (!data || !Array.isArray(data.accounts)) {
        return [];
      }
      return data.accounts
        .filter((item) => item && typeof item === "object" && item.steamId)
        .map((item) => ({
          steamId: String(item.steamId),
          personaName: String(item.personaName ?? item.steamId),
          alias: String(item.alias ?? ""),
          targets: mergeTargets([], item.targets),
          addedAt: String(item.addedAt ?? this.nowIso()),
          lastKnown:
            item.lastKnown && typeof item.lastKnown === "object"
              ? {
                  initialized: Boolean(item.lastKnown.initialized),
                  playing: Boolean(item.lastKnown.playing),
                  gameId: String(item.lastKnown.gameId ?? ""),
                  gameName: String(item.lastKnown.gameName ?? ""),
                  startedAt: item.lastKnown.startedAt ? String(item.lastKnown.startedAt) : null,
                  onlineState: String(item.lastKnown.onlineState ?? ""),
                  updatedAt: String(item.lastKnown.updatedAt ?? ""),
                }
              : { initialized: false, playing: false, gameId: "", gameName: "", startedAt: null, onlineState: "", updatedAt: "" },
        }));
    } catch (error) {
      if (error.code === "ENOENT") {
        return [];
      }
      this.logger.warn("Unable to read Steam monitor state; starting empty", {
        message: error.message,
      });
      return [];
    }
  }

  async saveState() {
    await fs.mkdir(path.dirname(this.statePath), { recursive: true });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    const payload = {
      version: 1,
      updatedAt: this.nowIso(),
      accounts: this.accounts,
    };
    await fs.writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    await fs.rename(temporary, this.statePath);
  }
}
