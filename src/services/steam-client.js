const STEAM_ID64_BASE = 76561197960265728n;
const STEAM_ID64_PATTERN = /^7656119\d{10}$/;
const PROFILE_URL_PATTERN = /steamcommunity\.com\/profiles\/(\d+)/i;
const VANITY_URL_PATTERN = /steamcommunity\.com\/id\/([^/?#]+)/i;
const FRIEND_PREFIX_PATTERN = /^friend:(\d+)$/i;
const SHORT_NUMERIC_PATTERN = /^\d{1,10}$/;
const VANITY_ID_PATTERN = /^[a-zA-Z0-9_-]{2,64}$/;
const GAME_LINK_APP_ID_PATTERN = /\/app\/(\d+)/i;
const WEB_API_BATCH_SIZE = 100;
const XML_CONCURRENCY = 3;

export class SteamApiError extends Error {
  constructor(message, { status = 0, code = "", cause } = {}) {
    super(message, { cause });
    this.name = "SteamApiError";
    this.status = status;
    this.code = code;
  }
}

function decodeXmlEntities(value) {
  return String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, num) => String.fromCodePoint(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&amp;/g, "&");
}

function extractXmlTag(xml, tagName) {
  const pattern = new RegExp(`<${tagName}(?:\\s[^>]*)?>([\\s\\S]*?)</${tagName}>`, "i");
  const match = String(xml ?? "").match(pattern);
  if (!match) {
    return "";
  }
  const inner = match[1].trim();
  const cdata = inner.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdata) {
    return cdata[1].trim();
  }
  return decodeXmlEntities(inner).trim();
}

export function parseSteamInput(raw) {
  const input = String(raw ?? "").trim();
  if (!input) {
    throw new SteamApiError("Steam 帳號不能為空", { code: "invalid-input" });
  }

  if (STEAM_ID64_PATTERN.test(input)) {
    return { type: "steamId", value: input };
  }

  const profileMatch = input.match(PROFILE_URL_PATTERN);
  if (profileMatch && STEAM_ID64_PATTERN.test(profileMatch[1])) {
    return { type: "steamId", value: profileMatch[1] };
  }

  const vanityUrlMatch = input.match(VANITY_URL_PATTERN);
  if (vanityUrlMatch) {
    const vanity = decodeURIComponent(vanityUrlMatch[1]).trim();
    if (vanity) {
      return { type: "vanity", value: vanity };
    }
  }

  const friendPrefixMatch = input.match(FRIEND_PREFIX_PATTERN);
  if (friendPrefixMatch) {
    const digits = friendPrefixMatch[1];
    return {
      type: "friendCode",
      value: digits,
      steamId64: (STEAM_ID64_BASE + BigInt(digits)).toString(),
    };
  }

  if (SHORT_NUMERIC_PATTERN.test(input)) {
    return {
      type: "friendCode",
      value: input,
      steamId64: (STEAM_ID64_BASE + BigInt(input)).toString(),
    };
  }

  if (VANITY_ID_PATTERN.test(input)) {
    return { type: "vanity", value: input };
  }

  throw new SteamApiError(
    "無法識別 Steam 帳號格式，請輸入 SteamID64、好友代碼、自訂 ID 或個人主頁連結",
    { code: "invalid-input" },
  );
}

