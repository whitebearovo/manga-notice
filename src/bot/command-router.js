import { formatAccountDisplayName, formatDuration } from "../services/steam-monitor.js";

function extractMessageText(message) {
  if (typeof message === "string") {
    return message;
  }
  if (Array.isArray(message)) {
    return message
      .filter((segment) => segment && segment.type === "text")
      .map((segment) => String(segment.data?.text ?? ""))
      .join("");
  }
  if (message && typeof message === "object" && message.type === "text") {
    return String(message.data?.text ?? "");
  }
  return "";
}

function hasMention(message, selfId) {
  if (!selfId || !Array.isArray(message)) {
    return false;
  }
  return message.some(
    (segment) => segment?.type === "at" && String(segment.data?.qq) === String(selfId),
  );
}

function eventTarget(event) {
  const channel = String(event.channel || "qqbot").toLowerCase();
  if (event.message_type === "group") {
    return {
      channel,
      type: "group",
      id: String(event.group_id ?? ""),
    };
  }
  return {
    channel,
    type: "private",
    id: String(event.user_id ?? ""),
  };
}

function formatSteamHelp(prefix) {
  return [
    "【Steam 監控指令】",
    `${prefix}steam — 查詢當前聊天已綁定帳號的遊玩狀態`,
    `${prefix}steam add <帳號/連結> [備註] — 新增監控帳號`,
    `${prefix}steam del <SteamID/備註/序號> — 移除監控帳號`,
    `${prefix}steam list — 查看已監控的帳號清單`,
    `${prefix}steam check — 立即執行一次 Steam 狀態檢查`,
    `${prefix}steam help — 顯示本說明`,
    "",
    "支援格式：SteamID64（17位）、好友代碼、自訂 ID 或個人主頁連結",
  ].join("\n");
}

function formatGeneralHelp(prefix, steamEnabled) {
  const lines = [
    "【可用指令】",
    `${prefix}ping — 檢查機器人連線狀態`,
    `${prefix}help — 顯示指令說明`,
  ];
  if (steamEnabled) {
    lines.push("", formatSteamHelp(prefix));
  }
  return lines.join("\n");
}

export class CommandRouter {
  constructor({ config, clients, steamMonitor, logger }) {
    this.config = config;
    this.clients = clients ?? {};
    this.steamMonitor = steamMonitor;
    this.logger = logger;
    this.lastCommandAt = new Map();
  }

  async handleEvent(event) {
    if (!event || event.post_type !== "message") {
      return;
    }
    if (event.self_id && String(event.user_id) === String(event.self_id)) {
      return;
    }

    const commandConfig = this.config.commands;
    if (!commandConfig?.enabled) {
      return;
    }

    if (event.message_type === "private" && !commandConfig.allowPrivate) {
      return;
    }
    if (event.message_type === "group" && !commandConfig.allowGroup) {
      return;
    }
    if (
      event.message_type === "group" &&
      commandConfig.requireMentionInGroup &&
      !hasMention(event.message, event.self_id)
    ) {
      return;
    }

    const text = extractMessageText(event.message).trim();
    const prefix = String(commandConfig.prefix || "/");
    if (!text.startsWith(prefix)) {
      return;
    }

    const body = text.slice(prefix.length).trim();
    if (!body) {
      return;
    }

    const parts = body.split(/\s+/);
    const rootCommand = parts[0].toLowerCase();

    const supported = new Set(["ping", "help", "帮助", "幫助", "steam"]);
    if (!supported.has(rootCommand)) {
      return;
    }

    const cooldownKey = `${event.channel ?? "qqbot"}:${event.user_id}:${rootCommand}`;
    const now = Date.now();
    const previous = this.lastCommandAt.get(cooldownKey) ?? 0;
    if (now - previous < (commandConfig.cooldownMs ?? 0)) {
      return;
    }
    this.lastCommandAt.set(cooldownKey, now);

    try {
      await this.execute(rootCommand, parts.slice(1), event, prefix);
    } catch (error) {
      this.logger.warn("Command execution failed", {
        command: rootCommand,
        channel: event.channel,
        message: error.message,
      });
      try {
        await this.reply(event, `操作失敗：${error.message}`);
      } catch (sendError) {
        this.logger.warn("Failed to send command error reply", {
          message: sendError.message,
        });
      }
    }
  }

  async execute(rootCommand, args, event, prefix) {
    if (rootCommand === "ping") {
      await this.reply(event, "pong");
      return;
    }

    if (rootCommand === "help" || rootCommand === "帮助" || rootCommand === "幫助") {
      await this.reply(event, formatGeneralHelp(prefix, Boolean(this.config.steam?.enabled)));
      return;
    }

    if (rootCommand === "steam") {
      if (!this.config.steam?.enabled || !this.steamMonitor) {
        await this.reply(event, "Steam 監控功能尚未啟用。");
        return;
      }
      await this.executeSteam(args, event, prefix);
    }
  }

