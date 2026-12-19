import test from "node:test";
import assert from "node:assert/strict";
import {
  buildSteamCardSvg,
  buildSteamStatusListSvg,
  escapeXml,
  truncateText,
} from "../src/services/steam-card.js";

test("escapeXml and truncateText handle special characters and CJK widths", () => {
  assert.equal(escapeXml(`<Alice & "Bob">`), "&lt;Alice &amp; &quot;Bob&quot;&gt;");
  assert.equal(truncateText("短名称", 10), "短名称");
  assert.equal(truncateText("这是一个非常非常非常长的游戏标题测试", 12).endsWith("…"), true);
});

test("buildSteamCardSvg renders stopped online card matching Steam dark theme", () => {
  const svg = buildSteamCardSvg({
    primaryName: "测试昵称",
    secondaryName: "週クラが大好き",
    statusPrefix: "已退出",
    statusHighlight: "在线",
    accentTone: "online",
    gameName: "彩虹六号：围攻",
    detailText: "本次游玩 1 分钟",
    avatarDataUri: "data:image/jpeg;base64,AAAA",
  });

  assert.match(svg, /#57cbde/);
  assert.match(svg, /测试昵称/);
  assert.match(svg, /（週クラが大好き）/);
  assert.match(svg, /已退出/);
  assert.match(svg, /在线/);
  assert.match(svg, /彩虹六号：围攻/);
  assert.match(svg, /本次游玩 1 分钟/);
  assert.match(svg, /data:image\/jpeg;base64,AAAA/);
});

test("buildSteamCardSvg renders ingame green accent and fallback initial without avatar", () => {
  const svg = buildSteamCardSvg({
    primaryName: "Alice",
    statusHighlight: "正在玩",
    accentTone: "ingame",
    gameName: "Elden Ring",
    avatarDataUri: null,
  });

  assert.match(svg, /#90ba3c/);
  assert.match(svg, /正在玩/);
  assert.match(svg, /Elden Ring/);
  assert.match(svg, />A<\/text>/);
  assert.doesNotMatch(svg, /<image /);
});

test("buildSteamStatusListSvg delegates for 1 item and stacks multiple rows with unique clip IDs", () => {
  const single = buildSteamStatusListSvg([
    { primaryName: "Alice", statusHighlight: "在线", accentTone: "online" },
  ]);
  assert.match(single, /height="288"/);

  const multi = buildSteamStatusListSvg([
    { primaryName: "Alice", statusHighlight: "正在玩", accentTone: "ingame", gameName: "Game A" },
    { primaryName: "Bob", statusHighlight: "离线", accentTone: "offline" },
  ]);
  assert.match(multi, /height="400"/);
  assert.match(multi, /avatar-clip-34-34/);
  assert.match(multi, /avatar-clip-34-234/);
});
