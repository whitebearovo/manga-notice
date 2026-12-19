# 漫画更新提醒 Bot（Manga Notice）

从 `shijian-bot` 独立分离出来的漫画更新提醒机器人。定时向夜頁漫畫站 Pull 更新并推送到 QQ 群，全部发送成功后再执行 ACK。

程序同时提供两套完全对等的实现：

- **Windows 桌面版 EXE**：`dist\MangaNotice.exe`（零外部运行依赖，自带 Material You 中文控制台与「立即检查」按钮）
- **Node.js 服务版**：适合后台常驻或搭配计划任务使用 `--once` 单次检查（要求 Node.js 20 或以上）

## 架构特性

- **QQ 官方渠道自动切换模式**：仅启用漫画提醒時預設為純 HTTP API（不佔用 Gateway WebSocket）；啟用 Steam 監控與聊天指令時會自動連線 QQ 官方 Gateway WebSocket 接收指令（亦可透過 `qqbot.gatewayEnabled` 手動開關）。
- **Steam 遊戲狀態監控**：支援 SteamID64、好友代碼、自訂 ID 或個人主頁連結，提供 QQ 指令新增/刪除/查詢，狀態變化（開始遊玩、切換遊戲、結束遊玩並附遊玩時長）自動播報。支援 Steam Web API Key 批次查詢，未填寫 Key 時自動降級使用 Steam 公開頁面（`?xml=1`）。
- **可选 OneBot v11 渠道**：當 `manga.channel` 设为 `"onebot"`、`onebot.enabled` 為 `true` 或 `steam.targets` 包含 `"onebot"` 時啟動 OneBot WebSocket 服务（默认端口 `3002`，避免与 `shijian-bot` 的 `3001` 冲突）。
- **断点续传与防重发**：收到新章节后先持久化到 `stateFile`（`sending` → `pending-ack`），全部分段发送成功后再调用 ACK；发送失败不 ACK，ACK 失败只重试 ACK，不会重复发送消息。

## 快速开始

### 方式一：直接运行桌面版 EXE

1. 双击运行 `dist\MangaNotice.exe`（首次运行若缺少配置会自动生成 `dist\config.json`）。
2. 点击界面上的 **「打开配置」**，填入以下必要字段并保存：
   - `manga.apiToken`：夜頁漫畫站的 `UPDATE_API_TOKEN`
   - `manga.targetId`：QQ 官方群的 `group_openid`（OneBot 渠道则填普通 QQ 群号）
   - `qqbot.appId` 与 `qqbot.clientSecret`：QQ 开放平台 Bot 凭证
3. 回到窗口点击 **「启动服务」**（启动时会自动重新读取 `config.json`），也可随时点击 **「立即检查」** 手动触发一次 Pull。

### 方式二：运行 Node.js 版本

```powershell
npm install
npm run init
# 编辑 config.json 后启动：
npm start
```

单次检查模式（适合配合 Windows 计划任务或 cron）：

```powershell
npm run once
```

> 注意：`--once` 模式适用于 `qqbot`（HTTP）或 `onebot.mode = "forward"`，不支持 `onebot` 反向 WebSocket 模式。

### 方式三：Docker 部署

仓库已配置 GitHub Actions（[.github/workflows/docker.yml](.github/workflows/docker.yml)），每次推送到 `main` 分支或打 `v*.*.*` 标签都会自动运行测试并构建 `linux/amd64` 与 `linux/arm64` 多架构镜像，推送至 GitHub Container Registry（GHCR）：

```text
ghcr.io/whitebearovo/manga-notice:latest
```

> 提示：首次推送镜像到 GHCR 后，GitHub Packages 默认可能是私有（Private）状态；如需公开免登录拉取，请在 GitHub 仓库右侧 **Packages → manga-notice → Package settings** 中将可见性改为 **Public**。

#### 1. 使用环境变量直接运行（无需挂载 `config.json`）

```bash
docker run -d \
  --name manga-notice \
  --restart unless-stopped \
  -e TZ=Asia/Shanghai \
  -e MANGA_API_TOKEN="你的 UPDATE_API_TOKEN" \
  -e QQ_GROUP_ID="QQ 官方群的 group_openid" \
  -e QQBOT_APP_ID="你的 AppID" \
  -e QQBOT_CLIENT_SECRET="你的 ClientSecret" \
  -v "$(pwd)/data:/data" \
  ghcr.io/whitebearovo/manga-notice:latest
```

#### 2. 挂载 `config.json` 运行

```bash
docker run -d \
  --name manga-notice \
  --restart unless-stopped \
  -v "$(pwd)/config.json:/app/config.json:ro" \
  -v "$(pwd)/data:/data" \
  ghcr.io/whitebearovo/manga-notice:latest
```

