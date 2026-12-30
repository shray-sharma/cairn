// The weekly look-back (SPEC 4.9d): last week's moods, basics and games, from History's days.
import type { Basic, HistoryDay } from "@cairn/shared";
import { gameTotals, type GameTotal } from "./game-totals.ts";
import { dayMoods } from "./HistoryChart.tsx";
import { addDays, weekday, weekOf } from "./tasks.ts";

/** Games listed at most. */
export const MAX_GAMES = 3;

/** The Monday of the week before this one. */
export const lastWeekOf = (today: string) => addDays(weekOf(today), -7);

export type WeekReview = {
  start: string;
  /** Monday to Sunday: each day's average mood, or null without a check-in. */
  moods: { date: string; day: string; mood: number | null }[];
  /**
   * Each basic there that week: days done, of the days it was there, and each day Monday to Sunday
   * (null when it wasn't there).
   */
  basics: { id: string; label: string; done: number; of: number; days: (boolean | null)[] }[];
  /** Most time first, a few at most. */
  games: GameTotal[];
};

const average = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** The week starting `start`, from History's days (any range that holds it). */
export function reviewWeek(start: string, days: HistoryDay[], basics: Basic[]): WeekReview {
  const dates = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const week = days.filter((d) => dates.includes(d.logical_date));
  const byDate = new Map(week.map((d) => [d.logical_date, d]));
  return {
    start,
    moods: dates.map((date) => {
      const d = byDate.get(date);
      return { date, day: weekday(date), mood: d ? average(dayMoods(d)) : null };
    }),
    basics: basics
      .toSorted((a, b) => a.sort - b.sort)
      .map((b) => ({
        id: b.id,
        label: b.label,
        done: week.filter((d) => d.basic_ids_done.includes(b.id)).length,
        of: week.filter((d) => d.basic_ids.includes(b.id)).length,
        days: dates.map((date) => {
          const d = byDate.get(date);
          return d?.basic_ids.includes(b.id) ? d.basic_ids_done.includes(b.id) : null;
        }),
      }))
      .filter((b) => b.of > 0),
    games: gameTotals(week).slice(0, MAX_GAMES),
  };
}

/** Anything to look back on: a mood, a basic done or a game. (Journal entries count too.) */
export const hasAnything = (r: WeekReview) =>
  r.moods.some((m) => m.mood !== null) || r.basics.some((b) => b.done > 0) || r.games.length > 0;

/** The week the look-back was last moved past, kept on this PC. */
const SEEN_KEY = "cairn.weekReview.seen";
export const weekSeen = () => localStorage.getItem(SEEN_KEY);
export const markWeekSeen = (start: string) => localStorage.setItem(SEEN_KEY, start);
