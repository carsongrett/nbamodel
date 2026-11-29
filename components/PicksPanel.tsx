"use client";

import { formatStake } from "../lib/bets";
import type { ProposedPick } from "../lib/picks";

function sideLabel(side: "over" | "under"): string {
  return side === "over" ? "Over" : "Under";
}

function statLabel(stat: ProposedPick["stat"]): string {
  if (stat === "points") return "Points";
  if (stat === "rebounds") return "Rebounds";
  return "Points + rebounds";
}

function lineText(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export default function PicksPanel({
  picks,
  message,
  busy,
  savedKeys,
  onAccept,
}: {
  picks: ProposedPick[];
  message: string | null;
  busy: boolean;
  savedKeys: ReadonlySet<string>;
  onAccept: (pick: ProposedPick) => void;
}) {
  if (picks.length === 0 && !message) return null;
  return (
    <section className="homework card" aria-label="Proposed picks">
      <h2>Proposed picks</h2>
      {message ? <p className="homework-note">{message}</p> : null}
      {picks.length === 0 ? (
        <p className="homework-empty">No picks returned.</p>
      ) : picks.map((pick) => {
        const key = `${pick.playerId}|${pick.gameId}|${pick.stat}`;
        const saved = savedKeys.has(key) || (pick.existingUnits != null && pick.existingUnits > 0);
        const disagree = pick.boardSide && pick.boardSide !== "none" && pick.boardSide !== pick.side;
        return (
          <article className="homework-row" key={key}>
            <div className="homework-who">
              <span className="player">{pick.playerName}</span>
              <span className="meta">
                <strong className="homework-team">{pick.teamId}</strong> vs {pick.opponentId} · {statLabel(pick.stat)}
              </span>
            </div>
            <div className="homework-numbers">
              <span className="homework-pill">{sideLabel(pick.side)} {lineText(pick.line)}</span>
              <span className="homework-pill">{formatStake(pick.units)}u</span>
            </div>
            <p className="homework-note">{pick.why}</p>
            {disagree ? (
              <p className="homework-note">Board grades this as {pick.boardSide} from the projection versus the line.</p>
            ) : null}
            <div className="homework-actions">
              {saved ? (
                <span className="meta">Accepted</span>
              ) : (
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => onAccept(pick)}
                >
                  Accept
                </button>
              )}
            </div>
          </article>
        );
      })}
    </section>
  );
}
