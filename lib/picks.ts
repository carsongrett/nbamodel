import { edgeAndPick, gradeResult, idsEqual, type Actual, type Database, type PickSide, type SlateGame, type SlateView, type Stat } from "./engine";
import { lastFifteenMpg, lastFifteenPpg, type HomeworkLog } from "./homework";
import { normalizePersonName } from "./sources/names";
import { projectDir, projectEnvValue } from "./sources/env-file";
import { lineupPlayer, noteForPlayer, type LineupTeam } from "./sources/rotowire-lineups";

export const PICK_STATS = ["points", "rebounds", "points_rebounds"] as const;
export type PickStat = (typeof PICK_STATS)[number];

export type PickSlateRow = {
  playerId: string;
  gameId: string;
  player: string;
  team: string;
  opp: string;
  position: string;
  stat: PickStat;
  projection: number | null;
  line: number | null;
  overOdds: number | null;
  underOdds: number | null;
  impliedSide: PickSide | null;
  delta: number | null;
  last15Mpg: number | null;
  last15Ppg: number | null;
  minutes: number | null;
  spread: number | null;
  total: number | null;
  tip: string | null;
  tags: string[];
  blocked: boolean;
  out: boolean;
  existingUnits: number | null;
};

export type ProposedPick = {
  playerId: string;
  gameId: string;
  playerName: string;
  teamId: string;
  opponentId: string;
  stat: PickStat;
  side: "over" | "under";
  line: number;
  units: number;
  why: string;
  boardSide: PickSide | null;
  existingUnits: number | null;
};

export type PicksSource = "anthropic" | "mock";

export type PicksResult = {
  source: PicksSource;
  picks: ProposedPick[];
  message: string;
};

/** Carson's saved book. Context for the model, not weights. */
export type BookBet = {
  date: string;
  player: string;
  team: string;
  stat: Stat;
  side: "over" | "under" | null;
  units: number;
  line: number | null;
  result: "win" | "loss" | "push" | "pending" | "dnp" | null;
};

const OUT_TAGS = new Set(["Out", "Out for season"]);
const MAX_PICKS = 6;
const MAX_UNITS = 5;

function diskKeyAllowed(): boolean {
  return !process.env.NODE_TEST_CONTEXT && process.env.npm_lifecycle_event !== "test";
}

export function anthropicKey(): string | null {
  const fromProcess = process.env.ANTHROPIC_API_KEY?.trim();
  if (fromProcess) return fromProcess;
  if (!diskKeyAllowed()) return null;
  return projectEnvValue("ANTHROPIC_API_KEY", projectDir());
}

export function anthropicModel(): string {
  return process.env.ANTHROPIC_MODEL?.trim() || "claude-opus-4-5";
}

export function pickKey(row: { playerId: string; gameId: string; stat: string }): string {
  return `${row.playerId}|${row.gameId}|${row.stat}`;
}

function finite(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value);
}

function tagsFor(
  row: { playerName: string; teamId: string; flags: string[]; blockReason: string | null },
  lineups: readonly LineupTeam[] | null,
): { tags: string[]; out: boolean; blocked: boolean; position: string | null } {
  const tags: string[] = [];
  const blocked = Boolean(row.blockReason);
  if (blocked && row.blockReason) tags.push("Blocked");
  let out = false;
  let position: string | null = null;
  if (lineups) {
    const found = lineupPlayer([...lineups], row.teamId, row.playerName);
    position = found?.player.position || null;
    const note = noteForPlayer([...lineups], row.teamId, row.playerName);
    if (note) {
      for (const part of note.split(" · ")) {
        if (part && !tags.includes(part)) tags.push(part);
      }
    }
    if (found && found.player.injury && OUT_TAGS.has(found.player.injury)) out = true;
  }
  for (const flag of row.flags) {
    if (flag && !tags.includes(flag)) tags.push(flag);
  }
  return { tags, out, blocked, position };
}