#### 3. 使用 Docker Compose

配合仓库内的 `docker-compose.yml` 与 `.env`（或直接导出环境变量）启动：

```bash
docker compose up -d
```

#### 4. 单次检查（`--once`）

```bash
docker run --rm \
  -e MANGA_API_TOKEN="你的 UPDATE_API_TOKEN" \
  -e QQ_GROUP_ID="QQ 官方群的 group_openid" \
  -e QQBOT_APP_ID="你的 AppID" \
  -e QQBOT_CLIENT_SECRET="你的 ClientSecret" \
  -v "$(pwd)/data:/data" \
  ghcr.io/whitebearovo/manga-notice:latest \
  node src/index.js --once
```

## Steam 遊戲狀態監控（Node.js / Docker 版）

啟用後機器人會自動透過 QQ 指令管理監控清單，並定時輪詢播報**開始遊玩**、**切換遊戲**與**結束遊玩（附本次遊玩時長）**。

> 注意：請確認被監控的 Steam 帳號在 **Steam 隱私設定** 中將「個人檔案」與「遊戲詳細資訊」設為 **公開**，否則無法讀取正在遊玩的遊戲。

### QQ 指令列表

| 指令 | 說明 |
| --- | --- |
| `/steam` 或 `/steam status` | 即時查詢目前聊天已綁定帳號的遊玩狀態（預設回傳 Steam 深色狀態圖卡） |
| `/steam add <帳號/連結> [群暱稱]` | 新增並綁定監控帳號（支援 SteamID64、好友代碼、自訂 ID 或個人主頁連結） |
| `/steam name [序號/SteamID] <群暱稱>` | 設定或更新卡片上顯示的群暱稱 |
| `/steam del [SteamID/備註/序號]` | 從目前聊天移除監控帳號（省略參數則解綁自己綁定的帳號） |
| `/steam list` | 列出目前聊天已監控的 Steam 帳號 |
| `/steam check` | 立即手動觸發一次狀態檢查與播報 |
| `/steam help` | 顯示 Steam 指令說明 |
| `/ping` | 檢查機器人是否線上 |

> **群暱稱與圖片卡片說明**：
> - 狀態異動與 `/steam` 查詢預設會透過 Docker 內建的 `rsvg-convert` 與 Noto CJK 字型渲染成深色 Steam 風格圖片卡片，並透過 Steam Store API 自動取得中文遊戲名稱；若圖片渲染或上傳失敗會自動退回純文字發送。
> - OneBot 渠道會自動抓取 `sender.card` 群暱稱；**QQ 官方 Bot API v2 事件本身不含群暱稱**，因此在 QQ 官方群中可在綁定時加上 `/steam add <帳號> 群暱稱`，或之後用 `/steam name 群暱稱` 設定。

> **Gateway WebSocket 提醒**：啟用 Steam 與指令功能時（`steam.enabled: true` 且 `commands.enabled: true`），`manga-notice` 會連線 QQ 官方 Gateway WebSocket 接收指令。若你同時在執行 `shijian-bot` 且兩者共用同一個 QQ Bot `appId`，會發生 WebSocket 互踢；請停用其中一邊的 Gateway（例如在 `manga-notice` 設定 `qqbot.gatewayEnabled: false`，改用 `config.json` 的 `steam.accounts` 或 `STEAM_ACCOUNTS` 配置帳號）。

### 查詢模式

- **填寫 `steam.apiKey` / `STEAM_API_KEY`**（推薦）：使用 Steam 官方 Web API 批次查詢，穩定且配額高。
- **未填寫 API Key**：自動降級使用 Steam 公開 XML 頁面（`?xml=1`），免申請 Key 即可運作，但受公開頁面速率限制。

## 从 `shijian-bot` 迁移

1. 将原来 `shijian-bot` 配置里的 `manga` 与 `qqbot`（`appId`、`clientSecret`、`apiBaseUrl`）字段复制到 `manga-notice` 的 `config.json`。
2. 把 `shijian-bot` 的 `config.json` 中 `manga.enabled` 改为 `false` 并重启 `shijian-bot`，防止两个进程同时 Pull 造成重复通知或竞争。
3. 两者可以继续使用同一个 QQ 官方 Bot `appId` 同时运行。

## 配置说明

