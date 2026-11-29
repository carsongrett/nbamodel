"use client";

import { useEffect, useMemo, useState } from "react";
import type { Settings, SlateGame, SlateView, Stat } from "../lib/engine";
import { formatStake } from "../lib/bets";
import { highestDeltas } from "../lib/highest-deltas";
import { candidatesFromSlate, homeworkRows, type HomeworkLog } from "../lib/homework";
import { lineupPlayer, noteForPlayer, type LineupTeam } from "../lib/sources/rotowire-lineups";
import { clockInstant, runClock } from "../lib/updated";
import type { ProposedPick } from "../lib/picks";
import AboutDesk from "./AboutDesk";
import DeskNav from "./DeskNav";
import HomeworkPanel, { LineupBreakout } from "./HomeworkPanel";
import PicksPanel from "./PicksPanel";
import Trace from "./Trace";

type Board = SlateView & { priorGames?: HomeworkLog[] };

type Payload = {
  ok?: boolean;
  error?: string;
  message?: string;
  messages?: { level: "error" | "info"; playerId: string | null; message: string }[];
  slate?: Board;
  import?: { errors: { row: number; message: string }[]; warnings: string[] } | null;
};

const STATS: { id: Stat; label: string }[] = [
  { id: "points", label: "Points" },
  { id: "rebounds", label: "Rebounds" },
  { id: "points_rebounds", label: "Points + rebounds" },
];

function scaleText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function shiftText(gap: number, strength: number): string {
  const shift = gap / strength;
  const shown = `${shift > 0 ? "+" : ""}${shift.toFixed(2)}`;
  return `${gap.toFixed(2)} / ${scaleText(strength)} = ${shown}. The projection and the edge versus the line both move by ${shown}.`;
}

const SETTING_FIELDS: { key: keyof Settings; label: string; min: number; max: number; step: number; example: (value: number) => string }[] = [
  { key: "dvpPointsStrength", label: "DvP points", min: 1, max: 15, step: 0.5, example: (value) => `Defense is 1.00 points above average. ${shiftText(1, value)}` },
  { key: "dvpReboundsStrength", label: "DvP rebounds", min: 1, max: 15, step: 0.5, example: (value) => `Defense is 1.00 rebounds above average. ${shiftText(1, value)}` },
  { key: "pacePointsStrength", label: "Pace points", min: 1, max: 15, step: 0.5, example: (value) => `Opponent pace is 7.50 possessions above the league. ${shiftText(7.5, value)}` },
  { key: "paceReboundsStrength", label: "Pace rebounds", min: 1, max: 15, step: 0.5, example: (value) => `Opponent pace is 7.50 possessions above the league. ${shiftText(7.5, value)}` },
  { key: "recentPointsStrength", label: "Recent points", min: 1, max: 15, step: 0.5, example: (value) => `Last 15 is 3.00 points above the baseline. ${shiftText(3, value)}` },
  { key: "recentReboundsStrength", label: "Recent rebounds", min: 1, max: 15, step: 0.5, example: (value) => `Last 15 is 1.00 rebound above the baseline. ${shiftText(1, value)}` },
  { key: "minutesPointsStrength", label: "Minutes points", min: 1, max: 15, step: 0.5, example: (value) => `The minutes share is 1.50 above the baseline. ${shiftText(1.5, value)}` },
  { key: "minutesReboundsStrength", label: "Minutes rebounds", min: 1, max: 15, step: 0.5, example: (value) => `Rebounds per minute are 1.00 above the baseline. ${shiftText(1, value)}` },
  { key: "oppReboundsStrength", label: "Opponent rebounds", min: 1, max: 15, step: 0.5, example: (value) => `Opponent allows 1.00 more rebound than the league blend. ${shiftText(1, value)}` },
  { key: "minRecentGames", label: "Minimum recent games", min: 1, max: 15, step: 1, example: (value) => `This player has 4 recent games. At ${scaleText(value)}, last 15 ${value <= 4 ? "counts" : "is skipped"}.` },
  { key: "minRateGames", label: "Minimum rate-sample games", min: 1, max: 15, step: 1, example: (value) => `This player has 10 games of usage. At ${scaleText(value)}, the rate ${value <= 10 ? "counts" : "is skipped"}.` },
];