  async executeSteam(args, event, prefix) {
    const sub = String(args[0] ?? "status").toLowerCase();
    const target = eventTarget(event);

    if (sub === "help" || sub === "帮助" || sub === "幫助") {
      await this.reply(event, formatSteamHelp(prefix));
      return;
    }

    if (sub === "add" || sub === "添加" || sub === "新增" || sub === "绑定" || sub === "綁定") {
      const rawInput = args[1];
      if (!rawInput) {
        await this.reply(event, `用法：${prefix}steam add <SteamID/好友代碼/自訂ID/連結> [備註]`);
        return;
      }
      const alias = args.slice(2).join(" ").trim();
      const { account, summary, alreadyMonitored, isPublic } = await this.steamMonitor.addAccount(
        rawInput,
        { alias, target },
      );
      const lines = [
        alreadyMonitored ? "已更新 Steam 監控帳號：" : "已新增 Steam 監控帳號：",
        `帳號：${formatAccountDisplayName(account)}`,
        `SteamID64：${account.steamId}`,
        summary.playing
          ? `目前狀態：正在遊玩《${summary.gameName}》`
          : `目前狀態：${summary.onlineState === "online" ? "線上（未在遊戲中）" : "離線 / 未公開"}`,
      ];
      if (!isPublic) {
        lines.push("", "提示：此帳號目前並非公開狀態，請至 Steam 隱私設定將「個人檔案」與「遊戲詳細資訊」設為公開，才能偵測正在遊玩的遊戲。");
      }
      await this.reply(event, lines.join("\n"));
      return;
    }

    if (
      sub === "del" ||
      sub === "remove" ||
      sub === "rm" ||
      sub === "删除" ||
      sub === "刪除" ||
      sub === "解绑" ||
      sub === "解綁"
    ) {
      const query = args.slice(1).join(" ").trim();
      if (!query) {
        await this.reply(event, `用法：${prefix}steam del <SteamID/備註/序號>`);
        return;
      }
      const removed = await this.steamMonitor.removeAccount(query, { target });
      if (!removed) {
        await this.reply(event, `在當前聊天中找不到符合「${query}」的 Steam 監控帳號。`);
        return;
      }
      await this.reply(
        event,
        `已移除 Steam 監控帳號：${formatAccountDisplayName(removed)}（${removed.steamId}）`,
      );
      return;
    }

    if (sub === "list" || sub === "列表" || sub === "ls") {
      const accounts = this.steamMonitor.listAccounts({ target });
      if (accounts.length === 0) {
        await this.reply(
          event,
          `目前尚未綁定任何 Steam 監控帳號。\n使用 ${prefix}steam add <帳號/連結> [備註] 新增。`,
        );
        return;
      }
      const lines = [`【已監控 Steam 帳號（共 ${accounts.length} 個）】`];
      accounts.forEach((account, index) => {
        lines.push(`${index + 1}. ${formatAccountDisplayName(account)}（${account.steamId}）`);
      });
      await this.reply(event, lines.join("\n"));
      return;
    }

    if (sub === "check" || sub === "刷新" || sub === "检查" || sub === "檢查") {
      const result = await this.steamMonitor.runOnce();
      if (result.skipped) {
        await this.reply(event, "目前已有 Steam 檢查正在執行，請稍候再試。");
        return;
      }
      if (result.error) {
        await this.reply(event, `Steam 檢查失敗：${result.error.message}`);
        return;
      }
      await this.reply(
        event,
        `已完成 Steam 檢查：查詢 ${result.checked} 個帳號，發送 ${result.notifications} 則狀態通知。`,
      );
      return;
    }

    if (sub === "status" || sub === "状态" || sub === "狀態") {
      const items = await this.steamMonitor.queryStatus({ target });
      if (items.length === 0) {
        await this.reply(
          event,
          `目前尚未綁定任何 Steam 監控帳號。\n使用 ${prefix}steam add <帳號/連結> [備註] 新增。`,
        );
        return;
      }
      const lines = ["【Steam 即時遊玩狀態】"];
      items.forEach(({ account, summary }, index) => {
        const name = formatAccountDisplayName(account);
        if (!summary) {
          lines.push(`${index + 1}. ${name} — 查詢失敗`);
          return;
        }
        if (summary.playing) {
          let extra = "";
          if (account.lastKnown?.playing && account.lastKnown.startedAt) {
            const elapsed = Date.now() - Date.parse(account.lastKnown.startedAt);
            if (Number.isFinite(elapsed) && elapsed >= 0) {
              extra = `（已遊玩 ${formatDuration(elapsed)}）`;
            }
          }
          lines.push(`${index + 1}. ${name} — 正在遊玩《${summary.gameName}》${extra}`);
          return;
        }
        const statusText = summary.isPublic
          ? summary.onlineState === "online"
            ? "線上"
            : "離線"
          : "資料未公開";
        lines.push(`${index + 1}. ${name} — ${statusText}`);
      });
      await this.reply(event, lines.join("\n"));
      return;
    }

    await this.reply(event, `未知的 steam 子指令「${sub}」。\n\n${formatSteamHelp(prefix)}`);
  }

  async reply(event, text) {
    const channel = String(event.channel || "qqbot").toLowerCase();
    const client = this.clients[channel];
    if (!client) {
      throw new Error(`找不到回覆渠道：${channel}`);
    }
    const message = [{ type: "text", data: { text } }];
    const options = event.message_id ? { replyTo: event.message_id } : {};
    if (event.message_type === "group") {
      await client.sendGroupMessage(event.group_id, message, options);
      return;
    }
    await client.sendPrivateMessage(event.user_id, message, options);
  }
}
