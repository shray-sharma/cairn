import type { HistoryDay, WorthIt } from "@cairn/shared";

export type GameTotal = {
  name: string;
  minutes: number;
  sessions: number;
  /** Answers to "Worth it?" (asked after long sessions of watched games). */
  worth: Record<WorthIt, number>;
};

/** Every game played in these days, most time first. */
export function gameTotals(days: HistoryDay[]): GameTotal[] {
  const byName = new Map<string, GameTotal>();
  for (const s of days.flatMap((d) => d.games)) {
    const g = byName.get(s.name) ?? {
      name: s.name,
      minutes: 0,
      sessions: 0,
      worth: { yes: 0, meh: 0, no: 0 },
    };
    g.minutes += s.minutes;
    g.sessions += 1;
    if (s.worth_it) g.worth[s.worth_it] += 1;
    byName.set(s.name, g);
  }
  return [...byName.values()].toSorted(
    (a, b) => b.minutes - a.minutes || a.name.localeCompare(b.name),
  );
}

/** "5 yes · 2 meh · 1 no", leaving out answers never given; null with none. */
export function worthText(w: Record<WorthIt, number>): string | null {
  const parts = (["yes", "meh", "no"] as const).filter((k) => w[k] > 0).map((k) => `${w[k]} ${k}`);
  return parts.length ? parts.join(" · ") : null;
}