function settingsForSliders(settings: Settings): Settings {
  const next = { ...settings };
  for (const field of SETTING_FIELDS) {
    // This slider already capped below 30. A higher saved count still extends its track.
    if (field.key === "minRecentGames") continue;
    if (next[field.key] > field.max) next[field.key] = field.max;
  }
  return next;
}

function slateLabel(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${iso}T12:00:00Z`));
}

function fmt(value: number | null | undefined, digits = 2): string {
  if (value == null || Number.isNaN(value)) return "—";
  return value.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function odds(value: number | null): string {
  if (value == null) return "—";
  return value > 0 ? `+${value}` : String(value);
}

function deltaStyle(edge: number | null): { background: string } | undefined {
  if (edge == null || Math.abs(edge) < 0.05) return undefined;
  const amount = Math.min(Math.abs(edge) / 4, 1);
  const alpha = (0.14 + amount * 0.46).toFixed(2);
  const color = edge > 0 ? `rgba(22, 101, 52, ${alpha})` : `rgba(159, 18, 57, ${alpha})`;
  return { background: color };
}

function numberText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function gameOdds(game: SlateGame): string {
  const parts: string[] = [];
  if (game.spread != null) {
    const sign = game.spread > 0 ? "+" : game.spread < 0 ? "−" : "";
    parts.push(`${game.homeTeamId} ${sign}${numberText(Math.abs(game.spread))}`);
  }
  if (game.total != null) parts.push(`Total ${numberText(game.total)}`);
  return parts.length ? parts.join(" · ") : "Spread and total not loaded";
}

const INJURY_LABELS = new Set(["Questionable", "Probable", "Doubtful", "Out", "Out for season"]);

function NoteParts({ note }: { note: string }) {
  const parts = note.split(" · ");
  return parts.map((part, index) => {
    const word = INJURY_LABELS.has(part) ? <span className="lineup-injury">{part}</span> : part;
    return <span key={`${index}-${part}`}>{index > 0 ? " · " : null}{word}</span>;
  });
}

function LineupNote({ note }: { note: string }) {
  return <span className="lineup-note"><NoteParts note={note} /></span>;
}

function GamePlayerName({ name, note, position }: { name: string; note: string | null; position: string | null }) {
  if (note && position) {
    return (
      <div className="player">
        {name}
        <span className="lineup-note with-position"> · {position} · <NoteParts note={note} /></span>
      </div>
    );
  }
  return (
    <div className="player">
      {name}
      {note ? <LineupNote note={note} /> : null}
    </div>
  );
}

function saveLabel(line: number | null, source: string): string {
  if (line == null) return "Preview";
  return source === "saved" ? "Saved pregame" : "Preview";
}

function byProjectedPoints(
  a: { playerName: string; stats: { points: { projection: number | null } } },
  b: { playerName: string; stats: { points: { projection: number | null } } },
): number {
  const left = a.stats.points.projection;
  const right = b.stats.points.projection;
  if (left == null && right == null) return a.playerName.localeCompare(b.playerName);
  if (left == null) return 1;
  if (right == null) return -1;
  return right - left || a.playerName.localeCompare(b.playerName);
}

export default function Dashboard({
  initialDate,
  authConfigured,
  initialProjectionsAt = null,
  initialLinesAt = null,
}: {
  initialDate: string;
  authConfigured: boolean;
  initialProjectionsAt?: string | null;
  initialLinesAt?: string | null;
}) {
  const date = initialDate;
  const [stat, setStat] = useState<Stat>("points");
  const [teamId, setTeamId] = useState("");
  const [payload, setPayload] = useState<Payload | null>(null);
  const [running, setRunning] = useState<"Projections" | "Lines" | null>(null);
  const [projectionsAt, setProjectionsAt] = useState<Date | null>(clockInstant(initialProjectionsAt));
  const [linesAt, setLinesAt] = useState<Date | null>(clockInstant(initialLinesAt));
  const [fault, setFault] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [lineupTeams, setLineupTeams] = useState<LineupTeam[] | null>(null);
  const [gameLineupId, setGameLineupId] = useState<string | null>(null);
  const [pendingRun, setPendingRun] = useState<{ label: string; url: string; pending: string } | null>(null);
  const [proposedPicks, setProposedPicks] = useState<ProposedPick[] | null>(null);
  const [picksMessage, setPicksMessage] = useState<string | null>(null);
  const [savedPickKeys, setSavedPickKeys] = useState<string[]>([]);

  useEffect(() => {
    if (window.location.hash === "#about") setAboutOpen(true);
  }, []);

  useEffect(() => {
    let cancel = false;
    void (async () => {
      const response = await fetch(`/api/slate?date=${initialDate}`, { cache: "no-store" });
      const body = (await response.json()) as Payload;
      if (cancel) return;
      setPayload(body);
      if (body.slate) {
        const slate = body.slate;
        setSettings(settingsForSliders(slate.settings));
        setProjectionsAt((current) => current ?? clockInstant(slate.projectionsAt));
        setLinesAt((current) => current ?? clockInstant(slate.linesAt));
      }
      if (!response.ok) {
        setFault(body.error || "The slate could not be loaded.");
        return;
      }
      setFault(null);
    })();
    return () => {
      cancel = true;
    };
  }, [initialDate]);

  async function post(url: string, body: Record<string, unknown>, pending: string, method: "POST" | "PUT" = "POST") {
    const runName = url === "/api/projections" ? "Projections" : url === "/api/consensus" ? "Lines" : null;
    void pending;
    setBusy(true);
    if (runName) setRunning(runName);
    try {
      const response = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, ...body }),
      });
      const text = await response.text();
      let payloadBody: Payload;
      try {
        payloadBody = text ? JSON.parse(text) as Payload : {};
      } catch {
        setFault(response.ok ? "The update did not return a result." : `Request failed (${response.status}).`);
        return;
      }
      if (payloadBody.slate) {
        setPayload(payloadBody);
        setSettings(settingsForSliders(payloadBody.slate.settings));
      }
      if (!response.ok || payloadBody.ok === false) {
        setFault(payloadBody.error || payloadBody.message || `Request failed (${response.status}).`);
      } else {
        setFault(null);
        if (runName === "Projections") setProjectionsAt(new Date());
        if (runName === "Lines") setLinesAt(new Date());
      }
      if (!payloadBody.slate && payloadBody.error) setPayload((current) => ({ ...current, ...payloadBody }));
    } finally {
      setBusy(false);
      if (runName) setRunning(null);
    }
  }

  function put(url: string, body: Record<string, unknown>, pending: string) {
    return post(url, body, pending, "PUT");
  }

  function askToRun(label: string, url: string, pending: string) {
    setPendingRun({ label, url, pending });
  }

  async function selectPicks() {
    setBusy(true);
    try {
      const response = await fetch("/api/picks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, lineups: lineupTeams }),
      });
      const text = await response.text();
      let body: { ok?: boolean; error?: string; message?: string; picks?: ProposedPick[] };
      try {
        body = text ? JSON.parse(text) as { ok?: boolean; error?: string; message?: string; picks?: ProposedPick[] } : {};
      } catch {
        setFault(response.ok ? "Select picks did not return a result." : `Request failed (${response.status}).`);
        return;
      }
      if (!response.ok || body.ok === false) {
        setFault(body.error || body.message || "Select picks failed.");
        return;
      }
      setProposedPicks(body.picks ?? []);
      setPicksMessage(body.message ?? null);
      setSavedPickKeys([]);
      setFault(null);
    } finally {
      setBusy(false);
    }
  }

  async function acceptPick(pick: ProposedPick) {
    const source = payload?.slate?.rows.find((row) => row.playerId === pick.playerId && row.gameId === pick.gameId);
    const current = source?.stats[pick.stat].units;
    if (current != null && current > 0) {
      setFault("That bet is already saved.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/bets", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, playerId: pick.playerId, gameId: pick.gameId, stat: pick.stat, units: pick.units }),
      });
      const text = await response.text();
      let payloadBody: Payload;
      try {
        payloadBody = text ? JSON.parse(text) as Payload : {};
      } catch {
        setFault(response.ok ? "The bet did not return a result." : `Request failed (${response.status}).`);
        return;
      }
      if (payloadBody.slate) {
        setPayload(payloadBody);
        setSettings(settingsForSliders(payloadBody.slate.settings));
      }
      if (!response.ok || payloadBody.ok === false) {
        setFault(payloadBody.error || payloadBody.message || `Request failed (${response.status}).`);
        return;
      }
      setSavedPickKeys((keys) => [...keys, `${pick.playerId}|${pick.gameId}|${pick.stat}`]);
      setFault(null);
    } finally {
      setBusy(false);
    }
  }

  async function checkLineups() {
    setBusy(true);
    try {
      const response = await fetch("/api/lineups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date }),
      });
      const text = await response.text();
      let body: { ok?: boolean; error?: string; message?: string; teams?: LineupTeam[] };
      try {
        body = text ? JSON.parse(text) as { ok?: boolean; error?: string; message?: string; teams?: LineupTeam[] } : {};
      } catch {
        setLineupTeams(null);
        setFault(response.ok ? "The injury check did not return a result." : `Request failed (${response.status}).`);
        return;
      }
      if (!response.ok || body.ok === false || !body.teams) {
        setLineupTeams(null);
        setFault(body.error || body.message || "Injury and lineup check failed.");
        return;
      }
      setLineupTeams(body.teams);
      setFault(null);
    } finally {
      setBusy(false);
    }
  }

  function lineupNote(teamId: string, playerName: string): string | null {
    if (!lineupTeams) return null;
    return noteForPlayer(lineupTeams, teamId, playerName);
  }

  function lineupSpot(teamId: string, playerName: string): { note: string | null; position: string | null } {
    if (!lineupTeams) return { note: null, position: null };
    const found = lineupPlayer(lineupTeams, teamId, playerName);
    if (!found) return { note: null, position: null };
    return { note: noteForPlayer(lineupTeams, teamId, playerName), position: found.player.position };
  }

  const slate = payload?.slate;
  const slateReady = (slate?.rows ?? []).some((row) => STATS.some((item) => row.stats[item.id].projection != null && row.stats[item.id].line != null));
  const clock = runClock({ running, projectionsAt, linesAt });
  const games = useMemo(() => {
    const rows = (slate?.rows ?? []).filter((row) => (teamId ? row.teamId === teamId : true) && !row.stats[stat].blockReason);
    return (slate?.games ?? [])
      .map((game) => ({
        game,
        rows: rows.filter((row) => row.gameId === game.gameId).sort(byProjectedPoints),
      }))
      .filter((item) => item.rows.length > 0);
  }, [slate, teamId, stat]);
  const topDeltas = useMemo(() => highestDeltas(
    (slate?.rows ?? []).filter((row) => !row.stats[stat].blockReason).map((row) => {
      const cell = row.stats[stat];
      return {
        playerId: row.playerId,
        gameId: row.gameId,
        playerName: row.playerName,
        teamId: row.teamId,
        opponentId: row.opponentId,
        projection: cell.projection,
        line: cell.line,
      };
    }),
    teamId,
  ), [slate, stat, teamId]);
  const homework = useMemo(() => {
    const ranked = homeworkRows({
      date,
      teamId,
      lineups: lineupTeams,
      logs: slate?.priorGames ?? [],
      rows: candidatesFromSlate(slate?.rows ?? []),
    });
    const board = new Map((slate?.rows ?? []).map((row) => [`${row.playerId}|${row.gameId}`, row]));
    const gamesById = new Map((slate?.games ?? []).map((game) => [game.gameId, game]));
    return ranked.flatMap((item) => {
      const source = board.get(`${item.playerId}|${item.gameId}`);
      if (!source) return [];
      const game = gamesById.get(item.gameId);
      return [{
        ...item,
        cell: source.stats[item.stat],
        locked: source.locked,
        homeTeamId: game?.homeTeamId ?? "",
        spread: game?.spread ?? null,
        total: game?.total ?? null,
      }];
    });
  }, [date, lineupTeams, slate, teamId]);

  return (
    <main className="shell">
      <header className="top">
        <div>
          <p className="eyebrow">2026–27 season</p>
          <h1>Today</h1>
          <DeskNav current="today" />
          <p className="sub">{slateLabel(initialDate)}.</p>
        </div>
        <div className="top-actions">
          <button className="about-open" type="button" aria-haspopup="dialog" aria-expanded={aboutOpen} onClick={() => setAboutOpen(true)}>?</button>
          {authConfigured ? (
            <button className="ghost" type="button" onClick={() => void fetch("/api/auth/logout", { method: "POST" }).then(() => { window.location.href = "/login"; })}>Sign out</button>
          ) : null}
        </div>
      </header>

      <div className="row actions">
        <label>
          Team
          <select value={teamId} onChange={(event) => setTeamId(event.target.value)}>
            <option value="">All teams</option>
            {slate?.teams.map((team) => <option key={team.teamId} value={team.teamId}>{team.teamId}</option>)}
          </select>
        </label>
        <label>
          Stat
          <select value={stat} onChange={(event) => setStat(event.target.value as Stat)}>
            {STATS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
        </label>
        <button className="primary" type="button" disabled={busy} onClick={() => askToRun("Projections", "/api/projections", "Loading projections…")}>Projections</button>
        <button className="primary" type="button" disabled={busy} onClick={() => askToRun("Lines", "/api/consensus", "Loading lines…")}>Lines</button>
        <button className="primary" type="button" disabled={busy} onClick={() => void checkLineups()}>Injury/lineup check</button>
        <button className="primary" type="button" disabled={busy || !slateReady} onClick={() => void selectPicks()}>Select picks</button>
      </div>

      <section className="status" aria-live="polite">
        {clock ? <p>{clock}</p> : null}
        {fault ? <p className="error">{fault}</p> : null}
        {payload?.messages?.some((item) => item.level === "error") ? (
          <ul>
            {payload.messages.filter((item) => item.level === "error").map((item, index) => (
              <li key={`${item.message}-${index}`} className={item.level}>{item.message}</li>
            ))}
          </ul>
        ) : null}
        {payload?.import?.errors?.length ? (
          <ul>
            {payload.import.errors.slice(0, 8).map((error) => <li key={`${error.row}-${error.message}`} className="error">Row {error.row}: {error.message}</li>)}
          </ul>
        ) : null}
      </section>

      <PicksPanel
        picks={proposedPicks ?? []}
        message={picksMessage}
        busy={busy}
        savedKeys={new Set(savedPickKeys)}
        onAccept={(pick) => void acceptPick(pick)}
      />

      <HomeworkPanel
        rows={homework}
        lineups={lineupTeams}
        logs={slate?.priorGames ?? []}
        busy={busy}
        onUnits={(row, units) => {
          void put("/api/bets", { playerId: row.playerId, gameId: row.gameId, stat: row.stat, units }, "Saving the bet…");
        }}
      />

      <div className="game-list">
        {games.length === 0 ? (
          <p className="card empty-games">No players for this filter.</p>
        ) : games.map(({ game, rows }) => (
          <details className="game" key={game.gameId}>
            <summary>
              <span className="player">
                {game.label}
                {game.tipLabel ? <span className="game-time">{game.tipLabel}</span> : null}
                <button
                  className="homework-lineup game-lineup-button"
                  type="button"
                  aria-expanded={gameLineupId === game.gameId}
                  onMouseDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    const opening = gameLineupId !== game.gameId;
                    const details = event.currentTarget.closest("details");
                    if (opening && details) details.open = true;
                    setGameLineupId(opening ? game.gameId : null);
                  }}
                >
                  {lineupTeams ? "Lineup" : "Lineup not checked"}
                </button>
              </span>
              <span className="game-odds">{gameOdds(game)}</span>
            </summary>
            {gameLineupId === game.gameId ? (
              <LineupBreakout
                lineups={lineupTeams}
                teamIds={[game.awayTeamId, game.homeTeamId]}
                logs={slate?.priorGames ?? []}
                onClose={() => setGameLineupId(null)}
              />
            ) : null}
            <div className="table-wrap game-table">
              <table>
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Team</th>
                    <th className="num">Projection</th>
                    <th className="num">Line</th>
                    <th className="num">Bet</th>
                    <th className="num">Delta</th>
                    <th className="num odds-col">Over</th>
                    <th className="num odds-col">Under</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => {
                    const cell = row.stats[stat];
                    const key = `${row.playerId}|${row.gameId}`;
                    const spot = lineupSpot(row.teamId, row.playerName);
                    const proposed = (proposedPicks ?? []).some((pick) => pick.playerId === row.playerId && pick.gameId === row.gameId && pick.stat === stat);
                    return (
                      <tr key={key}>
                        <td>
                          <GamePlayerName name={row.playerName} note={spot.note} position={spot.position} />
                          {proposed ? <div className="flags"><span className="flag">Proposed</span></div> : null}
                          {cell.flags.filter((flag) => flag.includes("missing") && flag.includes("baseline")).map((flag) => (
                            <div className="meta" key={flag}>{flag}</div>
                          ))}
                          <Trace stat={cell} locked={row.locked} />
                        </td>
                        <td>{row.teamId}</td>
                        <td className="num">
                          {cell.blockReason && cell.projection == null ? "Blocked" : fmt(cell.projection)}
                          <div className="meta">{saveLabel(cell.line, cell.source)}</div>
                          {cell.blockReason ? (
                            <div className="flags">
                              <span className="flag">{cell.blockReason}</span>
                            </div>
                          ) : null}
                        </td>
                        <td className="num">
                          {row.locked ? fmt(cell.line, 1) : (
                            <input
                              className="line-input"
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              min="0"
                              aria-label={`${row.playerName} ${stat} line`}
                              defaultValue={cell.line ?? ""}
                              key={`${key}|${stat}|${cell.line ?? ""}`}
                              disabled={busy}
                              onBlur={(event) => {
                                const next = event.target.value.trim();
                                const current = cell.line == null ? "" : String(cell.line);
                                if (next === current) return;
                                void put("/api/lines", { playerId: row.playerId, gameId: row.gameId, stat, line: next }, "Saving the line…");
                              }}
                            />
                          )}
                        </td>
                        <td className="num">
                          {row.locked ? (cell.units != null && cell.units > 0 ? formatStake(cell.units) : "—") : (
                            <input
                              className="line-input"
                              type="number"
                              inputMode="decimal"
                              step="any"
                              min="0"
                              aria-label={`${row.playerName} ${stat} bet`}
                              defaultValue={cell.units ?? ""}
                              key={`${key}|${stat}|bet|${cell.units ?? ""}`}
                              disabled={busy}
                              onBlur={(event) => {
                                const next = event.target.value.trim();
                                const current = cell.units == null ? "" : String(cell.units);
                                if (next === current) return;
                                void put("/api/bets", { playerId: row.playerId, gameId: row.gameId, stat, units: next }, "Saving the bet…");
                              }}
                            />
                          )}
                        </td>
                        <td className="num delta" style={deltaStyle(cell.edge)}>{fmt(cell.edge)}</td>
                        <td className="num odds-col">{odds(cell.overOdds)}</td>
                        <td className="num odds-col">{odds(cell.underOdds)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        ))}
        <details className="game">
          <summary>
            <span className="player">Highest deltas</span>
          </summary>
          {topDeltas.length === 0 ? (
            <p className="empty-games">No players with a line for this stat.</p>
          ) : (
            <div className="table-wrap game-table">
              <table>
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Team</th>
                    <th className="num">Projection</th>
                    <th className="num">Line</th>
                    <th className="num">Delta</th>
                  </tr>
                </thead>
                <tbody>
                  {topDeltas.map((row) => {
                    const note = lineupNote(row.teamId, row.playerName);
                    return (
                      <tr key={`${row.playerId}|${row.gameId}`}>
                        <td>
                          <div className="player">
                            {row.playerName}
                            {note ? <LineupNote note={note} /> : null}
                          </div>
                        </td>
                        <td>{row.teamId}</td>
                        <td className="num">{fmt(row.projection)}</td>
                        <td className="num">{fmt(row.line, 1)}</td>
                        <td className="num delta" style={deltaStyle(row.delta)}>{fmt(row.delta)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </details>
      </div>

      <div className="panels">
        <section className="card">
          <h2>Research</h2>
          {slate?.research.length ? slate.research.map((finding) => (
            <article className="finding" key={finding.id}>
              <strong>{finding.kind === "verified" ? "Verified" : "Inference"}</strong>
              {finding.conflict ? " · Conflicting reports" : ""}
              <span className="meta"> · {finding.playerId ?? finding.teamId ?? "Unassigned"} · retrieved {finding.retrievedAt}</span>
              <p>{finding.summary}</p>
              <p className="meta">
                {finding.sourceUrl ? <a href={finding.sourceUrl}>{finding.sourceUrl}</a> : "No source URL"}
                {finding.publishedAt ? ` · published ${finding.publishedAt}` : ""}
                {finding.suggestedMinutes != null ? ` · suggested ${finding.suggestedMinutes} minutes` : ""}
                {finding.suggestedRole ? ` · ${finding.suggestedRole}` : ""}
              </p>
              {finding.flags.map((flag) => <span className="flag" key={flag}>{flag}</span>)}
            </article>
          )) : <p>No findings for this date. Research stays empty until a configured provider returns some.</p>}
        </section>

        <details className="game">
          <summary>
            <span className="player">Adjustment settings</span>
          </summary>
          {settings ? (
            <form className="settings" onSubmit={(event) => { event.preventDefault(); void put("/api/settings", { settings }, "Saving settings…"); }}>
              {SETTING_FIELDS.map((field) => {
                const value = settings[field.key];
                const max = field.key === "minRecentGames" ? Math.max(field.max, value) : field.max;
                return (
                  <label className="scale" key={field.key}>
                    <span className="scale-top"><b>{field.label}</b><b>{scaleText(value)}</b></span>
                    <input
                      type="range"
                      min={field.min}
                      max={max}
                      step={field.step}
                      value={value}
                      aria-label={field.label}
                      onChange={(event) => setSettings({ ...settings, [field.key]: Number(event.target.value) })}
                    />
                    <span className="scale-example">{field.example(value)}</span>
                  </label>
                );
              })}
              <label className="scale">
                <span className="scale-top"><b>Dollars per unit</b><b>{scaleText(settings.dollarsPerUnit)}</b></span>
                <input
                  type="number"
                  min={0.01}
                  step="any"
                  value={settings.dollarsPerUnit}
                  aria-label="Dollars per unit"
                  onChange={(event) => setSettings({ ...settings, dollarsPerUnit: Number(event.target.value) })}
                />
                <span className="scale-example">New bets store this size. Bets already saved keep the size on their row.</span>
              </label>
              <button className="primary" type="submit" disabled={busy}>Save settings</button>
            </form>
          ) : null}
        </details>
      </div>
      {pendingRun ? (
        <div className="about-back">
          <div className="card run-confirm" role="dialog" aria-modal="true" aria-labelledby="run-confirm-title">
            <h2 id="run-confirm-title">Run {pendingRun.label}?</h2>
            <div className="row">
              <button className="ghost" type="button" onClick={() => setPendingRun(null)}>Cancel</button>
              <button className="primary" type="button" onClick={() => {
                const next = pendingRun;
                setPendingRun(null);
                void post(next.url, {}, next.pending);
              }}>{pendingRun.label}</button>
            </div>
          </div>
        </div>
      ) : null}
      {aboutOpen ? <AboutDesk onClose={() => setAboutOpen(false)} /> : null}
    </main>
  );
}
