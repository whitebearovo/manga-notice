import fs from "node:fs/promises";
import path from "node:path";
import { renderSteamEventCard, renderSteamStatusCard } from "./steam-card.js";

function textMessage(text) {
  return [{ type: "text", data: { text } }];
}

function imageMessage(pngBuffer, name = "steam-card.png") {
  return [
    {
      type: "image",
      data: {
        file: `base64://${pngBuffer.toString("base64")}`,
        name,
      },
    },
  ];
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

function normalizeBindings(raw) {
  const result = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return result;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (!value || typeof value !== "object") {
      continue;
    }
    const userId = String(value.userId ?? "").trim();
    const nickname = String(value.nickname ?? "").trim();
    if (userId || nickname) {
      result[key] = { userId, nickname };
    }
  }
  return result;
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
    return `${hours} 小时 ${minutes} 分钟`;
  }
  if (minutes > 0) {
    return `${minutes} 分钟`;
  }
  return `${seconds} 秒`;
}

export function getDisplayParts(account, target = null) {
  const normalizedTarget = normalizeTarget(target);
  const binding = normalizedTarget ? account?.bindings?.[targetKey(normalizedTarget)] : null;
  const label = String(binding?.nickname || account?.alias || "").trim();
  const steamName = String(account?.personaName || "").trim();
  if (label && steamName && label !== steamName) {
    return { primary: label, secondary: steamName };
  }
  return {
    primary: label || steamName || String(account?.steamId ?? "未知账号"),
    secondary: "",
  };
}

export function formatAccountDisplayName(account, target = null) {
  const { primary, secondary } = getDisplayParts(account, target);
  return secondary ? `${primary}（${secondary}）` : primary;
}

function formatStartedMessage(account, summary, target = null) {
  return [
    "【Steam 游玩提醒】",
    `${formatAccountDisplayName(account, target)} 正在玩：${summary.gameName}`,
  ].join("\n");
}

function formatSwitchedMessage(account, previous, summary, elapsedMs, target = null) {
  const lines = [
    "【Steam 游戏切换】",
    `${formatAccountDisplayName(account, target)} 切换游戏：${previous.gameName} → ${summary.gameName}`,
  ];
  if (elapsedMs !== null) {
    lines.push(`上一款游玩 ${formatDuration(elapsedMs)}`);
  }
  return lines.join("\n");
}