/** Numbers and tags already on the slate. No invented news. Out and Blocked stay as tags. */
export function slateRowsForPicks(
  slate: SlateView,
  lineups: readonly LineupTeam[] | null,
  logs: readonly HomeworkLog[],
): PickSlateRow[] {
  const games = new Map((slate.games ?? []).map((game) => [game.gameId, game]));
  const rows: PickSlateRow[] = [];
  for (const row of slate.rows) {
    const game = games.get(row.gameId);
    const mpg = lastFifteenMpg(logs, row.playerName, row.teamId);
    const ppg = lastFifteenPpg(logs, row.playerName, row.teamId);
    for (const stat of PICK_STATS) {
      const cell = row.stats[stat];
      const marked = tagsFor({
        playerName: row.playerName,
        teamId: row.teamId,
        flags: cell.flags,
        blockReason: cell.blockReason,
      }, lineups);
      rows.push({
        playerId: row.playerId,
        gameId: row.gameId,
        player: row.playerName,
        team: row.teamId,
        opp: row.opponentId,
        position: marked.position || row.position,
        stat,
        projection: finite(cell.projection) ? cell.projection : null,
        line: finite(cell.line) ? cell.line : null,
        overOdds: finite(cell.overOdds) ? cell.overOdds : null,
        underOdds: finite(cell.underOdds) ? cell.underOdds : null,
        impliedSide: edgeAndPick(cell.projection, cell.line).pick,
        delta: finite(cell.edge) ? cell.edge : null,
        last15Mpg: mpg,
        last15Ppg: ppg,
        minutes: finite(row.minutesUsed) ? row.minutesUsed : null,
        spread: finite(game?.spread) ? game.spread : null,
        total: finite(game?.total) ? game.total : null,
        tip: gameTip(game),
        tags: marked.tags,
        blocked: marked.blocked,
        out: marked.out,
        existingUnits: finite(cell.units) && cell.units > 0 ? cell.units : null,
      });
    }
  }
  return rows;
}

function gameTip(game: SlateGame | undefined): string | null {
  if (!game) return null;
  return game.tipLabel ?? game.tipAt ?? null;
}

export function rowEligible(row: PickSlateRow): boolean {
  if (row.out || row.blocked) return false;
  if (!finite(row.projection) || !finite(row.line)) return false;
  if (row.impliedSide !== "over" && row.impliedSide !== "under") return false;
  return true;
}

function bookActual(actual: Actual | null, stat: Stat): number | null {
  if (!actual || actual.dnp) return null;
  if (stat === "points") return actual.points;
  if (stat === "rebounds") return actual.rebounds;
  if (actual.points == null || actual.rebounds == null) return null;
  return actual.points + actual.rebounds;
}

function bookResult(grade: string): BookBet["result"] {
  if (grade === "win" || grade === "loss" || grade === "push" || grade === "dnp") return grade;
  if (grade === "unresolved") return "pending";
  return null;
}

/** Recent saved bets from the store. Empty when he has not saved any. */
export function carsonBook(db: Database, limit = 40): BookBet[] {
  const listed: BookBet[] = [];
  for (const row of db.pregame) {
    const units = row.units;
    if (units == null || !(units > 0)) continue;
    const player = db.players.find((item) => idsEqual(item.playerId, row.playerId));
    const game = db.games.find((item) => idsEqual(item.gameId, row.gameId));
    const actual = db.actuals.find((item) => idsEqual(item.playerId, row.playerId) && idsEqual(item.gameId, row.gameId)) ?? null;
    const graded = gradeResult({
      projection: row.projection,
      line: row.line,
      actual: bookActual(actual, row.stat),
      dnp: actual?.dnp ?? false,
      gameFinal: game?.status === "final",
    });
    const side = edgeAndPick(row.projection, row.line).pick;
    listed.push({
      date: row.slateDate,
      player: player?.displayName ?? row.playerId,
      team: player?.teamId ?? "",
      stat: row.stat,
      side: side === "over" || side === "under" ? side : null,
      units,
      line: finite(row.line) ? row.line : null,
      result: bookResult(graded.grade),
    });
  }
  listed.sort((a, b) => b.date.localeCompare(a.date) || a.player.localeCompare(b.player) || a.stat.localeCompare(b.stat));
  return listed.slice(0, limit);
}

const MAX_AGENT_ROUNDS = 4;
const AGENT_TURN_MS = 20000;

export const PICK_TOOL_NAMES = ["list_slate", "player_row", "carson_book", "game_card", "submit_picks"] as const;

