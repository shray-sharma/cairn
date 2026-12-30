import type { CalendarEvent, Task, TaskInput, TaskRepeat } from "@cairn/shared";
import { clock, clockRange, dotted } from "./time-text.ts";
import { minutesText } from "./ui.tsx";

/** A task picked again after rolling over this many times asks Keep / Someday / Drop (SPEC 4.8). */
export const ROLLED_ASK_AT = 3;

/** The editable fields of a task, for a PUT that changes some of them. */
export function toInput(task: Task, changes: Partial<TaskInput> = {}): TaskInput {
  return {
    title: task.title,
    description: task.description,
    status: task.status,
    parent_id: task.parent_id,
    scheduled_date: task.scheduled_date,
    due_date: task.due_date,
    starred: task.starred,
    ...changes,
  };
}

/** What to call a change of a day's picks: the task that joined or left them, or their order. */
export function picksChange(tasks: Task[], before: string[], after: string[]): string {
  const id =
    after.find((x) => !before.includes(x)) ?? before.find((x) => !after.includes(x)) ?? null;
  return tasks.find((t) => t.id === id)?.title ?? "Order of picks";
}

export function newTask(title: string, changes: Partial<TaskInput> = {}): TaskInput {
  return {
    title: title.trim(),
    description: null,
    status: "open",
    parent_id: null,
    scheduled_date: null,
    due_date: null,
    starred: false,
    ...changes,
  };
}

/** A logical date (`YYYY-MM-DD`) as a local calendar date, without time-zone shifts. */
export function dateOf(logicalDate: string): Date {
  const [y = 0, m = 1, d = 1] = logicalDate.split("-").map(Number);
  return new Date(y, m - 1, d);
}

const pad = (n: number) => String(n).padStart(2, "0");
/** The date of an instant on this PC: `YYYY-MM-DD`. */
export const localDate = (d: Date) =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function addDays(logicalDate: string, days: number): string {
  const d = dateOf(logicalDate);
  d.setDate(d.getDate() + days);
  return localDate(d);
}

/** "Friday, December 4" */
export const longDate = (logicalDate: string) =>
  dateOf(logicalDate).toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
  });

/** "Dec 4" */
export const shortDate = (logicalDate: string) =>
  dateOf(logicalDate).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** "Fri" */
export const weekday = (logicalDate: string) =>
  dateOf(logicalDate).toLocaleDateString("en-US", { weekday: "short" });

/** "Fri, Dec 4" */
export const dayName = (logicalDate: string) =>
  `${weekday(logicalDate)}, ${shortDate(logicalDate)}`;

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "1st", "2nd", "23rd" */
export function ordinal(n: number): string {
  const teen = n % 100 >= 11 && n % 100 <= 13;
  const suffix = teen ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
}

/** A repeat rule in words. `date`: the task's day, for a yearly rule's month. */
export function repeatText(repeat: TaskRepeat, date: string | null): string {
  const { after_done, every, unit, weekdays, month_day, from } = repeat;
  const many = every === 1 ? unit : `${unit}s`;
  if (after_done) return `${every} ${many} after it's done`;
  const each = every === 1 ? `Every ${unit}` : `Every ${every} ${unit}s`;
  if (unit === "month") {
    const day = month_day ?? 31;
    const of = date ?? from;
    if (every === 12 && of) {
      const [year = 0, month = 1] = of.split("-").map(Number);
      const last = new Date(year, month, 0).getDate();
      const anchor = `${of.slice(0, 8)}${String(Math.min(day, last)).padStart(2, "0")}`;
      return `Every year on ${shortDate(anchor)}`;
    }
    return `${each} on the ${day === 31 ? "last day" : ordinal(day)}`;
  }
  const days = weekdays.toSorted((a, b) => a - b);
  const names = days.map((d) => DAY_NAMES[d]).join(", ");
  if (every > 1) return `${each} on ${names}`;
  if (days.length === 7) return "Every day";
  if (days.join() === "1,2,3,4,5") return "Every weekday";
  return `Every ${names}`;
}

/** The Monday a day's week starts on. */
export const weekOf = (date: string) => addDays(date, -((dateOf(date).getDay() + 6) % 7));

/** A week's days: "Dec 7 – 13", or "Nov 30 – Dec 6" across months. */
export function weekRange(monday: string): string {
  const sunday = addDays(monday, 6);
  const sameMonth = monday.slice(0, 7) === sunday.slice(0, 7);
  return `${shortDate(monday)} – ${sameMonth ? dateOf(sunday).getDate() : shortDate(sunday)}`;
}

/** On since a day before `date`. */
const goesOnInto = (e: CalendarEvent, date: string) =>
  !e.all_day && localDate(new Date(e.start)) < date;

/**
 * When an event is, as `date` lists it. One since an earlier day only has its end left to say,
 * "to 11:00 AM": its start would read as that day's. `range`: with the end as well.
 */
export function eventTime(e: CalendarEvent, date: string, range = false): string {
  if (e.all_day) return "All day";
  if (goesOnInto(e, date)) {
    return localDate(new Date(e.end)) > date ? "All day" : `to ${clock(e.end)}`;
  }
  return range ? clockRange(e.start, e.end) : clock(e.start);
}

/**
 * For `date`'s list: "in 24 min · until 4:45 PM", "in 1h 30m · …", "now · …", or null when it's
 * over or far off.
 */
export function eventTiming(e: CalendarEvent, date: string, now: Date): string | null {
  if (e.all_day) return null;
  const start = Date.parse(e.start);
  const end = Date.parse(e.end);
  if (end <= now.getTime()) return null;
  // Its time says until when already.
  if (goesOnInto(e, date)) return "now";
  const until = `until ${clock(e.end)}`;
  if (start <= now.getTime()) return dotted("now", until);
  const minutes = Math.round((start - now.getTime()) / 60_000);
  if (minutes > 120) return null;
  if (minutes < 60) return dotted(`in ${minutes} min`, until);
  return dotted(`in ${minutes % 60 === 0 ? `${minutes / 60}h` : minutesText(minutes)}`, until);
}

/** Moves `id` to `index` within `ids` (or inserts it), keeping at most `max`. */
export function placeAt(ids: string[], id: string, index: number, max: number): string[] {
  const rest = ids.filter((x) => x !== id);
  const at = Math.max(0, Math.min(index, rest.length));
  return [...rest.slice(0, at), id, ...rest.slice(at)].slice(0, max);
}

/** The drag payload type for tasks, so other drops (text, files) are ignored. */
export const TASK_DRAG_TYPE = "application/x-cairn-task";
