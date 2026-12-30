import type { Basic, HistoryDay } from "@cairn/shared";
import { dayMoods } from "./HistoryChart.tsx";

/** Days a factor needs each way (with and without, each with a check-in) before it's compared. */
export const MIN_DAYS = 10;

/** Thresholds for the day factors, in seconds. */
export const GAMES_LONG_S = 2 * 3600;
export const SCREEN_LONG_S = 8 * 3600;

/**
 * Something a day did or didn't have, held against mood. `has` answers for one day (with the day
 * before it in the list, or null), or null where the day doesn't count for it.
 */
export type Factor = {
  id: string;
  label: string;
  has: (d: HistoryDay, before: HistoryDay | null) => boolean | null;
};

export type FactorMood = {
  id: string;
  label: string;
  /** Days with it / without it, counting only days with a mood. */
  withDays: number;
  withoutDays: number;
  /** Average mood on those days; null with none. */
  with: number | null;
  without: number | null;
};

const average = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const sum = (o: Record<string, number> | null) =>
  o ? Object.values(o).reduce((a, b) => a + b, 0) : null;
const nextDay = (date: string) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};

/**
 * A basic, done or not. Only days it existed count (`basic_ids`), so days before it was added or
 * after it was turned off aren't "not done". A day with no basics ticked at all is left out: more
 * likely nothing was ticked than nothing done.
 */
export const basicFactor = (b: Basic): Factor => ({
  id: b.id,
  label: b.label,
  has: (d) =>
    !d.basic_ids.includes(b.id) || d.basic_ids_done.length === 0
      ? null
      : d.basic_ids_done.includes(b.id),
});

/** Games on the PC and phone together; days neither recorded don't count. */
const gamesFactor: Factor = {
  id: "games",
  label: `${GAMES_LONG_S / 3600}h+ of games`,
  has: (d) =>
    d.screen_time === null && d.phone_screen_time === null
      ? null
      : (d.screen_time?.games ?? 0) + (d.phone_screen_time?.games ?? 0) >= GAMES_LONG_S,
};

/** All screen time, PC and phone; days neither recorded don't count. */
const screenFactor: Factor = {
  id: "screen",
  label: `${SCREEN_LONG_S / 3600}h+ of screen time`,
  has: (d) => {
    const pc = sum(d.screen_time);
    const phone = sum(d.phone_screen_time);
    return pc === null && phone === null ? null : (pc ?? 0) + (phone ?? 0) >= SCREEN_LONG_S;
  },
};

/**
 * The day after an answered 02:00 check-in (it belongs to the day before: the day ends at 05:00).
 * Counts only when the day before is in the list and had Cairn check-ins at all, so imported days
 * and gaps don't read as early nights.
 */
const lateNightFactor: Factor = {
  id: "late-night",
  label: "After a late night",
  has: (d, before) =>
    before === null ||
    nextDay(before.logical_date) !== d.logical_date ||
    before.checkins.length === 0
      ? null
      : before.checkins.some((c) => c.slot === "late_night" && c.responded_at !== null),
};

/** Any event on a work calendar; days from before they were told apart don't count. */
const workFactor: Factor = {
  id: "work",
  label: "Work events",
  has: (d) => (d.events?.without_busy ? d.events.count > d.events.without_busy.count : null),
};

export const DAY_FACTORS: Factor[] = [gamesFactor, screenFactor, lateNightFactor, workFactor];

/**
 * Each factor's average mood on days with it against days without it. A day counts only with a
 * mood, and only where the factor answers. Today is left out: it isn't over. Ordered: factors with
 * enough days each way first, by how much higher mood was with them; then the rest by name.
 */
export function moodByFactor(days: HistoryDay[], factors: Factor[], today: string): FactorMood[] {
  const out = factors.flatMap((f) => {
    const yes: number[] = [];
    const no: number[] = [];
    days.forEach((d, i) => {
      if (d.logical_date === today) return;
      const has = f.has(d, days[i - 1] ?? null);
      if (has === null) return;
      const mood = average(dayMoods(d));
      if (mood === null) return;
      (has ? yes : no).push(mood);
    });
    if (yes.length + no.length === 0) return [];
    return [
      {
        id: f.id,
        label: f.label,
        withDays: yes.length,
        withoutDays: no.length,
        with: average(yes),
        without: average(no),
      },
    ];
  });
  return out.toSorted((a, b) => {
    const ea = enough(a);
    const eb = enough(b);
    if (ea !== eb) return ea ? -1 : 1;
    if (ea) return difference(b) - difference(a);
    return a.label.localeCompare(b.label);
  });
}

export const enough = (m: FactorMood) => m.withDays >= MIN_DAYS && m.withoutDays >= MIN_DAYS;

/** How much higher mood was with it (negative: lower). */
export const difference = (m: FactorMood) => (m.with ?? 0) - (m.without ?? 0);