export type PickToolContext = {
  rows: readonly PickSlateRow[];
  book: readonly BookBet[];
};

function compactSlateRow(row: PickSlateRow) {
  return {
    playerId: row.playerId,
    gameId: row.gameId,
    player: row.player,
    team: row.team,
    opp: row.opp,
    position: row.position,
    stat: row.stat,
    impliedSide: row.impliedSide,
    tags: row.tags,
    existingUnits: row.existingUnits,
  };
}

export function pickTools(): { name: string; description: string; input_schema: Record<string, unknown> }[] {
  return [
    {
      name: "list_slate",
      description: "Eligible player-stat rows on tonight's slate: names, teams, tags, implied side. Not ranked by delta. Does not include projection, line, minutes, last-15, spread, or total. Call player_row and game_card for those.",
      input_schema: { type: "object", properties: {}, additionalProperties: false },
    },
    {
      name: "player_row",
      description: "One player's board numbers for this game: projection, line, delta, minutes, last-15 mpg/ppg, odds, tags. No usage, FGA, or defense unless those fields exist, and they do not.",
      input_schema: {
        type: "object",
        properties: {
          player_id: { type: "string" },
          game_id: { type: "string" },
          player_name: { type: "string" },
        },
        additionalProperties: false,
      },
    },
    {
      name: "carson_book",
      description: "Carson's saved bets: stats, over vs under, units, players, teams, lines, results if graded. Context, not weights. Optional player_name filter.",
      input_schema: {
        type: "object",
        properties: { player_name: { type: "string" } },
        additionalProperties: false,
      },
    },
    {
      name: "game_card",
      description: "One game's spread, total, tip, and lineup tags already on the board. No invented matchup color.",
      input_schema: {
        type: "object",
        properties: { game_id: { type: "string" } },
        required: ["game_id"],
        additionalProperties: false,
      },
    },
    {
      name: "submit_picks",
      description: "Finish. 3 to 6 favorites. why must cite tools you actually called. Not a recap of projection vs line, minutes, or last-15. Not hype.",
      input_schema: {
        type: "object",
        properties: {
          picks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                player_id: { type: "string" },
                game_id: { type: "string" },
                player_name: { type: "string" },
                stat: { type: "string", enum: ["points", "rebounds", "points_rebounds"] },
                side: { type: "string", enum: ["over", "under"] },
                line: { type: "number" },
                units: { type: "number" },
                why: { type: "string" },
              },
              required: ["stat", "side", "units", "why"],
            },
          },
        },
        required: ["picks"],
        additionalProperties: false,
      },
    },
  ];
}

export function runPickTool(name: string, input: Record<string, unknown>, ctx: PickToolContext): unknown {
  if (name === "list_slate") {
    return ctx.rows.filter(rowEligible).map(compactSlateRow);
  }
  if (name === "player_row") {
    const playerId = typeof input.player_id === "string" ? input.player_id : "";
    const gameId = typeof input.game_id === "string" ? input.game_id : "";
    const nameKey = typeof input.player_name === "string" ? normalizePersonName(input.player_name) : "";
    let matches = ctx.rows.filter((row) => {
      if (playerId && row.playerId !== playerId) return false;
      if (gameId && row.gameId !== gameId) return false;
      if (nameKey && normalizePersonName(row.player) !== nameKey) return false;
      return Boolean(playerId || nameKey);
    });
    const playerIds = [...new Set(matches.map((row) => row.playerId))];
    if (playerIds.length !== 1) return { error: "Need one player. Pass player_id and game_id from list_slate." };
    if (!gameId) {
      const games = [...new Set(matches.map((row) => row.gameId))];
      if (games.length !== 1) return { error: "Need game_id for this player." };
      matches = matches.filter((row) => row.gameId === games[0]);
    }
    return matches;
  }
  if (name === "carson_book") {
    const nameKey = typeof input.player_name === "string" ? normalizePersonName(input.player_name) : "";
    if (!nameKey) return ctx.book;
    return ctx.book.filter((bet) => normalizePersonName(bet.player) === nameKey);
  }
  if (name === "game_card") {
    const gameId = typeof input.game_id === "string" ? input.game_id : "";
    const inGame = ctx.rows.filter((row) => row.gameId === gameId);
    if (inGame.length === 0) return { error: "No game with that id." };
    const first = inGame[0];
    const tags = [...new Set(inGame.flatMap((row) => row.tags))];
    return {
      gameId,
      teams: [...new Set(inGame.flatMap((row) => [row.team, row.opp]))],
      spread: first.spread,
      total: first.total,
      tip: first.tip,
      tags,
    };
  }
  if (name === "submit_picks") {
    return { ok: true };
  }
  return { error: `Unknown tool ${name}.` };
}