function formatStoppedMessage(account, previous, summary, elapsedMs, target = null) {
  const statusLabel = summary?.onlineState === "offline" ? "离线" : "在线";
  const lines = [
    "【Steam 游玩结束】",
    `${formatAccountDisplayName(account, target)} 已退出 · ${statusLabel}`,
    previous.gameName,
  ];
  if (elapsedMs !== null) {
    lines.push(`本次游玩 ${formatDuration(elapsedMs)}`);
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

function buildEventCardPayload(account, eventInfo, target, avatarDataUri) {
  const { primary, secondary } = getDisplayParts(account, target);
  const { kind, summary, previous, elapsedMs } = eventInfo;

  if (kind === "started") {
    return {
      primaryName: primary,
      secondaryName: secondary,
      statusPrefix: "",
      statusHighlight: "正在玩",
      accentTone: "ingame",
      gameName: summary.gameName,
      detailText: "",
      avatarDataUri,
    };
  }

  if (kind === "switched") {
    return {
      primaryName: primary,
      secondaryName: secondary,
      statusPrefix: `已退出 ${previous.gameName}`,
      statusHighlight: "正在玩",
      accentTone: "ingame",
      gameName: summary.gameName,
      detailText: elapsedMs !== null ? `上一款游玩 ${formatDuration(elapsedMs)}` : "",
      avatarDataUri,
    };
  }

  const isOnline = summary?.onlineState !== "offline";
  return {
    primaryName: primary,
    secondaryName: secondary,
    statusPrefix: "已退出",
    statusHighlight: isOnline ? "在线" : "离线",
    accentTone: isOnline ? "online" : "offline",
    gameName: previous.gameName,
    detailText: elapsedMs !== null ? `本次游玩 ${formatDuration(elapsedMs)}` : "",
    avatarDataUri,
  };
}

function buildStatusCardPayload(account, summary, target, avatarDataUri, nowMs) {
  const { primary, secondary } = getDisplayParts(account, target);
  if (!summary) {
    return {
      primaryName: primary,
      secondaryName: secondary,
      statusPrefix: "",
      statusHighlight: "查询失败",
      accentTone: "offline",
      gameName: "",
      detailText: "",
      avatarDataUri,
    };
  }
  if (summary.playing) {
    let detailText = "";
    if (account.lastKnown?.playing && account.lastKnown.startedAt) {
      const elapsed = nowMs - Date.parse(account.lastKnown.startedAt);
      if (Number.isFinite(elapsed) && elapsed >= 0) {
        detailText = `已游玩 ${formatDuration(elapsed)}`;
      }
    }
    return {
      primaryName: primary,
      secondaryName: secondary,
      statusPrefix: "",
      statusHighlight: "正在玩",
      accentTone: "ingame",
      gameName: summary.gameName,
      detailText,
      avatarDataUri,
    };
  }
  if (!summary.isPublic) {
    return {
      primaryName: primary,
      secondaryName: secondary,
      statusPrefix: "",
      statusHighlight: "资料未公开",
      accentTone: "offline",
      gameName: "",
      detailText: "请将 Steam 游戏详细信息设为公开",
      avatarDataUri,
    };
  }
  const isOnline = summary.onlineState === "online";
  return {
    primaryName: primary,
    secondaryName: secondary,
    statusPrefix: "",
    statusHighlight: isOnline ? "在线" : "离线",
    accentTone: isOnline ? "online" : "offline",
    gameName: "",
    detailText: "",
    avatarDataUri,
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
    renderCardImpl = renderSteamEventCard,
    renderStatusCardImpl = renderSteamStatusCard,
  }) {
    this.config = config;
    this.clients = clients ?? {};
    this.steamClient = steamClient;
    this.defaultTargets = mergeTargets([], defaultTargets);
    this.rootDir = rootDir;
    this.logger = logger;
    this.statePath = statePath ?? path.resolve(rootDir, config.stateFile);
    this.nowFn = nowFn;
    this.renderCardImpl = renderCardImpl;
    this.renderStatusCardImpl = renderStatusCardImpl;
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

  async localizeSummary(summary) {
    if (!summary || !summary.playing || !summary.gameId) {
      return summary;
    }
    if (typeof this.steamClient?.fetchLocalizedGameName !== "function") {
      return summary;
    }
    const localized = await this.steamClient.fetchLocalizedGameName(
      summary.gameId,
      summary.gameName,
    );
    if (localized && localized !== summary.gameName) {
      return { ...summary, gameName: localized };
    }
    return summary;
  }

  async fetchAvatarSafe(avatarUrl) {
    if (!avatarUrl || typeof this.steamClient?.fetchAvatarDataUri !== "function") {
      return null;
    }
    try {
      return await this.steamClient.fetchAvatarDataUri(avatarUrl);
    } catch {
      return null;
    }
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
        const rawSummary = await this.steamClient.resolveAccount(input);
        const summary = await this.localizeSummary(rawSummary);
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
          if (summary.avatarUrl && existing.avatarUrl !== summary.avatarUrl) {
            existing.avatarUrl = summary.avatarUrl;
            changed = true;
          }
        } else {
          const nowIso = this.nowIso();
          this.accounts.push({
            steamId: summary.steamId,
            personaName: summary.personaName,
            alias,
            avatarUrl: String(summary.avatarUrl ?? ""),
            bindings: {},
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
      cardEnabled: this.config.cardEnabled !== false,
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

  async addAccount(rawInput, { alias = "", target = null, boundUser = null } = {}) {
    await this.init();
    const rawSummary = await this.steamClient.resolveAccount(rawInput);
    const summary = await this.localizeSummary(rawSummary);
    const normalizedAlias = String(alias ?? "").trim();
    const normalizedTarget = normalizeTarget(target);
    const boundUserId = String(boundUser?.userId ?? "").trim();
    const boundNickname = String(boundUser?.nickname ?? "").trim();
    const nowIso = this.nowIso();

    let account = this.accounts.find((item) => item.steamId === summary.steamId);
    const alreadyMonitored = Boolean(account);

    if (account) {
      account.personaName = summary.personaName;
      if (summary.avatarUrl) {
        account.avatarUrl = summary.avatarUrl;
      }
      if (!account.bindings || typeof account.bindings !== "object") {
        account.bindings = {};
      }
      if (normalizedAlias) {
        account.alias = normalizedAlias;
      }
      if (normalizedTarget) {
        account.targets = mergeTargets(account.targets, [normalizedTarget]);
        const key = targetKey(normalizedTarget);
        const existingBinding = account.bindings[key];
        const nextNickname = normalizedAlias || boundNickname || existingBinding?.nickname || "";
        const nextUserId = boundUserId || existingBinding?.userId || "";
        if (nextUserId || nextNickname) {
          account.bindings[key] = { userId: nextUserId, nickname: nextNickname };
        }
      }
      if (!account.lastKnown?.initialized) {
        account.lastKnown = buildBaseline(summary, nowIso);
      }
    } else {
      const bindings = {};
      if (normalizedTarget) {
        const key = targetKey(normalizedTarget);
        const nickname = normalizedAlias || boundNickname;
        if (boundUserId || nickname) {
          bindings[key] = { userId: boundUserId, nickname };
        }
      }
      account = {
        steamId: summary.steamId,
        personaName: summary.personaName,
        alias: normalizedAlias,
        avatarUrl: String(summary.avatarUrl ?? ""),
        bindings,
        targets: normalizedTarget ? [normalizedTarget] : [...this.defaultTargets],
        addedAt: nowIso,
        lastKnown: buildBaseline(summary, nowIso),
      };
      this.accounts.push(account);
    }

    await this.saveState();
    const currentBinding = normalizedTarget ? account.bindings?.[targetKey(normalizedTarget)] : null;
    return {
      account,
      summary,
      alreadyMonitored,
      isPublic: Boolean(summary.isPublic),
      hasNickname: Boolean(currentBinding?.nickname || account.alias),
    };
  }

  matchAccountInScope(scoped, query, { target = null, userId = "" } = {}) {
    const raw = String(query ?? "").trim();
    const normalizedTarget = normalizeTarget(target);
    const key = normalizedTarget ? targetKey(normalizedTarget) : "";

    if (!raw) {
      if (!userId || !key) {
        return null;
      }
      return (
        scoped.find((account) => account.bindings?.[key]?.userId === userId) ??
        (scoped.length === 1 && !scoped[0].bindings?.[key]?.userId ? scoped[0] : null)
      );
    }

    if (/^\d+$/.test(raw)) {
      const idx = Number(raw);
      if (idx >= 1 && idx <= scoped.length) {
        return scoped[idx - 1];
      }
    }
    const byId = scoped.find((account) => account.steamId === raw);
    if (byId) {
      return byId;
    }
    const lower = raw.toLowerCase();
    return (
      scoped.find((account) => {
        const bindingNick = key ? String(account.bindings?.[key]?.nickname ?? "") : "";
        return (
          bindingNick.toLowerCase() === lower ||
          String(account.alias ?? "").toLowerCase() === lower ||
          String(account.personaName ?? "").toLowerCase() === lower
        );
      }) ?? null
    );
  }

  async setNickname(nickname, { target = null, userId = "", query = "" } = {}) {
    await this.init();
    const trimmed = String(nickname ?? "").trim();
    if (!trimmed) {
      return null;
    }
    const normalizedTarget = normalizeTarget(target);
    const scoped = this.listAccounts({ target: normalizedTarget });
    const matched = this.matchAccountInScope(scoped, query, {
      target: normalizedTarget,
      userId: String(userId ?? "").trim(),
    });
    if (!matched) {
      return null;
    }

    if (!matched.bindings || typeof matched.bindings !== "object") {
      matched.bindings = {};
    }
    if (normalizedTarget) {
      const key = targetKey(normalizedTarget);
      const existing = matched.bindings[key];
      matched.bindings[key] = {
        userId: existing?.userId || String(userId ?? "").trim(),
        nickname: trimmed,
      };
    } else {
      matched.alias = trimmed;
    }
    await this.saveState();
    return matched;
  }

  async removeAccount(query, { target = null, userId = "" } = {}) {
    await this.init();
    const normalizedTarget = normalizeTarget(target);
    const scoped = this.listAccounts({ target: normalizedTarget });
    const matched = this.matchAccountInScope(scoped, query, {
      target: normalizedTarget,
      userId: String(userId ?? "").trim(),
    });
    if (!matched) {
      return null;
    }

    if (normalizedTarget) {
      const key = targetKey(normalizedTarget);
      matched.targets = (matched.targets ?? []).filter((item) => targetKey(item) !== key);
      if (matched.bindings && key in matched.bindings) {
        delete matched.bindings[key];
      }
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

    const results = [];
    for (const account of scoped) {
      const rawSummary = summaries.get(account.steamId) ?? null;
      const summary = rawSummary ? await this.localizeSummary(rawSummary) : null;
      if (summary) {
        if (summary.personaName && account.personaName !== summary.personaName) {
          account.personaName = summary.personaName;
          changed = true;
        }
        if (summary.avatarUrl && account.avatarUrl !== summary.avatarUrl) {
          account.avatarUrl = summary.avatarUrl;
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
      results.push({ account, summary });
    }

    if (changed) {
      await this.saveState();
    }
    return results;
  }

  async renderStatusCard(items, target = null) {
    const nowMs = this.nowFn();
    const cardItems = await Promise.all(
      items.map(async ({ account, summary }) => {
        const avatarDataUri = await this.fetchAvatarSafe(summary?.avatarUrl || account.avatarUrl);
        return buildStatusCardPayload(account, summary, target, avatarDataUri, nowMs);
      }),
    );
    return this.renderStatusCardImpl(cardItems);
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
        const rawSummary = summaries.get(account.steamId);
        if (!rawSummary) {
          // Lookup failed for this account; keep lastKnown intact to avoid false stop alerts.
          continue;
        }
        const summary = await this.localizeSummary(rawSummary);

        if (summary.personaName && account.personaName !== summary.personaName) {
          account.personaName = summary.personaName;
          changed = true;
        }
        if (summary.avatarUrl && account.avatarUrl !== summary.avatarUrl) {
          account.avatarUrl = summary.avatarUrl;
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
            await this.broadcastEvent(account, {
              kind: "started",
              summary,
              previous: prev,
              elapsedMs: null,
            });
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
            await this.broadcastEvent(account, {
              kind: "switched",
              summary,
              previous: prev,
              elapsedMs,
            });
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
            await this.broadcastEvent(account, {
              kind: "stopped",
              summary,
              previous: prev,
              elapsedMs,
            });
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

  formatFallbackText(account, eventInfo, target) {
    if (eventInfo.kind === "started") {
      return formatStartedMessage(account, eventInfo.summary, target);
    }
    if (eventInfo.kind === "switched") {
      return formatSwitchedMessage(
        account,
        eventInfo.previous,
        eventInfo.summary,
        eventInfo.elapsedMs,
        target,
      );
    }
    return formatStoppedMessage(
      account,
      eventInfo.previous,
      eventInfo.summary,
      eventInfo.elapsedMs,
      target,
    );
  }

  async sendToTarget(client, target, message) {
    if (target.type === "group") {
      await client.sendGroupMessage(target.id, message);
    } else if (target.type === "private") {
      await client.sendPrivateMessage(target.id, message);
    }
  }

  async broadcastEvent(account, eventInfo) {
    const targets = Array.isArray(account.targets) ? account.targets : [];
    const useCards = this.config.cardEnabled !== false;
    const avatarDataUri = useCards
      ? await this.fetchAvatarSafe(eventInfo.summary?.avatarUrl || account.avatarUrl)
      : null;

    for (const target of targets) {
      const client = this.clients[target.channel];
      if (!client) {
        this.logger.warn("Skipping Steam notification for unavailable channel", {
          channel: target.channel,
          type: target.type,
        });
        continue;
      }

      const fallbackText = this.formatFallbackText(account, eventInfo, target);
      let delivered = false;

      if (useCards) {
        try {
          const payload = buildEventCardPayload(account, eventInfo, target, avatarDataUri);
          const png = await this.renderCardImpl(payload);
          await this.sendToTarget(client, target, imageMessage(png, "steam-card.png"));
          delivered = true;
        } catch (error) {
          this.logger.warn("Failed to send Steam image card; falling back to text", {
            channel: target.channel,
            type: target.type,
            message: error.message,
          });
        }
      }

      if (!delivered) {
        try {
          await this.sendToTarget(client, target, textMessage(fallbackText));
        } catch (error) {
          this.logger.warn("Failed to send Steam notification", {
            channel: target.channel,
            type: target.type,
            message: error.message,
          });
        }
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
          avatarUrl: String(item.avatarUrl ?? ""),
          bindings: normalizeBindings(item.bindings),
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
              : {
                  initialized: false,
                  playing: false,
                  gameId: "",
                  gameName: "",
                  startedAt: null,
                  onlineState: "",
                  updatedAt: "",
                },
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