export function parseSteamXmlProfile(xml) {
  const text = String(xml ?? "");
  const error = extractXmlTag(text, "error");
  if (error) {
    throw new SteamApiError(`找不到 Steam 帳號：${error}`, { code: "not-found" });
  }

  const steamId = extractXmlTag(text, "steamID64");
  if (!steamId || !STEAM_ID64_PATTERN.test(steamId)) {
    throw new SteamApiError("Steam 公開頁面未包含有效的 steamID64", { code: "invalid-xml" });
  }

  const personaName = extractXmlTag(text, "steamID") || steamId;
  const onlineState = extractXmlTag(text, "onlineState").toLowerCase();
  const stateMessage = extractXmlTag(text, "stateMessage");
  const privacyState = extractXmlTag(text, "privacyState").toLowerCase();
  const customURL = extractXmlTag(text, "customURL");
  const avatarUrl =
    extractXmlTag(text, "avatarFull") ||
    extractXmlTag(text, "avatarMedium") ||
    extractXmlTag(text, "avatarIcon") ||
    "";

  const inGameBlock = extractXmlTag(text, "inGameInfo");
  let gameName = extractXmlTag(inGameBlock, "gameName");
  let gameId = extractXmlTag(inGameBlock, "gameID");
  const gameLink = extractXmlTag(inGameBlock, "gameLink");
  if (!gameId && gameLink) {
    const appMatch = gameLink.match(GAME_LINK_APP_ID_PATTERN);
    if (appMatch) {
      gameId = appMatch[1];
    }
  }
  if (!gameName && onlineState === "in-game" && stateMessage) {
    const cleaned = stateMessage.replace(/<[^>]+>/g, " ").replace(/^In-Game\s*/i, "").trim();
    gameName = cleaned;
  }

  const playing = Boolean(gameName) || onlineState === "in-game";
  const personaState =
    onlineState === "in-game" || onlineState === "online" ? 1 : 0;

  return {
    steamId,
    personaName,
    profileUrl: customURL
      ? `https://steamcommunity.com/id/${encodeURIComponent(customURL)}/`
      : `https://steamcommunity.com/profiles/${steamId}/`,
    onlineState: onlineState || "offline",
    personaState,
    privacyState: privacyState || "unknown",
    isPublic: privacyState === "public",
    avatarUrl,
    playing,
    gameId: playing ? String(gameId || "") : "",
    gameName: playing ? String(gameName || (gameId ? `AppID ${gameId}` : "未知遊戲")) : "",
  };
}

function normalizeWebApiPlayer(player) {
  const steamId = String(player?.steamid ?? "").trim();
  const gameId = player?.gameid ? String(player.gameid) : "";
  const gameName = player?.gameextrainfo ? String(player.gameextrainfo).trim() : "";
  const playing = Boolean(gameId || gameName);
  const personaState = Number(player?.personastate) || 0;
  const communityVisibilityState = Number(player?.communityvisibilitystate) || 0;
  const isPublic = communityVisibilityState === 3;

  return {
    steamId,
    personaName: String(player?.personaname ?? steamId).trim() || steamId,
    profileUrl: String(player?.profileurl ?? `https://steamcommunity.com/profiles/${steamId}/`),
    onlineState: playing ? "in-game" : personaState > 0 ? "online" : "offline",
    personaState,
    privacyState: isPublic ? "public" : "private",
    isPublic,
    avatarUrl: String(player?.avatarfull || player?.avatarmedium || player?.avatar || "").trim(),
    playing,
    gameId: playing ? gameId : "",
    gameName: playing ? gameName || `AppID ${gameId}` : "",
  };
}

export class SteamClient {
  constructor({ config, logger, fetchImpl = globalThis.fetch }) {
    this.config = config;
    this.logger = logger;
    this.fetchImpl = fetchImpl;
    this.gameNameCache = new Map();
  }

  get hasApiKey() {
    return Boolean(String(this.config.apiKey ?? "").trim());
  }

