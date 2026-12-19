import { spawn } from "node:child_process";

const FONT_FAMILY =
  "'Noto Sans CJK SC', 'Noto Sans CJK JP', 'Noto Sans CJK TC', 'Microsoft YaHei', 'PingFang SC', sans-serif";

const TONE_PALETTE = {
  ingame: {
    bar: "#90ba3c",
    name: "#90ba3c",
    highlight: "#a4d007",
  },
  online: {
    bar: "#57cbde",
    name: "#57cbde",
    highlight: "#57cbde",
  },
  offline: {
    bar: "#898989",
    name: "#b8b6b4",
    highlight: "#898989",
  },
};

const STEAM_WATERMARK_PATH = `
  <g transform="translate(530,-40) scale(1.18)" opacity="0.05" fill="#ffffff">
    <path d="M236 10c-96.8 0-176.2 74.6-183.7 169.4l98.6 40.8c8.4-5.7 18.5-9.1 29.4-9.1 1.7 0 3.4 0.1 5.1 0.2l43.9-63.7v-0.9c0-38.4 31.2-69.6 69.6-69.6s69.6 31.2 69.6 69.6-31.2 69.6-69.6 69.6h-1.6l-62.7 44.7c0 1.4 0.1 2.9 0.1 4.3 0 28.8-23.4 52.2-52.2 52.2-25.2 0-46.3-18-51.1-41.8L60.2 246.8C82.4 323.5 152.7 379.5 236 379.5c102 0 184.7-82.7 184.7-184.7S338 10 236 10zm-66.9 280.1l-22.6-9.3c4 8.3 10.9 15.2 20.1 19 19.8 8.2 42.6-1.2 50.8-21 4-9.6 4-20.1 0-29.7s-11.5-17.2-21-21.1c-9.5-3.9-19.6-3.8-28.4-0.5l23.4 9.7c14.6 6.1 21.5 22.9 15.4 37.5-6.1 14.6-22.9 21.5-37.7 15.4zm176.2-143.4c0-25.6-20.8-46.4-46.4-46.4s-46.4 20.8-46.4 46.4 20.8 46.4 46.4 46.4 46.4-20.8 46.4-46.4zm-81.2-0.1c0-19.2 15.6-34.8 34.8-34.8s34.8 15.6 34.8 34.8-15.6 34.8-34.8 34.8-34.8-15.6-34.8-34.8z"/>
  </g>
`;

export function escapeXml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function visualLength(text) {
  let length = 0;
  for (const ch of String(text ?? "")) {
    const code = ch.codePointAt(0) ?? 0;
    length += code > 0xff ? 2 : 1;
  }
  return length;
}

