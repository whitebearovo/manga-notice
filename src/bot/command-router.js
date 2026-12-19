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

function getSenderNickname(event) {
  return String(event.sender?.card || event.sender?.nickname || event.sender_name || "").trim();
}

function formatSteamHelp(prefix) {
  return [
    "【Steam 監控指令】",
    `${prefix}steam — 查詢當前聊天已綁定帳號的遊玩狀態`,
    `${prefix}steam add <帳號/連結> [群暱稱] — 新增並綁定監控帳號`,
    `${prefix}steam name [序號/SteamID] <群暱稱> — 設定或更新顯示的群暱稱`,
    `${prefix}steam del [SteamID/備註/序號] — 移除監控帳號（省略參數則解綁自己）`,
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

function formatStatusText(items, target) {
  const lines = ["【Steam 即時遊玩狀態】"];
  items.forEach(({ account, summary }, index) => {
    const name = formatAccountDisplayName(account, target);
    if (!summary) {
      lines.push(`${index + 1}. ${name} — 查詢失敗`);
      return;
    }
    if (summary.playing) {
      let extra = "";
      if (account.lastKnown?.playing && account.lastKnown.startedAt) {
        const elapsed = Date.now() - Date.parse(account.lastKnown.startedAt);
        if (Number.isFinite(elapsed) && elapsed >= 0) {
          extra = `（已游玩 ${formatDuration(elapsed)}）`;
        }
      }
      lines.push(`${index + 1}. ${name} — 正在玩《${summary.gameName}》${extra}`);
      return;
    }
    const statusText = summary.isPublic
      ? summary.onlineState === "online"
        ? "在线"
        : "离线"
      : "资料未公开";
    lines.push(`${index + 1}. ${name} — ${statusText}`);
  });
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
    const userId = String(event.user_id ?? "").trim();
    let senderNickname = getSenderNickname(event);

    if (sub === "help" || sub === "帮助" || sub === "幫助") {
      await this.reply(event, formatSteamHelp(prefix));
      return;
    }

    if (sub === "add" || sub === "添加" || sub === "新增" || sub === "绑定" || sub === "綁定") {
      const rawInput = args[1];
      if (!rawInput) {
        await this.reply(event, `用法：${prefix}steam add <SteamID/好友代碼/自訂ID/連結> [群暱稱]`);
        return;
      }
      const alias = args.slice(2).join(" ").trim();
      if (!alias && !senderNickname && event.message_type === "group") {
        const client = this.clients[String(event.channel || "qqbot").toLowerCase()];
        if (typeof client?.getGroupMemberName === "function") {
          senderNickname = await client.getGroupMemberName(event.group_id, event.user_id);
        }
      }
      const { account, summary, alreadyMonitored, isPublic, hasNickname } =
        await this.steamMonitor.addAccount(rawInput, {
          alias,
          target,
          boundUser: { userId, nickname: senderNickname },
        });
      const lines = [
        alreadyMonitored ? "已更新 Steam 監控帳號：" : "已新增並綁定 Steam 監控帳號：",
        `顯示名稱：${formatAccountDisplayName(account, target)}`,
        `SteamID64：${account.steamId}`,
        summary.playing
          ? `目前狀態：正在玩《${summary.gameName}》`
          : `目前狀態：${summary.onlineState === "online" ? "在线（未在游戏中）" : "离线 / 未公开"}`,
      ];
      if (!hasNickname && event.channel === "qqbot") {
        lines.push(
          "",
          `提示：QQ 官方群介面無法自動讀取群暱稱，可發送 ${prefix}steam name 你的群暱稱 設定顯示名稱。`,
        );
      }
      if (!isPublic) {
        lines.push(
          "",
          "提示：此帳號目前並非公開狀態，請至 Steam 隱私設定將「個人檔案」與「遊戲詳細資訊」設為公開，才能偵測正在遊玩的遊戲。",
        );
      }
      await this.reply(event, lines.join("\n"));
      return;
    }

    if (
      sub === "name" ||
      sub === "nick" ||
      sub === "alias" ||
      sub === "昵称" ||
      sub === "暱稱" ||
      sub === "改名" ||
      sub === "备注" ||
      sub === "備註"
    ) {
      if (args.length < 2) {
        await this.reply(
          event,
          `用法：${prefix}steam name <群暱稱> 或 ${prefix}steam name <序號/SteamID> <群暱稱>`,
        );
        return;
      }
      let query = "";
      let nickname = args.slice(1).join(" ").trim();
      if (args.length >= 3 && /^(?:\d{1,3}|7656119\d{10})$/.test(args[1])) {
        query = args[1];
        nickname = args.slice(2).join(" ").trim();
      }
      const updated = await this.steamMonitor.setNickname(nickname, {
        target,
        userId,
        query,
      });
      if (!updated) {
        await this.reply(
          event,
          query
            ? `在當前聊天中找不到符合「${query}」的 Steam 監控帳號。`
            : `找不到你綁定的 Steam 帳號，請先使用 ${prefix}steam add <帳號> [群暱稱] 或指定序號。`,
        );
        return;
      }
      await this.reply(
        event,
        `已更新顯示名稱：${formatAccountDisplayName(updated, target)}（${updated.steamId}）`,
      );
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
      const removed = await this.steamMonitor.removeAccount(query, { target, userId });
      if (!removed) {
        await this.reply(
          event,
          query
            ? `在當前聊天中找不到符合「${query}」的 Steam 監控帳號。`
            : "找不到你綁定的 Steam 帳號，請指定 SteamID、備註或序號。",
        );
        return;
      }
      await this.reply(
        event,
        `已移除 Steam 監控帳號：${formatAccountDisplayName(removed, target)}（${removed.steamId}）`,
      );
      return;
    }

    if (sub === "list" || sub === "列表" || sub === "ls") {
      const accounts = this.steamMonitor.listAccounts({ target });
      if (accounts.length === 0) {
        await this.reply(
          event,
          `目前尚未綁定任何 Steam 監控帳號。\n使用 ${prefix}steam add <帳號/連結> [群暱稱] 新增。`,
        );
        return;
      }
      const lines = [`【已監控 Steam 帳號（共 ${accounts.length} 個）】`];
      accounts.forEach((account, index) => {
        lines.push(`${index + 1}. ${formatAccountDisplayName(account, target)}（${account.steamId}）`);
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
          `目前尚未綁定任何 Steam 監控帳號。\n使用 ${prefix}steam add <帳號/連結> [群暱稱] 新增。`,
        );
        return;
      }

      const fallbackText = formatStatusText(items, target);
      const useCards =
        this.config.steam.cardEnabled !== false &&
        typeof this.steamMonitor.renderStatusCard === "function";

      if (useCards) {
        try {
          const png = await this.steamMonitor.renderStatusCard(items, target);
          await this.replyMessage(event, [
            {
              type: "image",
              data: {
                file: `base64://${png.toString("base64")}`,
                name: "steam-status.png",
              },
            },
          ]);
          return;
        } catch (error) {
          this.logger.warn("Failed to send Steam status card; falling back to text", {
            channel: event.channel,
            message: error.message,
          });
        }
      }

      await this.reply(event, fallbackText);
      return;
    }

    await this.reply(event, `未知的 steam 子指令「${sub}」。\n\n${formatSteamHelp(prefix)}`);
  }

  async replyMessage(event, message) {
    const channel = String(event.channel || "qqbot").toLowerCase();
    const client = this.clients[channel];
    if (!client) {
      throw new Error(`找不到回覆渠道：${channel}`);
    }
    const options = event.message_id ? { replyTo: event.message_id } : {};
    if (event.message_type === "group") {
      await client.sendGroupMessage(event.group_id, message, options);
      return;
    }
    await client.sendPrivateMessage(event.user_id, message, options);
  }

  async reply(event, text) {
    await this.replyMessage(event, [{ type: "text", data: { text } }]);
  }
}