export function pickPrompt(date: string): { system: string; user: string } {
  const system = [
    "You are a tool-using agent picking NBA player-prop unit bets.",
    "Think. Inspect with tools. Compare. Then submit_picks. Do not invent a sentence without looking.",
    "Tools read the store only: list_slate, player_row, carson_book, game_card. There is no usage, FGA, or defense field. Do not invent news, injuries, quotes, numbers, or role/matchup color that a tool did not return.",
    "Carson's book is his actual saved bets. That is how you know him. Context, not weights, multipliers, or a ranking script.",
    "Do not auto-pick the biggest deltas. Do not write a math brief. Name your own favorites. You may disagree with how he usually bets.",
    "The why is one short take that cites what you actually looked at: a player_row, a game_card, or his book. Why this one versus the rest of the slate.",
    "Do not write a punchy aside after a dash. Do not use hype such as disrespectful, sneaky value, books haven't caught up, running it back, running the show, or more aggressive in a system.",
    "Do not restate the projection, line, delta, minutes, last-15, spread, or total as the writeup. Those numbers stay in the row. They must not be the why.",
    "Skip Out and Blocked. Use the slate line. Units a positive number, at most 5. Submit 3 to 6 picks, or [] if nothing qualifies.",
  ].join(" ");
  const user = `Slate date ${date}. Use tools to inspect, then submit_picks.`;
  return { system, user };
}

function stripFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  return (fenced ? fenced[1] : trimmed).trim();
}

function responseText(body: unknown): string {
  if (!body || typeof body !== "object") return "";
  const record = body as { content?: unknown };
  if (typeof record.content === "string") return record.content;
  if (!Array.isArray(record.content)) return "";
  const chunks: string[] = [];
  for (const part of record.content) {
    if (!part || typeof part !== "object") continue;
    const text = (part as { text?: unknown }).text;
    if (typeof text === "string") chunks.push(text);
  }
  return chunks.join("\n");
}

function whyText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.replace(/\s+/g, " ").trim();
  if (!trimmed || !/[A-Za-z]/.test(trimmed)) return null;
  return trimmed.length > 280 ? `${trimmed.slice(0, 277).trimEnd()}…` : trimmed;
}

