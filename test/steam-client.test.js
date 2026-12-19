import test from "node:test";
import assert from "node:assert/strict";
import {
  SteamApiError,
  SteamClient,
  parseSteamInput,
  parseSteamXmlProfile,
} from "../src/services/steam-client.js";

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function captureLogger() {
  const lines = [];
  const write = (level) => (message, meta) => {
    lines.push(`${level} ${message} ${JSON.stringify(meta ?? {})}`);
  };
  return {
    lines,
    debug: write("debug"),
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
  };
}

test("parseSteamInput handles SteamID64, URLs, friend codes, and vanity IDs", () => {
  assert.deepEqual(parseSteamInput("76561198000000001"), {
    type: "steamId",
    value: "76561198000000001",
  });
  assert.deepEqual(
    parseSteamInput("https://steamcommunity.com/profiles/76561198000000001/"),
    { type: "steamId", value: "76561198000000001" },
  );
  assert.deepEqual(parseSteamInput("https://steamcommunity.com/id/gabelogannewell/"), {
    type: "vanity",
    value: "gabelogannewell",
  });
  assert.deepEqual(parseSteamInput("friend:334273"), {
    type: "friendCode",
    value: "334273",
    steamId64: "76561197960600001",
  });
  assert.deepEqual(parseSteamInput("123456"), {
    type: "friendCode",
    value: "123456",
    steamId64: "76561197960389184",
  });
  assert.deepEqual(parseSteamInput("my_custom_id"), {
    type: "vanity",
    value: "my_custom_id",
  });
  assert.throws(() => parseSteamInput("   "), SteamApiError);
  assert.throws(() => parseSteamInput("invalid input with spaces!"), SteamApiError);
});

test("parseSteamXmlProfile parses public in-game profile and handles private/error XML", () => {
  const inGameXml = `<?xml version="1.0" encoding="UTF-8"?>
<profile>
  <steamID64>76561198000000001</steamID64>
  <steamID><![CDATA[Alice & Bob]]></steamID>
  <onlineState>in-game</onlineState>
  <stateMessage><![CDATA[In-Game<br/>Elden Ring]]></stateMessage>
  <privacyState>public</privacyState>
  <customURL><![CDATA[alicebob]]></customURL>
  <inGameInfo>
    <gameName><![CDATA[Elden Ring]]></gameName>
    <gameLink><![CDATA[https://store.steampowered.com/app/1245620]]></gameLink>
  </inGameInfo>
</profile>`;
  const parsed = parseSteamXmlProfile(inGameXml);
  assert.equal(parsed.steamId, "76561198000000001");
  assert.equal(parsed.personaName, "Alice & Bob");
  assert.equal(parsed.isPublic, true);
  assert.equal(parsed.playing, true);
  assert.equal(parsed.gameId, "1245620");
  assert.equal(parsed.gameName, "Elden Ring");

  const privateXml = `<profile>
    <steamID64>76561198000000002</steamID64>
    <steamID>PrivateUser</steamID>
    <onlineState>offline</onlineState>
    <privacyState>friendsonly</privacyState>
  </profile>`;
  const priv = parseSteamXmlProfile(privateXml);
  assert.equal(priv.isPublic, false);
  assert.equal(priv.playing, false);

  assert.throws(
    () => parseSteamXmlProfile(`<response><error><![CDATA[The specified profile could not be found.]]></error></response>`),
    (error) => error instanceof SteamApiError && error.code === "not-found",
  );
});