  async fetchJson(apiPath, params = {}) {
    const base = String(this.config.apiBaseUrl || "https://api.steampowered.com").replace(
      /\/+$/,
      "",
    );
    const url = new URL(`${base}${apiPath}`);
    url.searchParams.set("key", this.config.apiKey);
    for (const [k, v] of Object.entries(params)) {
      url.searchParams.set(k, String(v));
    }

    let response;
    try {
      response = await this.fetchImpl(url.toString(), {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      throw new SteamApiError(`Steam Web API 網路錯誤 (${apiPath})`, {
        code: "network-error",
        cause: error,
      });
    }

    if (!response.ok) {
      throw new SteamApiError(`Steam Web API HTTP ${response.status} (${apiPath})`, {
        status: response.status,
        code: "http-error",
      });
    }

    try {
      return await response.json();
    } catch (error) {
      throw new SteamApiError(`Steam Web API 回傳無效 JSON (${apiPath})`, {
        status: response.status,
        code: "invalid-json",
        cause: error,
      });
    }
  }

  async fetchXmlProfile(profilePath) {
    const base = String(this.config.communityBaseUrl || "https://steamcommunity.com").replace(
      /\/+$/,
      "",
    );
    const url = `${base}${profilePath}?xml=1`;
    let response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          Accept: "application/xml, text/xml, */*",
          "User-Agent": "manga-notice/1.0",
        },
        signal: AbortSignal.timeout(this.config.requestTimeoutMs),
      });
    } catch (error) {
      throw new SteamApiError("Steam 公開頁面網路錯誤", {
        code: "network-error",
        cause: error,
      });
    }

    if (!response.ok) {
      throw new SteamApiError(`Steam 公開頁面 HTTP ${response.status}`, {
        status: response.status,
        code: "http-error",
      });
    }

    const xml = await response.text();
    return parseSteamXmlProfile(xml);
  }

  async resolveVanityWithApi(vanity) {
    const data = await this.fetchJson("/ISteamUser/ResolveVanityURL/v0001/", {
      vanityurl: vanity,
    });
    const result = data?.response;
    if (Number(result?.success) !== 1 || !result?.steamid) {
      throw new SteamApiError(`找不到 Steam 自訂 ID：${vanity}`, { code: "not-found" });
    }
    return String(result.steamid);
  }

  async fetchSingleSummaryWithApi(steamId) {
    const map = await this.fetchPlayerSummariesWithApi([steamId]);
    const summary = map.get(String(steamId));
    if (!summary) {
      throw new SteamApiError(`找不到 Steam 帳號：${steamId}`, { code: "not-found" });
    }
    return summary;
  }

  async fetchPlayerSummariesWithApi(steamIds) {
    const result = new Map();
    for (let i = 0; i < steamIds.length; i += WEB_API_BATCH_SIZE) {
      const chunk = steamIds.slice(i, i + WEB_API_BATCH_SIZE);
      const data = await this.fetchJson("/ISteamUser/GetPlayerSummaries/v0002/", {
        steamids: chunk.join(","),
      });
      const players = Array.isArray(data?.response?.players) ? data.response.players : [];
      for (const player of players) {
        const normalized = normalizeWebApiPlayer(player);
        if (normalized.steamId) {
          result.set(normalized.steamId, normalized);
        }
      }
    }
    return result;
  }

  async fetchPlayerSummariesWithXml(steamIds) {
    const result = new Map();
    let cursor = 0;

    const worker = async () => {
      while (cursor < steamIds.length) {
        const index = cursor;
        cursor += 1;
        const steamId = steamIds[index];
        try {
          const summary = await this.fetchXmlProfile(`/profiles/${encodeURIComponent(steamId)}/`);
          result.set(summary.steamId, summary);
        } catch (error) {
          this.logger.warn("Steam XML profile lookup failed", {
            steamId,
            code: error instanceof SteamApiError ? error.code : undefined,
            message: error.message,
          });
        }
      }
    };

    const workers = [];
    const count = Math.min(XML_CONCURRENCY, steamIds.length);
    for (let i = 0; i < count; i += 1) {
      workers.push(worker());
    }
    await Promise.all(workers);
    return result;
  }

  async resolveAccount(rawInput) {
    const parsed = parseSteamInput(rawInput);

    if (this.hasApiKey) {
      if (parsed.type === "steamId") {
        return this.fetchSingleSummaryWithApi(parsed.value);
      }
      if (parsed.type === "friendCode") {
        try {
          return await this.fetchSingleSummaryWithApi(parsed.steamId64);
        } catch (error) {
          if (error instanceof SteamApiError && error.code === "not-found") {
            const steamId = await this.resolveVanityWithApi(parsed.value);
            return this.fetchSingleSummaryWithApi(steamId);
          }
          throw error;
        }
      }
      const steamId = await this.resolveVanityWithApi(parsed.value);
      return this.fetchSingleSummaryWithApi(steamId);
    }

    if (parsed.type === "steamId") {
      return this.fetchXmlProfile(`/profiles/${encodeURIComponent(parsed.value)}/`);
    }
    if (parsed.type === "friendCode") {
      try {
        return await this.fetchXmlProfile(`/profiles/${encodeURIComponent(parsed.steamId64)}/`);
      } catch (error) {
        if (error instanceof SteamApiError && error.code === "not-found") {
          return this.fetchXmlProfile(`/id/${encodeURIComponent(parsed.value)}/`);
        }
        throw error;
      }
    }
    return this.fetchXmlProfile(`/id/${encodeURIComponent(parsed.value)}/`);
  }

  async fetchPlayerSummaries(steamIds) {
    const unique = [...new Set(steamIds.map((id) => String(id ?? "").trim()).filter(Boolean))];
    if (unique.length === 0) {
      return new Map();
    }
    if (this.hasApiKey) {
      return this.fetchPlayerSummariesWithApi(unique);
    }
    return this.fetchPlayerSummariesWithXml(unique);
  }

  async fetchLocalizedGameName(gameId, fallbackName = "") {
    const appId = String(gameId ?? "").trim();
    const language = String(this.config.gameLanguage ?? "").trim();
    const fallback = String(fallbackName ?? "").trim();
    if (!appId || !/^\d+$/.test(appId) || !language) {
      return fallback;
    }

    const cacheKey = `${appId}:${language}`;
    if (this.gameNameCache.has(cacheKey)) {
      return this.gameNameCache.get(cacheKey);
    }

    const base = String(this.config.storeBaseUrl || "https://store.steampowered.com").replace(
      /\/+$/,
      "",
    );
    const url = `${base}/api/appdetails?appids=${encodeURIComponent(appId)}&l=${encodeURIComponent(language)}&filters=basic`;
    try {
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(Math.min(this.config.requestTimeoutMs || 15000, 5000)),
      });
      if (!response.ok) {
        return fallback;
      }
      const data = await response.json();
      const localized = String(data?.[appId]?.data?.name ?? "").trim();
      const resolved = data?.[appId]?.success && localized ? localized : fallback;
      if (resolved) {
        this.gameNameCache.set(cacheKey, resolved);
      }
      return resolved;
    } catch (error) {
      this.logger?.debug?.("Failed to fetch localized Steam game name", {
        appId,
        language,
        message: error.message,
      });
      return fallback;
    }
  }

  async fetchAvatarDataUri(avatarUrl) {
    const target = String(avatarUrl ?? "").trim();
    if (!target || !/^https?:\/\//i.test(target)) {
      return null;
    }
    try {
      const response = await this.fetchImpl(target, {
        method: "GET",
        signal: AbortSignal.timeout(Math.min(this.config.requestTimeoutMs || 15000, 6000)),
      });
      if (!response.ok) {
        return null;
      }
      const rawType = String(response.headers?.get?.("content-type") ?? "").toLowerCase();
      let mime = "image/jpeg";
      if (rawType.includes("png")) {
        mime = "image/png";
      } else if (rawType.includes("webp")) {
        mime = "image/webp";
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) {
        return null;
      }
      return `data:${mime};base64,${buffer.toString("base64")}`;
    } catch (error) {
      this.logger?.debug?.("Failed to fetch Steam avatar", { message: error.message });
      return null;
    }
  }
}