function numToken(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function mentionsNum(text: string, value: number): boolean {
  const token = escapeRegExp(numToken(value));
  return new RegExp(`(?<![0-9.])${token}(?![0-9])`).test(text);
}

/** True when the why recaps board numbers Carson can already see. */
export function restatesWriteup(text: string, row: PickSlateRow): boolean {
  if (finite(row.projection) && finite(row.line) && mentionsNum(text, row.projection) && mentionsNum(text, row.line)) return true;
  if (finite(row.line) && mentionsNum(text, row.line) && /\blines?\b/i.test(text)) return true;
  if (finite(row.projection) && mentionsNum(text, row.projection) && /\bproj(ection)?s?\b/i.test(text)) return true;
  if (finite(row.delta) && Math.abs(row.delta) >= 0.05) {
    const delta = escapeRegExp(numToken(Math.abs(row.delta)));
    if (new RegExp(`[+\\-−]\\s*${delta}\\b`).test(text)) return true;
    if (mentionsNum(text, row.delta) && /\bdeltas?\b/i.test(text)) return true;
  }
  if (finite(row.minutes) && mentionsNum(text, row.minutes) && /\bminutes?\b|\bmins?\b/i.test(text)) return true;
  if (finite(row.last15Mpg) && mentionsNum(text, row.last15Mpg) && /\bmpg\b|last[- ]?15/i.test(text)) return true;
  if (finite(row.last15Ppg) && mentionsNum(text, row.last15Ppg) && /\bppg\b|last[- ]?15/i.test(text)) return true;
  if (finite(row.spread) && mentionsNum(text, Math.abs(row.spread)) && /\bspread\b/i.test(text)) return true;
  if (finite(row.total) && mentionsNum(text, row.total) && /\btotals?\b/i.test(text)) return true;
  return false;
}

const HYPE = /\bdisrespectful\b|\bsneaky value\b|books haven['’]t caught up|\brunning it back\b|\brunning the show\b|\bmore aggressive\b|\bin the system\b|\bin \w+'s system\b/i;

/** True when the why is a punchy aside or hype instead of a grounded take. */
export function hypeWriteup(text: string): boolean {
  if (HYPE.test(text)) return true;
  if (/[—–]/.test(text)) return true;
  if (/\s-\s/.test(text)) return true;
  return false;
}

function unitsValue(value: unknown): number | null {
  const units = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(units) || units <= 0 || units > MAX_UNITS) return null;
  return Math.round(units * 100) / 100;
}

function sameLine(left: number, right: number): boolean {
  return Math.abs(left - right) < 0.05;
}

export function acceptPicks(payload: unknown, rows: readonly PickSlateRow[]): ProposedPick[] {
  const list = Array.isArray(payload) ? payload : [];
  const byKey = new Map(rows.map((row) => [pickKey(row), row]));
  const kept: ProposedPick[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (kept.length >= MAX_PICKS) break;
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const stat = raw.stat;
    if (stat !== "points" && stat !== "rebounds" && stat !== "points_rebounds") continue;
    const side = raw.side === "over" || raw.side === "under" ? raw.side : null;
    if (!side) continue;
    const units = unitsValue(raw.units);
    const why = whyText(raw.why);
    if (units == null || !why) continue;
    let row: PickSlateRow | undefined;
    const playerId = typeof raw.player_id === "string" ? raw.player_id : "";
    const gameId = typeof raw.game_id === "string" ? raw.game_id : "";
    if (playerId && gameId) row = byKey.get(pickKey({ playerId, gameId, stat }));
    if (!row) {
      const name = typeof raw.player_name === "string" ? normalizePersonName(raw.player_name) : "";
      const team = typeof raw.team === "string" ? raw.team.trim().toUpperCase() : "";
      const matches = rows.filter((candidate) =>
        candidate.stat === stat
        && normalizePersonName(candidate.player) === name
        && (!team || candidate.team === team),
      );
      if (matches.length !== 1) continue;
      row = matches[0];
    }
    if (!rowEligible(row)) continue;
    if (restatesWriteup(why, row)) continue;
    if (hypeWriteup(why)) continue;
    if (!finite(row.line) || (typeof raw.line === "number" && Number.isFinite(raw.line) && !sameLine(raw.line, row.line))) continue;
    const key = pickKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push({
      playerId: row.playerId,
      gameId: row.gameId,
      playerName: row.player,
      teamId: row.team,
      opponentId: row.opp,
      stat: row.stat,
      side,
      line: row.line,
      units,
      why,
      boardSide: row.impliedSide,
      existingUnits: row.existingUnits,
    });
  }
  return kept;
}

/** Stable favorites that are not ranked by delta. Used when no Anthropic key is set. */
export function mockPicks(rows: readonly PickSlateRow[], limit = 4): ProposedPick[] {
  const eligible = rows.filter(rowEligible);
  if (eligible.length === 0) return [];
  const sorted = [...eligible].sort((a, b) =>
    a.player.localeCompare(b.player) || a.stat.localeCompare(b.stat) || a.playerId.localeCompare(b.playerId),
  );
  const picked: PickSlateRow[] = [];
  const usedGames = new Set<string>();
  for (const row of sorted) {
    if (picked.length >= limit) break;
    if (usedGames.has(row.gameId)) continue;
    usedGames.add(row.gameId);
    picked.push(row);
  }
  for (const row of sorted) {
    if (picked.length >= limit) break;
    if (picked.some((item) => pickKey(item) === pickKey(row) || item.playerId === row.playerId)) continue;
    picked.push(row);
  }
  for (const row of sorted) {
    if (picked.length >= limit) break;
    if (picked.some((item) => pickKey(item) === pickKey(row))) continue;
    picked.push(row);
  }
  return picked.map((row) => ({
    playerId: row.playerId,
    gameId: row.gameId,
    playerName: row.player,
    teamId: row.team,
    opponentId: row.opp,
    stat: row.stat,
    side: row.impliedSide === "under" ? "under" : "over",
    line: row.line as number,
    units: 1,
    why: mockWhy(row),
    boardSide: row.impliedSide,
    existingUnits: row.existingUnits,
  }));
}

function mockWhy(_row: PickSlateRow): string {
  return "Mock take for local use. Not a recap of the board numbers.";
}

function anthropicUrl(): string {
  return (process.env.ANTHROPIC_API_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "") + "/v1/messages";
}

type ToolUse = { id: string; name: string; input: Record<string, unknown> };

function toolUses(body: unknown): ToolUse[] {
  if (!body || typeof body !== "object") return [];
  const content = (body as { content?: unknown }).content;
  if (!Array.isArray(content)) return [];
  const used: ToolUse[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const item = part as { type?: unknown; id?: unknown; name?: unknown; input?: unknown };
    if (item.type !== "tool_use" || typeof item.id !== "string" || typeof item.name !== "string") continue;
    const input = item.input && typeof item.input === "object" && !Array.isArray(item.input)
      ? item.input as Record<string, unknown>
      : {};
    used.push({ id: item.id, name: item.name, input });
  }
  return used;
}

function assistantContent(body: unknown): unknown {
  if (!body || typeof body !== "object") return [];
  const content = (body as { content?: unknown }).content;
  return Array.isArray(content) ? content : [];
}

async function anthropicTurn(
  key: string,
  prompt: { system: string; user: string },
  messages: unknown[],
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(anthropicUrl(), {
      method: "POST",
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: anthropicModel(),
        max_tokens: 2048,
        system: prompt.system,
        tools: pickTools(),
        messages,
      }),
      signal: AbortSignal.timeout(AGENT_TURN_MS),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Anthropic request failed.";
    throw new Error(`Anthropic request failed: ${detail}`);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = body && typeof body === "object" && "error" in body
      ? JSON.stringify((body as { error: unknown }).error)
      : response.statusText;
    throw new Error(`Anthropic returned ${response.status}: ${detail}`);
  }
  return body;
}

