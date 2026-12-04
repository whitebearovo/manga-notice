import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const rootDir = process.cwd();
const examplePath = path.join(rootDir, "config.example.json");
const configPath = path.join(rootDir, "config.json");

if (fs.existsSync(configPath)) {
  console.error("config.json already exists; it was not overwritten.");
  process.exit(1);
}

const config = JSON.parse(fs.readFileSync(examplePath, "utf8"));
fs.writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });

console.log(`Created ${configPath}`);
console.log("Next steps:");
console.log("  1. Set manga.apiToken (UPDATE_API_TOKEN) and manga.targetId (QQ group_openid or OneBot group ID).");
console.log("  2. When using qqbot channel, set qqbot.appId and qqbot.clientSecret.");
console.log("  3. Run \"npm start\" (or \"npm run once\" for a single check).");
