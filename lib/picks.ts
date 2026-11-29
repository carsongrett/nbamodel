import { edgeAndPick, type PickSide, type SlateGame, type SlateView } from "./engine";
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

export function pickPrompt(date: string, rows: readonly PickSlateRow[]): { system: string; user: string } {
  const system = [
    "You pick NBA player-prop unit bets from a structured slate.",
    "Carson looks at last-15 minutes and points, SportsLine minutes as published, lineup tags, spread, total, and injury notes. He often sizes 1 to 3 units. That is background, not a script.",
    "Do not turn those habits into multipliers, weights, or a ranking formula.",
    "Do not auto-pick the biggest deltas.",
    "Name your own favorite unit bets. You may disagree with how Carson usually bets.",
    "Use only the numbers and tags in this slate. Do not invent news, injuries, quotes, or numbers.",
    "Skip every row tagged Out or Blocked. Do not bet those.",
    "Return a small set, 3 to 6 picks. Each pick needs player_id, game_id, player_name, stat (points, rebounds, or points_rebounds), side (over or under), line, units, and why (one or two short sentences from the slate data).",
    "Use the slate line. Suggested units must be a positive number, at most 5.",
    "Return a JSON array and nothing else. If nothing qualifies, return [].",
  ].join(" ");
  const user = `Slate date ${date}. Rows:\n${JSON.stringify(rows)}`;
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

function mockWhy(row: PickSlateRow): string {
  const minutes = finite(row.minutes) ? ` SportsLine minutes ${row.minutes}.` : "";
  const recent = finite(row.last15Mpg) || finite(row.last15Ppg)
    ? ` Last 15 ${[finite(row.last15Mpg) ? `${row.last15Mpg} mpg` : null, finite(row.last15Ppg) ? `${row.last15Ppg} ppg` : null].filter(Boolean).join(", ")}.`
    : "";
  return `Mock pick from the loaded slate, not ranked by delta.${minutes}${recent}`.trim();
}

function anthropicUrl(): string {
  return (process.env.ANTHROPIC_API_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "") + "/v1/messages";
}

export async function requestPicks(rows: readonly PickSlateRow[], date: string): Promise<PicksResult> {
  const key = anthropicKey();
  if (!key) {
    return {
      source: "mock",
      picks: mockPicks(rows),
      message: "No Anthropic key. Mock picks only. Accept a pick to save it.",
    };
  }
  const prompt = pickPrompt(date, rows);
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
        max_tokens: 4096,
        system: prompt.system,
        messages: [{ role: "user", content: prompt.user }],
      }),
      signal: AbortSignal.timeout(90000),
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
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripFence(responseText(body)));
  } catch {
    throw new Error("Anthropic did not return a JSON list of picks.");
  }
  return {
    source: "anthropic",
    picks: acceptPicks(parsed, rows),
    message: "Claude Opus picks. Accept a pick to save it.",
  };
}

export function hasSlateLines(rows: readonly PickSlateRow[]): boolean {
  return rows.some((row) => finite(row.projection) && finite(row.line));
}

export function pickAlreadySaved(pick: ProposedPick): boolean {
  return finite(pick.existingUnits) && pick.existingUnits > 0;
}