function parseSubmitted(input: Record<string, unknown>): unknown {
  return Array.isArray(input.picks) ? input.picks : [];
}

export async function requestPicks(rows: readonly PickSlateRow[], date: string, book: readonly BookBet[] = []): Promise<PicksResult> {
  const key = anthropicKey();
  if (!key) {
    return {
      source: "mock",
      picks: mockPicks(rows),
      message: "No Anthropic key. Mock picks only. Accept a pick to save it.",
    };
  }
  const prompt = pickPrompt(date);
  const ctx: PickToolContext = { rows, book };
  const messages: unknown[] = [{ role: "user", content: prompt.user }];
  let submitted: unknown = null;
  for (let round = 0; round < MAX_AGENT_ROUNDS; round += 1) {
    const body = await anthropicTurn(key, prompt, messages);
    const used = toolUses(body);
    if (used.length === 0) {
      try {
        submitted = JSON.parse(stripFence(responseText(body)));
      } catch {
        submitted = null;
      }
      break;
    }
    const results: { type: "tool_result"; tool_use_id: string; content: string }[] = [];
    for (const use of used) {
      if (use.name === "submit_picks") submitted = parseSubmitted(use.input);
      results.push({
        type: "tool_result",
        tool_use_id: use.id,
        content: JSON.stringify(runPickTool(use.name, use.input, ctx)),
      });
    }
    messages.push({ role: "assistant", content: assistantContent(body) });
    messages.push({ role: "user", content: results });
    if (submitted != null) break;
  }
  if (submitted == null) {
    throw new Error("The pick agent did not submit picks.");
  }
  return {
    source: "anthropic",
    picks: acceptPicks(submitted, rows),
    message: "Claude Opus agent picks. Accept a pick to save it.",
  };
}

export function hasSlateLines(rows: readonly PickSlateRow[]): boolean {
  return rows.some((row) => finite(row.projection) && finite(row.line));
}

export function pickAlreadySaved(pick: ProposedPick): boolean {
  return finite(pick.existingUnits) && pick.existingUnits > 0;
}
