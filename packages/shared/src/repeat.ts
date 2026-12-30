// When a repeating task is next due (SPEC 4.2b). Plain calendar math on YYYY-MM-DD dates, with no
// time zones: the caller works out the logical date. The phone has a twin in Kotlin, and both run
// the cases in ../repeat-cases.json.
import type { TaskRepeat } from "./schemas/tasks.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days since 1970-01-01. */
const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const dateOf = (day: number): string => new Date(day * DAY_MS).toISOString().slice(0, 10);
/** 0 is Sunday. Day 0 was a Thursday. */
const weekday = (day: number): number => (((day + 4) % 7) + 7) % 7;

/** Months since year 0. */
const monthNumber = (date: string): number =>
  Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;

/** A day of a month, or the month's last day when it has no such day. */
function inMonth(month: number, day: number): string {
  const year = Math.floor(month / 12);
  const last = new Date(Date.UTC(year, (month % 12) + 1, 0)).getUTCDate();
  return dateOf(Date.UTC(year, month % 12, Math.min(day, last)) / DAY_MS);
}

/**
 * The first day on or after `onOrAfter` that a rule with certain days falls on, never before its
 * `from`. One that counts from when it's done has no days of its own: any day will do.
 */
export function firstRepeat(repeat: TaskRepeat, onOrAfter: string): string {
  const { after_done, every, unit, weekdays, month_day, from } = repeat;
  if (after_done || from === null) return onOrAfter;
  const start = onOrAfter > from ? onOrAfter : from;

  if (unit === "month") {
    const past = (monthNumber(start) - monthNumber(from)) % every;
    let month = monthNumber(start) + (past === 0 ? 0 : every - past);
    for (;;) {
      const date = inMonth(month, month_day ?? 1);
      if (date >= start) return date;
      month += every;
    }
  }

  // Weeks start on Sunday.
  const firstWeek = dayNumber(from) - weekday(dayNumber(from));
  const end = dayNumber(start) + 7 * (every + 1);
  for (let day = dayNumber(start); day < end; day++) {
    const weeks = (day - weekday(day) - firstWeek) / 7;
    if (weeks % every === 0 && weekdays.includes(weekday(day))) return dateOf(day);
  }
  throw new Error("A weekly rule with no weekdays");
}

/** The next day after `after`: for a task ticked or skipped then. */
export function nextRepeat(repeat: TaskRepeat, after: string): string {
  const { after_done, every, unit } = repeat;
  if (!after_done) return firstRepeat(repeat, dateOf(dayNumber(after) + 1));
  if (unit === "month") return inMonth(monthNumber(after) + every, Number(after.slice(8, 10)));
  return dateOf(dayNumber(after) + every * (unit === "week" ? 7 : 1));
}