```json
{
  "manga": {
    "enabled": true,
    "apiBaseUrl": "https://yoru-manga-reader.pages.dev",
    "apiToken": "你的 UPDATE_API_TOKEN",
    "channel": "qqbot",
    "targetType": "group",
    "targetId": "QQ 官方群的 group_openid",
    "intervalMs": 180000,
    "requestTimeoutMs": 15000,
    "maxMessageChars": 1800,
    "stateFile": ".cache/manga-notifications.json"
  },
  "qqbot": {
    "enabled": true,
    "gatewayEnabled": null,
    "appId": "你的 AppID",
    "clientSecret": "你的 ClientSecret",
    "intents": 33554432,
    "shardIndex": 0,
    "shardCount": 1,
    "apiBaseUrl": "https://api.bot.qq.com",
    "actionTimeoutMs": 15000
  },
  "onebot": {
    "enabled": null,
    "mode": "reverse",
    "host": "127.0.0.1",
    "port": 3002,
    "path": "/onebot/v11/ws",
    "accessToken": "",
    "forwardUrl": "ws://127.0.0.1:3000/",
    "actionTimeoutMs": 15000
  },
  "commands": {
    "enabled": true,
    "prefix": "/",
    "cooldownMs": 2000,
    "allowPrivate": true,
    "allowGroup": true,
    "requireMentionInGroup": false
  },
  "steam": {
    "enabled": true,
    "apiKey": "",
    "apiBaseUrl": "https://api.steampowered.com",
    "communityBaseUrl": "https://steamcommunity.com",
    "intervalMs": 60000,
    "requestTimeoutMs": 15000,
    "stateFile": ".cache/steam-monitor.json",
    "notifyStart": true,
    "notifySwitch": true,
    "notifyStop": true,
    "targets": [],
    "accounts": []
  }
}
```

### 环境变量覆盖

桌面版与 Node.js 版均支持使用环境变量覆盖敏感字段：

- `MANGA_NOTIFICATIONS_ENABLED`
- `MANGA_API_BASE_URL`
- `MANGA_API_TOKEN`
- `MANGA_CHANNEL`（`qqbot` 或 `onebot`）
- `MANGA_TARGET_ID` 或 `QQ_GROUP_ID`
- `MANGA_INTERVAL_MS`
- `MANGA_REQUEST_TIMEOUT_MS`（仅 Node.js / Docker 版）
- `MANGA_MAX_MESSAGE_CHARS`（仅 Node.js / Docker 版）
- `MANGA_STATE_FILE`（仅 Node.js / Docker 版，Docker 默认 `/data/manga-notifications.json`）
- `QQBOT_OFFICIAL_ENABLED`
- `QQBOT_GATEWAY_ENABLED`（`true`/`false`，預設自動判斷）
- `QQBOT_INTENTS`
- `QQBOT_APP_ID`
- `QQBOT_CLIENT_SECRET`
- `QQBOT_API_BASE_URL`
- `COMMANDS_ENABLED` / `COMMANDS_PREFIX` / `COMMANDS_ALLOW_PRIVATE` / `COMMANDS_ALLOW_GROUP` / `COMMANDS_REQUIRE_MENTION`
- `STEAM_ENABLED`
- `STEAM_API_KEY`（選填，未填自動降級 `?xml=1`）
- `STEAM_API_BASE_URL` / `STEAM_COMMUNITY_BASE_URL` / `STEAM_STORE_BASE_URL`
- `STEAM_GAME_LANGUAGE`（預設 `schinese`，用於查詢中文遊戲名）
- `STEAM_CARD_ENABLED`（預設 `true`，設為 `false` 改為純文字通知）
- `STEAM_INTERVAL_MS`（預設 `60000`，最低 `15000`）
- `STEAM_REQUEST_TIMEOUT_MS`（預設 `15000`）
- `STEAM_STATE_FILE`（Docker 預設 `/data/steam-monitor.json`）
- `STEAM_ACCOUNTS`（逗號分隔，支援 `76561198000000000:備註,自訂ID`）
- `ONEBOT_MODE` / `ONEBOT_HOST` / `ONEBOT_PATH`（仅 Node.js / Docker 版）
- `ONEBOT_ACCESS_TOKEN` / `QQBOT_ACCESS_TOKEN`
- `ONEBOT_FORWARD_URL` / `QQBOT_FORWARD_URL`（仅 Node.js 版）
- `ONEBOT_PORT` / `QQBOT_PORT`
- `MANGA_NOTICE_CONFIG`（仅 Node.js 版，指定自定义配置文件路径）

## 测试与构建

运行 Node.js 单元测试：

```powershell
npm test
```

从源码重新编译桌面版 EXE（使用 Windows 自带 .NET Framework `csc.exe`，无需额外安装 SDK）：

```powershell
npm run build:exe
```

构建输出位于 `dist\MangaNotice.exe` 与 `dist\config.json`（已存在的 `dist\config.json` 不会被覆盖）。
