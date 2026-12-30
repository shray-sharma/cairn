// What the day-start popup lists (SPEC 4.9d): pure, so it can be tested.
import type { CalendarEvent, Task, TodayResponse } from "@cairn/shared";
import { clock, clockRange } from "./time-text.ts";

/** Listed at most, so the popup fits a small screen. */
export const MAX_EVENTS = 3;
export const MAX_PICKED = 5;
/** Backlog rows with nothing picked yet. Each pick takes one's place, down to MIN_TASKS. */
export const MAX_TASKS = 5;
export const MIN_TASKS = 3;

export type DayEvent = { id: string; title: string; time: string; now: boolean };

export type DayPlan = {
  /** What isn't over yet: all-day events first, then by start. */
  events: DayEvent[];
  moreEvents: number;
  picks: Task[];
  morePicks: number;
  tasks: Task[];
  /** Every open task in the backlog. */
  backlog: number;
};

function eventRow(e: CalendarEvent, t: number): DayEvent {
  const now = !e.all_day && Date.parse(e.start) <= t;
  return {
    id: e.id,
    title: e.busy_only ? "Busy" : e.title,
    // One that's on, since last night too, only has its end left to say.
    time: e.all_day ? "All day" : now ? `until ${clock(e.end)}` : clockRange(e.start, e.end),
    now,
  };
}

export function dayPlan(today: TodayResponse, at: Date): DayPlan {
  const t = at.getTime();
  const left = today.events
    .filter((e) => e.all_day || Date.parse(e.end) > t)
    .toSorted((a, b) => Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start));
  const rows = Math.max(MIN_TASKS, MAX_TASKS - today.picks.length);
  return {
    events: left.slice(0, MAX_EVENTS).map((e) => eventRow(e, t)),
    moreEvents: Math.max(0, left.length - MAX_EVENTS),
    picks: today.picks.slice(0, MAX_PICKED),
    morePicks: Math.max(0, today.picks.length - MAX_PICKED),
    tasks: today.backlog.slice(0, rows),
    backlog: today.backlog.filter((task) => task.status === "open").length,
  };
}