export function truncateText(text, maxVisualUnits = 28) {
  const input = String(text ?? "").trim();
  if (!input || visualLength(input) <= maxVisualUnits) {
    return input;
  }
  let output = "";
  let used = 0;
  const limit = Math.max(2, maxVisualUnits - 1);
  for (const ch of input) {
    const width = (ch.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
    if (used + width > limit) {
      break;
    }
    output += ch;
    used += width;
  }
  return `${output}…`;
}

function getPalette(accentTone) {
  return TONE_PALETTE[accentTone] ?? TONE_PALETTE.online;
}

function buildAvatarBlock({ x, y, width, height, barWidth, barColor, avatarDataUri, initialChar }) {
  const clipId = `avatar-clip-${x}-${y}`;
  const safeInitial = escapeXml(String(initialChar || "S").slice(0, 1).toUpperCase());
  const imageMarkup = avatarDataUri
    ? `<image href="${escapeXml(avatarDataUri)}" x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clipId})" />`
    : `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#26323d" />
       <text x="${x + width / 2}" y="${y + height / 2 + 18}" text-anchor="middle" font-family="${FONT_FAMILY}" font-size="56" font-weight="600" fill="#8ea1b2">${safeInitial}</text>`;

  return `
    <defs>
      <clipPath id="${clipId}">
        <rect x="${x}" y="${y}" width="${width}" height="${height}" />
      </clipPath>
    </defs>
    ${imageMarkup}
    <rect x="${x + width}" y="${y}" width="${barWidth}" height="${height}" fill="${barColor}" />
  `;
}

function buildNameLine({ x, y, fontSize, primaryName, secondaryName, nameColor }) {
  const maxPrimary = secondaryName ? 16 : 26;
  const safePrimary = escapeXml(truncateText(primaryName, maxPrimary));
  const safeSecondary = secondaryName ? escapeXml(truncateText(secondaryName, 16)) : "";
  const secondarySpan = safeSecondary
    ? `<tspan fill="#a8b0b8">（${safeSecondary}）</tspan>`
    : "";
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${fontSize}" font-weight="500"><tspan fill="${nameColor}">${safePrimary}</tspan>${secondarySpan}</text>`;
}

function buildStatusLine({ x, y, fontSize, statusPrefix, statusHighlight, highlightColor }) {
  const safePrefix = statusPrefix ? escapeXml(statusPrefix) : "";
  const safeHighlight = statusHighlight ? escapeXml(statusHighlight) : "";
  if (safePrefix && safeHighlight) {
    return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${fontSize}" font-weight="400"><tspan fill="#9aa3ad">${safePrefix}</tspan><tspan fill="${highlightColor}"> · ${safeHighlight}</tspan></text>`;
  }
  if (safeHighlight) {
    return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${fontSize}" font-weight="400" fill="${highlightColor}">${safeHighlight}</text>`;
  }
  return `<text x="${x}" y="${y}" font-family="${FONT_FAMILY}" font-size="${fontSize}" font-weight="400" fill="#9aa3ad">${safePrefix}</text>`;
}

export function buildSteamCardSvg({
  primaryName = "Steam",
  secondaryName = "",
  statusPrefix = "",
  statusHighlight = "",
  accentTone = "online",
  gameName = "",
  detailText = "",
  avatarDataUri = null,
} = {}) {
  const width = 960;
  const height = 288;
  const palette = getPalette(accentTone);
  const safeGame = gameName ? escapeXml(truncateText(gameName, 30)) : "";
  const safeDetail = detailText ? escapeXml(truncateText(detailText, 34)) : "";

  const lines = [];
  lines.push(
    buildNameLine({
      x: 232,
      y: safeGame || safeDetail ? 92 : 122,
      fontSize: 42,
      primaryName,
      secondaryName,
      nameColor: palette.name,
    }),
  );
  lines.push(
    buildStatusLine({
      x: 232,
      y: safeGame || safeDetail ? 148 : 182,
      fontSize: 34,
      statusPrefix,
      statusHighlight,
      highlightColor: palette.highlight,
    }),
  );
  if (safeGame) {
    lines.push(
      `<text x="232" y="204" font-family="${FONT_FAMILY}" font-size="34" font-weight="400" fill="#c0c8d0">${safeGame}</text>`,
    );
  }
  if (safeDetail) {
    lines.push(
      `<text x="232" y="${safeGame ? 254 : 204}" font-family="${FONT_FAMILY}" font-size="30" font-weight="400" fill="#9aa3ad">${safeDetail}</text>`,
    );
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1c2630" />
      <stop offset="100%" stop-color="#131a21" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg-grad)" />
  ${STEAM_WATERMARK_PATH}
  ${buildAvatarBlock({
    x: 34,
    y: 64,
    width: 150,
    height: 160,
    barWidth: 10,
    barColor: palette.bar,
    avatarDataUri,
    initialChar: primaryName,
  })}
  ${lines.join("\n  ")}
</svg>`;
}

export function buildSteamStatusListSvg(items = []) {
  if (items.length === 1) {
    return buildSteamCardSvg(items[0]);
  }
  const width = 960;
  const rowHeight = 200;
  const height = Math.max(rowHeight, items.length * rowHeight);

  const rows = items.map((item, index) => {
    const top = index * rowHeight;
    const palette = getPalette(item.accentTone);
    const safeGame = item.gameName ? escapeXml(truncateText(item.gameName, 30)) : "";
    const safeDetail = item.detailText ? escapeXml(truncateText(item.detailText, 34)) : "";
    const divider =
      index > 0
        ? `<line x1="34" y1="${top}" x2="${width - 34}" y2="${top}" stroke="#ffffff" stroke-opacity="0.08" stroke-width="1" />`
        : "";
    return `${divider}
    ${buildAvatarBlock({
      x: 34,
      y: top + 34,
      width: 124,
      height: 132,
      barWidth: 8,
      barColor: palette.bar,
      avatarDataUri: item.avatarDataUri,
      initialChar: item.primaryName,
    })}
    ${buildNameLine({
      x: 200,
      y: top + 72,
      fontSize: 34,
      primaryName: item.primaryName,
      secondaryName: item.secondaryName,
      nameColor: palette.name,
    })}
    ${buildStatusLine({
      x: 200,
      y: top + 118,
      fontSize: 28,
      statusPrefix: item.statusPrefix,
      statusHighlight: item.statusHighlight,
      highlightColor: palette.highlight,
    })}
    ${
      safeGame
        ? `<text x="200" y="${top + 162}" font-family="${FONT_FAMILY}" font-size="26" font-weight="400" fill="#c0c8d0">${safeGame}${safeDetail ? ` · ${safeDetail}` : ""}</text>`
        : safeDetail
          ? `<text x="200" y="${top + 162}" font-family="${FONT_FAMILY}" font-size="26" font-weight="400" fill="#9aa3ad">${safeDetail}</text>`
          : ""
    }`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="bg-grad" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#1c2630" />
      <stop offset="100%" stop-color="#131a21" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#bg-grad)" />
  ${STEAM_WATERMARK_PATH}
  ${rows.join("\n")}
</svg>`;
}

export function renderSvgToPng(svg) {
  return new Promise((resolve, reject) => {
    const child = spawn("rsvg-convert", ["-f", "png"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      reject(new Error(`Unable to execute rsvg-convert: ${error.message}`));
    });
    child.on("close", (code) => {
      if (code !== 0) {
        const detail = Buffer.concat(stderrChunks).toString("utf8").trim();
        reject(new Error(`rsvg-convert exited with code ${code}${detail ? `: ${detail}` : ""}`));
        return;
      }
      resolve(Buffer.concat(stdoutChunks));
    });

    child.stdin.write(svg, "utf8");
    child.stdin.end();
  });
}

export async function renderSteamEventCard(data, { renderPng = renderSvgToPng } = {}) {
  const svg = buildSteamCardSvg(data);
  return renderPng(svg);
}

export async function renderSteamStatusCard(items, { renderPng = renderSvgToPng } = {}) {
  const svg = buildSteamStatusListSvg(items);
  return renderPng(svg);
}
