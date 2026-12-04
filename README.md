# 漫画更新提醒 Bot（Manga Notice）

从 `shijian-bot` 独立分离出来的漫画更新提醒机器人。定时向夜頁漫畫站 Pull 更新并推送到 QQ 群，全部发送成功后再执行 ACK。

程序同时提供两套完全对等的实现：

- **Windows 桌面版 EXE**：`dist\MangaNotice.exe`（零外部运行依赖，自带 Material You 中文控制台与「立即检查」按钮）
- **Node.js 服务版**：适合后台常驻或搭配计划任务使用 `--once` 单次检查（要求 Node.js 20 或以上）

## 架构特性

- **QQ 官方渠道免 WebSocket 冲突**：默认 `qqbot` 渠道仅使用 QQ 官方 HTTP API（`/app/getAppAccessToken` 与 `/v2/groups/{group_openid}/messages`），**不连接 Gateway WebSocket**。即使与 `shijian-bot` 共用同一个 `appId` 与 `clientSecret`，也不会互相踢掉 WebSocket 会话。
- **可选 OneBot v11 渠道**：仅当 `manga.channel` 设为 `"onebot"` 时才启动 OneBot WebSocket 服务（默认端口 `3002`，避免与 `shijian-bot` 的 `3001` 冲突）。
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
    "appId": "你的 AppID",
    "clientSecret": "你的 ClientSecret",
    "apiBaseUrl": "https://api.bot.qq.com",
    "actionTimeoutMs": 15000
  },
  "onebot": {
    "mode": "reverse",
    "host": "127.0.0.1",
    "port": 3002,
    "path": "/onebot/v11/ws",
    "accessToken": "",
    "forwardUrl": "ws://127.0.0.1:3000/",
    "actionTimeoutMs": 15000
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
- `QQBOT_APP_ID`
- `QQBOT_CLIENT_SECRET`
- `QQBOT_API_BASE_URL`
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
