import type { HistoryDay } from "@cairn/shared";
import { gameTotals, worthText } from "./game-totals.ts";
import { minutesText, SectionTitle } from "./ui.tsx";

/**
 * History's Games (SPEC 4.12): each game's time in the chosen days, its sessions and its "Worth
 * it?" answers added up, most time first. No card without games.
 */
export function GameTotals({ days }: { days: HistoryDay[] }) {
  const games = gameTotals(days);
  if (games.length === 0) return null;
  return (
    <section className="card game-totals" aria-label="Games">
      <SectionTitle>Games</SectionTitle>
      <ul className="plain-list game-totals-list">
        {games.map((g) => {
          const worth = worthText(g.worth);
          return (
            <li key={g.name} className="game-totals-row">
              <span className="game-totals-name">{g.name}</span>
              <span className="game-totals-time">
                {minutesText(g.minutes)}
                <span className="hint">
                  {" "}
                  · {g.sessions} {g.sessions === 1 ? "session" : "sessions"}
                </span>
              </span>
              <span className="game-totals-worth">{worth && `Worth it: ${worth}`}</span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
