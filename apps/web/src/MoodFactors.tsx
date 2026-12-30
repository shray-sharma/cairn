import type { Basic, HistoryDay } from "@cairn/shared";
import type { CSSProperties } from "react";
import {
  basicFactor,
  DAY_FACTORS,
  difference,
  enough,
  MIN_DAYS,
  moodByFactor,
} from "./mood-factors.ts";
import { useExtras } from "./server-info.ts";
import { levelWord, MOOD_WORDS, MoodFace, SectionTitle } from "./ui.tsx";

/** A mood (1–5) as a position along the track. */
const at = (mood: number): CSSProperties =>
  ({ "--at": `${((mood - 1) / 4) * 100}%` }) as CSSProperties;

/**
 * History's What goes with mood (SPEC 4.12): for each basic, and a few facts about a day (long
 * games, long screen time, a late night before, work events), the average mood on days with it (●)
 * and without it (○), on the mood scale between two faces. Shown once one has enough days.
 * Both marks are one neutral color, told apart by their fill; the faces at the scale's ends carry
 * the mood colors.
 */
export function MoodFactors({
  days,
  basics,
  today,
}: {
  days: HistoryDay[];
  basics: Basic[];
  today: string;
}) {
  const { calendar } = useExtras();
  const factors = calendar ? DAY_FACTORS : DAY_FACTORS.filter((f) => f.id !== "work");
  const all = moodByFactor(days, [...basics.map(basicFactor), ...factors], today);
  const shown = all.filter(enough);
  const waiting = all.filter((m) => !enough(m));
  // Nothing to compare yet: no card, rather than one that only says so.
  if (shown.length === 0) return null;
  return (
    <section className="card basics-mood" aria-label="What goes with mood">
      <SectionTitle>What goes with mood</SectionTitle>
      <p className="hint basics-mood-legend">
        Average mood on days with each
        <span className="basics-mood-mark is-done" aria-hidden="true" />
        and without
        <span className="basics-mood-mark is-not" aria-hidden="true" />
      </p>
      <ul className="plain-list basics-mood-list">
        {shown.map((m) => {
          const done = m.with ?? 3;
          const not = m.without ?? 3;
          const lo = Math.min(done, not);
          const label = `${m.label}: ${levelWord(MOOD_WORDS, done)} with, ${levelWord(MOOD_WORDS, not)} without`;
          return (
            <li key={m.id} className="basics-mood-row">
              <span className="basics-mood-name">{m.label}</span>
              <span className="basics-mood-scale" role="img" aria-label={label}>
                <MoodFace mood={1} gray />
                <span className="basics-mood-track">
                  <span
                    className="basics-mood-span"
                    style={{ ...at(lo), width: `${(Math.abs(difference(m)) / 4) * 100}%` }}
                  />
                  <span className="basics-mood-mark is-not" style={at(not)} />
                  <span className="basics-mood-mark is-done" style={at(done)} />
                </span>
                <MoodFace mood={5} gray />
              </span>
              <span className="basics-mood-days">
                {m.withDays} with · {m.withoutDays} without
              </span>
            </li>
          );
        })}
      </ul>
      {waiting.length > 0 && (
        <p className="hint">
          Not enough days yet ({MIN_DAYS} each way): {waiting.map((m) => m.label).join(", ")}
        </p>
      )}
    </section>
  );
}
