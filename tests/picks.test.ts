import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { CURRENT_SEASON, buildSlate, emptyDatabase, setPropLine, type Player } from "../lib/engine.ts";
import { highestDeltas } from "../lib/highest-deltas.ts";
import { priorGames } from "../lib/homework.ts";
import {
  acceptPicks,
  anthropicKey,
  carsonBook,
  hasSlateLines,
  hypeWriteup,
  mockPicks,
  pickAlreadySaved,
  pickPrompt,
  pickTools,
  requestPicks,
  restatesWriteup,
  rowEligible,
  runPickTool,
  slateRowsForPicks,
  type PickSlateRow,
} from "../lib/picks.ts";
import type { LineupTeam } from "../lib/sources/rotowire-lineups.ts";

const DATE = "2026-11-05";
const ENV_KEYS = ["ANTHROPIC_API_KEY", "ANTHROPIC_API_BASE_URL", "ANTHROPIC_MODEL"] as const;
const today = readFileSync(new URL("../components/Dashboard.tsx", import.meta.url), "utf8");
const panel = readFileSync(new URL("../components/PicksPanel.tsx", import.meta.url), "utf8");
const route = readFileSync(new URL("../app/api/picks/route.ts", import.meta.url), "utf8");
const betsRoute = readFileSync(new URL("../app/api/bets/route.ts", import.meta.url), "utf8");
const picksSource = readFileSync(new URL("../lib/picks.ts", import.meta.url), "utf8");

function pickRow(extra: Partial<PickSlateRow> = {}): PickSlateRow {
  return {
    playerId: extra.playerId ?? extra.player?.toLowerCase().replaceAll(" ", "-") ?? "amy-small",
    gameId: extra.gameId ?? "g1",
    player: extra.player ?? "Amy Small",
    team: extra.team ?? "DAL",
    opp: extra.opp ?? "DEN",
    position: extra.position ?? "PG",
    stat: extra.stat ?? "points",
    projection: extra.projection === undefined ? 20.5 : extra.projection,
    line: extra.line === undefined ? 20 : extra.line,
    overOdds: extra.overOdds ?? -110,
    underOdds: extra.underOdds ?? -110,
    impliedSide: extra.impliedSide === undefined ? "over" : extra.impliedSide,
    delta: extra.delta === undefined ? 0.5 : extra.delta,
    last15Mpg: extra.last15Mpg === undefined ? 32 : extra.last15Mpg,
    last15Ppg: extra.last15Ppg === undefined ? 18 : extra.last15Ppg,
    minutes: extra.minutes === undefined ? 33 : extra.minutes,
    spread: extra.spread === undefined ? -3.5 : extra.spread,
    total: extra.total === undefined ? 226.5 : extra.total,
    tip: extra.tip === undefined ? "7:00 PM CT" : extra.tip,
    tags: extra.tags ?? ["Starting"],
    blocked: extra.blocked === true,
    out: extra.out === true,
    existingUnits: extra.existingUnits === undefined ? null : extra.existingUnits,
  };
}

function withAnthropicEnv(run: () => Promise<void>): () => Promise<void> {
  return async () => {
    const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
    const originalFetch = globalThis.fetch;
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ANTHROPIC_API_BASE_URL = "https://anthropic.invalid";
    process.env.ANTHROPIC_MODEL = "claude-opus-4-5";
    try {
      await run();
    } finally {
      globalThis.fetch = originalFetch;
      for (const key of ENV_KEYS) {
        if (previous[key] == null) delete process.env[key];
        else process.env[key] = previous[key];
      }
    }
  };
}

