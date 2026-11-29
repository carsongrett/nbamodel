import { buildSlate } from "../../../lib/engine";
import { priorGames } from "../../../lib/homework";
import { fail, readJson, respond, todayOr } from "../../../lib/http";
import { carsonBook, hasSlateLines, requestPicks, slateRowsForPicks } from "../../../lib/picks";
import type { LineupTeam } from "../../../lib/sources/rotowire-lineups";
import { updateDatabase } from "../../../lib/store";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

function readLineups(value: unknown): LineupTeam[] | null {
  if (!Array.isArray(value)) return null;
  const teams: LineupTeam[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    if (typeof raw.teamId !== "string" || !raw.teamId) continue;
    if (!Array.isArray(raw.players)) continue;
    teams.push(item as LineupTeam);
  }
  return teams.length ? teams : null;
}

export async function POST(request: Request) {
  return respond(async () => {
    const body = await readJson(request);
    const date = todayOr(body.date);
    const lineups = readLineups(body.lineups);
    return updateDatabase(async (db) => {
      const slate = buildSlate(db, date);
      const logs = priorGames(db, date);
      const rows = slateRowsForPicks(slate, lineups, logs);
      if (!hasSlateLines(rows)) {
        return { result: fail("Load Projections and Lines first.") };
      }
      const result = await requestPicks(rows, date, carsonBook(db));
      return {
        result: {
          ok: true as const,
          source: result.source,
          picks: result.picks,
          message: result.message,
        },
      };
    });
  });
}