test("SteamClient uses Web API when apiKey is set and never leaks apiKey in errors", async () => {
  const requestedUrls = [];
  const client = new SteamClient({
    config: {
      apiKey: "super-secret-steam-key",
      apiBaseUrl: "https://api.steam.test",
      communityBaseUrl: "https://comm.steam.test",
      requestTimeoutMs: 2000,
    },
    logger: captureLogger(),
    fetchImpl: async (url) => {
      requestedUrls.push(String(url));
      if (String(url).includes("ResolveVanityURL")) {
        return jsonResponse({ response: { success: 1, steamid: "76561198000000001" } });
      }
      if (String(url).includes("GetPlayerSummaries")) {
        return jsonResponse({
          response: {
            players: [
              {
                steamid: "76561198000000001",
                personaname: "Alice",
                personastate: 1,
                communityvisibilitystate: 3,
                gameid: "570",
                gameextrainfo: "Dota 2",
              },
            ],
          },
        });
      }
      return jsonResponse({}, 404);
    },
  });

  const resolved = await client.resolveAccount("alice_vanity");
  assert.equal(resolved.steamId, "76561198000000001");
  assert.equal(resolved.playing, true);
  assert.equal(resolved.gameName, "Dota 2");
  assert.equal(requestedUrls.length, 2);

  const failingClient = new SteamClient({
    config: {
      apiKey: "never-leak-this-key",
      apiBaseUrl: "https://api.steam.test",
      communityBaseUrl: "https://comm.steam.test",
      requestTimeoutMs: 2000,
    },
    logger: captureLogger(),
    fetchImpl: async () => jsonResponse({ error: "bad" }, 500),
  });
  await assert.rejects(
    failingClient.fetchPlayerSummaries(["76561198000000001"]),
    (error) => !error.message.includes("never-leak-this-key"),
  );
});

test("SteamClient falls back to public XML when apiKey is empty", async () => {
  const logger = captureLogger();
  const urls = [];
  const client = new SteamClient({
    config: {
      apiKey: "",
      apiBaseUrl: "https://api.steam.test",
      communityBaseUrl: "https://comm.steam.test",
      requestTimeoutMs: 2000,
    },
    logger,
    fetchImpl: async (url) => {
      urls.push(String(url));
      if (String(url).includes("76561198000000099")) {
        return new Response("not found", { status: 404 });
      }
      return new Response(
        `<profile><steamID64>76561198000000001</steamID64><steamID>Bob</steamID><onlineState>in-game</onlineState><privacyState>public</privacyState><inGameInfo><gameName>Hades II</gameName></inGameInfo></profile>`,
        { status: 200 },
      );
    },
  });

  const summaries = await client.fetchPlayerSummaries(["76561198000000001", "76561198000000099"]);
  assert.equal(summaries.size, 1);
  assert.equal(summaries.get("76561198000000001").gameName, "Hades II");
  assert.ok(urls.every((u) => u.endsWith("?xml=1")));
});

test("SteamClient extracts avatarUrl, caches localized game names, and fetches avatar data URIs", async () => {
  let storeCalls = 0;
  const client = new SteamClient({
    config: {
      apiKey: "test-key",
      apiBaseUrl: "https://api.steam.test",
      communityBaseUrl: "https://comm.steam.test",
      storeBaseUrl: "https://store.steam.test",
      gameLanguage: "schinese",
      requestTimeoutMs: 2000,
    },
    logger: captureLogger(),
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("GetPlayerSummaries")) {
        return jsonResponse({
          response: {
            players: [
              {
                steamid: "76561198000000001",
                personaname: "Alice",
                personastate: 1,
                communityvisibilitystate: 3,
                avatarfull: "https://cdn.steam.test/avatar.png",
                gameid: "359550",
                gameextrainfo: "Tom Clancy's Rainbow Six Siege",
              },
            ],
          },
        });
      }
      if (target.includes("/api/appdetails")) {
        storeCalls += 1;
        return jsonResponse({
          359550: { success: true, data: { name: "彩虹六号：围攻" } },
        });
      }
      if (target.includes("avatar.png")) {
        return new Response(Uint8Array.from([137, 80, 78, 71]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        });
      }
      return jsonResponse({}, 404);
    },
  });

  const summaries = await client.fetchPlayerSummaries(["76561198000000001"]);
  const player = summaries.get("76561198000000001");
  assert.equal(player.avatarUrl, "https://cdn.steam.test/avatar.png");

  const localized1 = await client.fetchLocalizedGameName("359550", player.gameName);
  const localized2 = await client.fetchLocalizedGameName("359550", player.gameName);
  assert.equal(localized1, "彩虹六号：围攻");
  assert.equal(localized2, "彩虹六号：围攻");
  assert.equal(storeCalls, 1);

  const dataUri = await client.fetchAvatarDataUri(player.avatarUrl);
  assert.match(dataUri, /^data:image\/png;base64,/);
});