test("select picks is a Today action and Accept uses the existing bet save", () => {
  assert.match(today, />Select picks</);
  assert.match(today, /fetch\("\/api\/picks"/);
  assert.match(panel, /aria-label="Proposed picks"/);
  assert.match(panel, /Accept/);
  assert.match(today, /units: pick\.units/);
  assert.match(today, /fetch\("\/api\/bets"/);
  assert.match(betsRoute, /setBetUnits/);
  assert.doesNotMatch(route, /setBetUnits/);
  assert.doesNotMatch(picksSource, /setBetUnits/);
  assert.doesNotMatch(picksSource, /dvpPointsStrength|minutesPointsStrength/);
  assert.match(route, /carsonBook\(db\)/);
  assert.match(route, /maxDuration = 60/);
  assert.match(picksSource, /list_slate/);
  assert.match(picksSource, /submit_picks/);
});

test("slate rows carry board numbers and tags, not invented news", () => {
  const player: Player = { playerId: "doncilu01", displayName: "Luka Doncic", teamId: "LAL", position: "PG", season: CURRENT_SEASON };
  const gameId = "2026-11-05|TOR@LAL";
  const priorId = "2026-11-01|LAL@SAC";
  const db = {
    ...emptyDatabase(),
    players: [player],
    games: [
      {
        gameId,
        season: CURRENT_SEASON,
        gameDate: DATE,
        homeTeamId: "LAL",
        awayTeamId: "TOR",
        status: "scheduled" as const,
        tipAt: "2026-11-06T01:00:00Z",
      },
      {
        gameId: priorId,
        season: CURRENT_SEASON,
        gameDate: "2026-11-01",
        homeTeamId: "SAC",
        awayTeamId: "LAL",
        status: "final" as const,
      },
    ],
    projections: [{
      playerId: player.playerId,
      gameId,
      source: "sportsline",
      season: CURRENT_SEASON,
      points: 32,
      rebounds: 8,
      minutes: 36,
      sourceTimestamp: "2026-11-05T18:00:00Z",
    }],
    vegas: [{
      gameId,
      teamId: "LAL",
      season: CURRENT_SEASON,
      spread: -6.5,
      total: 228.5,
      sourceTimestamp: "2026-11-05T18:00:00Z",
    }],
    actuals: [{
      playerId: player.playerId,
      gameId: priorId,
      season: CURRENT_SEASON,
      dnp: false,
      points: 28,
      rebounds: 9,
      minutes: 34.4,
      sourceTimestamp: "2026-11-02T04:00:00Z",
    }],
  };
  const lined = setPropLine(db, player.playerId, gameId, "points", 28.5, "2026-11-05T18:00:00Z");
  const slate = buildSlate(lined.db, DATE);
  const logs = priorGames(lined.db, DATE);
  const lineups: LineupTeam[] = [{
    teamId: "LAL",
    confirmed: true,
    players: [{ name: "Luka Doncic", role: "starter", injury: null, position: "PG" }],
  }];
  const rows = slateRowsForPicks(slate, lineups, logs);
  const points = rows.find((row) => row.stat === "points");
  assert.equal(hasSlateLines(rows), true);
  assert.equal(points?.player, "Luka Doncic");
  assert.equal(points?.team, "LAL");
  assert.equal(points?.opp, "TOR");
  assert.equal(points?.position, "PG");
  assert.equal(points?.line, 28.5);
  assert.ok(points?.projection != null);
  assert.equal(points?.impliedSide, "over");
  assert.equal(points?.minutes, 36);
  assert.equal(points?.spread, -6.5);
  assert.equal(points?.total, 228.5);
  assert.equal(points?.last15Mpg, 34);
  assert.equal(points?.last15Ppg, 28);
  assert.equal(points?.tags.includes("Starting"), true);
  assert.equal(points?.out, false);
  assert.equal(points?.blocked, false);
  assert.match(JSON.stringify(rows), /"tip"/);
  assert.doesNotMatch(JSON.stringify(rows), /injury report|breaking news/i);
});

test("Out and Blocked rows are not eligible and cannot be accepted", () => {
  const open = pickRow({ player: "Open Player", playerId: "open", delta: 1 });
  const blocked = pickRow({ player: "Blocked Player", playerId: "blocked", blocked: true, tags: ["Blocked"], delta: 12 });
  const out = pickRow({ player: "Out Player", playerId: "out", out: true, tags: ["Out"], delta: 9 });
  assert.equal(rowEligible(open), true);
  assert.equal(rowEligible(blocked), false);
  assert.equal(rowEligible(out), false);
  const accepted = acceptPicks([
    { player_id: "blocked", game_id: "g1", player_name: "Blocked Player", stat: "points", side: "over", line: 20, units: 1, why: "Huge delta." },
    { player_id: "out", game_id: "g1", player_name: "Out Player", stat: "points", side: "over", line: 20, units: 1, why: "Huge delta." },
    { player_id: "open", game_id: "g1", player_name: "Open Player", stat: "points", side: "under", line: 20, units: 1.5, why: "I'd rather have the under here than chase the rest of this slate." },
  ], [open, blocked, out]);
  assert.deepEqual(accepted.map((row) => row.playerName), ["Open Player"]);
  assert.equal(accepted[0]?.side, "under");
  assert.equal(accepted[0]?.units, 1.5);
  assert.equal(accepted[0]?.line, 20);
});

test("mock picks are not the biggest deltas", () => {
  const rows = [
    pickRow({ player: "Zed Huge", playerId: "zed", delta: 18, projection: 40, line: 22, impliedSide: "over", gameId: "g-big" }),
    pickRow({ player: "Amy Small", playerId: "amy", delta: 0.4, projection: 20.4, line: 20, impliedSide: "over", gameId: "g-a" }),
    pickRow({ player: "Ben Mid", playerId: "ben", delta: 1.1, projection: 22.1, line: 21, impliedSide: "over", gameId: "g-b" }),
    pickRow({ player: "Cara Under", playerId: "cara", delta: -0.6, projection: 11.4, line: 12, impliedSide: "under", gameId: "g-c" }),
    pickRow({ player: "Zed Huge", playerId: "zed", stat: "rebounds", delta: 9, projection: 14, line: 5, impliedSide: "over", gameId: "g-big" }),
  ];
  const mock = mockPicks(rows, 3);
  const names = mock.map((row) => row.playerName);
  assert.equal(names.includes("Zed Huge"), false);
  assert.deepEqual(names, ["Amy Small", "Ben Mid", "Cara Under"]);
  const biggest = highestDeltas(rows.map((row) => ({
    playerId: row.playerId,
    gameId: row.gameId,
    playerName: row.player,
    teamId: row.team,
    opponentId: row.opp,
    projection: row.projection,
    line: row.line,
  })), "", 3);
  assert.equal(biggest[0]?.playerName, "Zed Huge");
  assert.notDeepEqual(names, biggest.map((row) => row.playerName));
  assert.equal(mock.every((row) => !/\d/.test(row.why)), true);
  assert.equal(mock.every((row) => /not a recap/i.test(row.why)), true);
});

test("the prompt is a tool-using agent and does not dump the slate", () => {
  const prompt = pickPrompt(DATE);
  const tools = pickTools().map((tool) => tool.name);
  assert.deepEqual(tools, ["list_slate", "player_row", "carson_book", "game_card", "submit_picks"]);
  assert.match(prompt.system, /tool-using agent/);
  assert.match(prompt.system, /Carson's book is his actual saved bets/);
  assert.match(prompt.system, /Context, not weights, multipliers/);
  assert.match(prompt.system, /Do not auto-pick the biggest deltas/);
  assert.match(prompt.system, /Do not write a math brief/);
  assert.match(prompt.system, /You may disagree/);
  assert.match(prompt.system, /cites what you actually looked at/);
  assert.match(prompt.system, /Do not write a punchy aside after a dash/);
  assert.match(prompt.system, /running the show/);
  assert.match(prompt.system, /There is no usage, FGA, or defense field/);
  assert.match(prompt.system, /must not be the why/);
  assert.match(prompt.system, /Skip Out and Blocked/);
  assert.match(prompt.user, /Use tools to inspect, then submit_picks/);
  assert.doesNotMatch(prompt.user, /Amy Small|"last15Mpg"/);
  assert.doesNotMatch(prompt.system, /edge \*|delta \*|multiply the/i);
  assert.doesNotMatch(JSON.stringify(prompt), /test-key/);
});

test("a missing Anthropic key returns mock picks and does not fetch", async () => {
  const previous = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => {
    called = true;
    throw new Error("fetch should not run");
  };
  try {
    assert.equal(anthropicKey(), null);
    const result = await requestPicks([
      pickRow({ player: "Amy Small", playerId: "amy", gameId: "g-a" }),
      pickRow({ player: "Zed Huge", playerId: "zed", gameId: "g-z", delta: 20, projection: 40, line: 20 }),
    ], DATE);
    assert.equal(result.source, "mock");
    assert.match(result.message, /No Anthropic key/);
    assert.equal(called, false);
    assert.equal(result.picks[0]?.playerName, "Amy Small");
  } finally {
    globalThis.fetch = originalFetch;
    if (previous == null) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
  }
});

test("a configured key runs a tool loop then keeps only valid picks", withAnthropicEnv(async () => {
  const rows = [
    pickRow({ player: "Amy Small", playerId: "amy", gameId: "g-a" }),
    pickRow({ player: "Out Player", playerId: "out", gameId: "g-a", out: true, tags: ["Out"] }),
  ];
  const book = [{
    date: "2026-11-04",
    player: "Myles Turner",
    team: "MIL",
    stat: "points" as const,
    side: "under" as const,
    units: 2,
    line: 11.5,
    result: "loss" as const,
  }];
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const replies = [
    {
      content: [{ type: "tool_use", id: "1", name: "list_slate", input: {} }],
      stop_reason: "tool_use",
    },
    {
      content: [
        { type: "tool_use", id: "2", name: "player_row", input: { player_id: "amy", game_id: "g-a" } },
        { type: "tool_use", id: "3", name: "carson_book", input: {} },
        { type: "tool_use", id: "4", name: "game_card", input: { game_id: "g-a" } },
      ],
      stop_reason: "tool_use",
    },
    {
      content: [{
        type: "tool_use",
        id: "5",
        name: "submit_picks",
        input: {
          picks: [
            { player_id: "amy", game_id: "g-a", player_name: "Amy Small", stat: "points", side: "over", line: 20, units: 2, why: "I'd take Amy over the rest of this slate. You usually pass on this name." },
            { player_id: "amy", game_id: "g-a", player_name: "Amy Small", stat: "points", side: "over", line: 20, units: 2, why: "I'd take Amy here — this line is disrespectful." },
            { player_id: "out", game_id: "g-a", player_name: "Out Player", stat: "points", side: "over", line: 20, units: 2, why: "Skip me." },
            { player_id: "amy", game_id: "g-a", player_name: "Amy Small", stat: "points", side: "over", line: 99, units: 2, why: "Wrong line." },
          ],
        },
      }],
      stop_reason: "tool_use",
    },
  ];
  globalThis.fetch = async (input, init) => {
    const index = requests.length;
    requests.push({ url: String(input), init });
    return new Response(JSON.stringify(replies[index] ?? { content: [] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const result = await requestPicks(rows, DATE, book);
  assert.equal(result.source, "anthropic");
  assert.equal(requests.length, 3);
  assert.match(requests[0].url, /\/v1\/messages$/);
  const first = JSON.parse(String(requests[0].init?.body)) as { model: string; system: string; tools: { name: string }[]; messages: { content: string }[] };
  assert.equal(first.model, "claude-opus-4-5");
  assert.deepEqual(first.tools.map((tool) => tool.name), ["list_slate", "player_row", "carson_book", "game_card", "submit_picks"]);
  assert.match(first.system, /tool-using agent/);
  assert.doesNotMatch(first.messages[0]?.content ?? "", /"last15Mpg"|Myles Turner/);
  const second = JSON.parse(String(requests[1].init?.body)) as { messages: { role: string; content: unknown }[] };
  assert.match(JSON.stringify(second.messages), /list_slate/);
  const toolResults = JSON.stringify(second.messages.at(-1)?.content);
  assert.doesNotMatch(toolResults, /"last15Mpg":/);
  const third = JSON.parse(String(requests[2].init?.body)) as { messages: { role: string; content: unknown }[] };
  assert.match(JSON.stringify(third.messages), /player_row|carson_book|game_card/);
  assert.match(JSON.stringify(third.messages), /Myles Turner/);
  assert.deepEqual(result.picks.map((row) => row.playerName), ["Amy Small"]);
  assert.equal(result.picks[0]?.units, 2);
  assert.match(result.picks[0]?.why ?? "", /I'd take Amy/);
  assert.equal(JSON.stringify(result).includes("test-key"), false);
}));

test("an already saved bet is not rewritten by Accept", () => {
  const saved = pickRow({ existingUnits: 2 });
  assert.equal(pickAlreadySaved({
    playerId: saved.playerId,
    gameId: saved.gameId,
    playerName: saved.player,
    teamId: saved.team,
    opponentId: saved.opp,
    stat: saved.stat,
    side: "over",
    line: 20,
    units: 1,
    why: "x",
    boardSide: "over",
    existingUnits: 2,
  }), true);
  assert.match(today, /That bet is already saved/);
  assert.match(panel, /pick\.existingUnits != null && pick\.existingUnits > 0/);
});

test("a writeup that recaps the board row is dropped", () => {
  const turner = pickRow({
    player: "Myles Turner",
    playerId: "turner",
    projection: 16.5,
    line: 10.5,
    delta: 6,
    minutes: 28,
    last15Ppg: 8,
    last15Mpg: 26,
    impliedSide: "over",
  });
  assert.equal(restatesWriteup("16.5 vs 10.5, starting, 28 minutes, last-15 8 PPG.", turner), true);
  assert.equal(restatesWriteup("I'd fade the rest of this slate for Turner. You usually pass on this name.", turner), false);
  const accepted = acceptPicks([
    { player_id: "turner", game_id: "g1", player_name: "Myles Turner", stat: "points", side: "over", line: 10.5, units: 1, why: "16.5 vs 10.5, starting, 28 minutes, last-15 8 PPG." },
    { player_id: "turner", game_id: "g1", player_name: "Myles Turner", stat: "points", side: "over", line: 10.5, units: 2, why: "I'd fade the rest of this slate for Turner. You usually pass on this name." },
  ], [turner]);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0]?.units, 2);
  assert.match(accepted[0]?.why ?? "", /fade the rest/);
});

test("a punchy after-dash aside is dropped", () => {
  const nembhard = pickRow({ player: "Andrew Nembhard", playerId: "nembhard" });
  assert.equal(hypeWriteup("I'd take Nembhard here — this line is disrespectful."), true);
  assert.equal(hypeWriteup("Sneaky value on the over."), true);
  assert.equal(hypeWriteup("Nembhard's been running the show in Indiana."), true);
  assert.equal(hypeWriteup("Caruso's been more aggressive looking for his shot in OKC's system."), true);
  assert.equal(hypeWriteup("I'd take Nembhard here versus the rest of this slate. You usually fade this name."), false);
  const accepted = acceptPicks([
    { player_id: "nembhard", game_id: "g1", player_name: "Andrew Nembhard", stat: "points", side: "over", line: 20, units: 1, why: "I'd take Nembhard here — this line is disrespectful." },
    { player_id: "nembhard", game_id: "g1", player_name: "Andrew Nembhard", stat: "points", side: "over", line: 20, units: 2, why: "I'd take Nembhard here versus the rest of this slate. You usually fade this name." },
  ], [nembhard]);
  assert.equal(accepted.length, 1);
  assert.equal(accepted[0]?.units, 2);
  assert.doesNotMatch(accepted[0]?.why ?? "", /disrespectful/);
});

test("Carson's book is his saved bets, not weights", () => {
  const db = emptyDatabase();
  db.players = [
    { playerId: "turner", displayName: "Myles Turner", teamId: "MIL", position: "C", season: CURRENT_SEASON },
    { playerId: "book", displayName: "Devin Booker", teamId: "PHX", position: "SG", season: CURRENT_SEASON },
  ];
  db.games = [
    { gameId: "final", season: CURRENT_SEASON, gameDate: "2026-11-04", homeTeamId: "MIL", awayTeamId: "IND", status: "final" },
    { gameId: "later", season: CURRENT_SEASON, gameDate: DATE, homeTeamId: "PHX", awayTeamId: "LAL", status: "scheduled" },
  ];
  const saved = (playerId: string, gameId: string, date: string, projection: number, line: number, units: number, stat: "points" | "rebounds" = "points") => ({
    playerId,
    gameId,
    stat,
    slateDate: date,
    baseline: projection,
    projection,
    minutes: 30,
    adjustments: [] as const,
    flags: [] as string[],
    line,
    overOdds: null,
    underOdds: null,
    units,
    savedAt: "2026-11-05T18:00:00Z",
    sourcesUsed: ["sportsline"],
  });
  db.pregame = [
    saved("turner", "final", "2026-11-04", 12, 11.5, 2),
    saved("book", "later", DATE, 27, 25.5, 1.5),
    saved("book", "later", DATE, 27, 25.5, 0),
  ];
  db.actuals = [{
    playerId: "turner",
    gameId: "final",
    season: CURRENT_SEASON,
    dnp: false,
    points: 8,
    rebounds: 6,
    sourceTimestamp: "2026-11-05T04:00:00Z",
  }];
  const book = carsonBook(db);
  assert.deepEqual(book, [
    { date: DATE, player: "Devin Booker", team: "PHX", stat: "points", side: "over", units: 1.5, line: 25.5, result: "pending" },
    { date: "2026-11-04", player: "Myles Turner", team: "MIL", stat: "points", side: "over", units: 2, line: 11.5, result: "loss" },
  ]);
  assert.equal("projection" in book[0], false);
});

test("pick tools read the store and list_slate does not dump last-15", () => {
  const amy = pickRow({ player: "Amy Small", playerId: "amy", gameId: "g-a", last15Ppg: 18, minutes: 33, spread: -3.5, total: 226.5 });
  const out = pickRow({ player: "Out Player", playerId: "out", gameId: "g-a", out: true, tags: ["Out"] });
  const book = [{
    date: "2026-11-04",
    player: "Amy Small",
    team: "DAL",
    stat: "points" as const,
    side: "over" as const,
    units: 2,
    line: 20,
    result: "win" as const,
  }];
  const listed = runPickTool("list_slate", {}, { rows: [amy, out], book }) as Record<string, unknown>[];
  assert.deepEqual(listed.map((row) => row.player), ["Amy Small"]);
  assert.equal("last15Mpg" in listed[0], false);
  assert.equal("projection" in listed[0], false);
  assert.equal("minutes" in listed[0], false);
  const player = runPickTool("player_row", { player_id: "amy", game_id: "g-a" }, { rows: [amy, out], book }) as PickSlateRow[];
  assert.equal(player[0]?.last15Ppg, 18);
  assert.equal(player[0]?.minutes, 33);
  const game = runPickTool("game_card", { game_id: "g-a" }, { rows: [amy], book }) as { spread: number; total: number };
  assert.equal(game.spread, -3.5);
  assert.equal(game.total, 226.5);
  const saved = runPickTool("carson_book", {}, { rows: [amy], book });
  assert.deepEqual(saved, book);
});
