// Editing helpers for capture items. Timed events carry an instant with its offset
// (`2027-01-12T19:00:00-05:00`); the editor shows a date and wall-clock times in the PC's zone.
import type { CaptureItem, CaptureItemType } from "@cairn/shared";
import { showTime, showTimes } from "./time-text.ts";

/** The time a timed event gets when it only had a date. */
const DEFAULT_TIME = "09:00";

const pad = (n: number) => String(n).padStart(2, "0");

/** `2027-01-12T19:00:00-05:00` → its date and `HH:MM`, as written (the user's wall clock). */
export function splitInstant(value: string): { date: string; time: string } {
  return { date: value.slice(0, 10), time: value.slice(11, 16) };
}

/** A local date and `HH:MM` → an instant with this PC's offset on that date. */
export function joinInstant(date: string, time: string): string {
  const local = new Date(`${date}T${time}:00`);
  const minutes = -local.getTimezoneOffset();
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${date}T${time}:00${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The day after a `YYYY-MM-DD` date. */
export function nextDay(date: string): string {
  const d = new Date(`${date}T12:00:00`);
  d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** The item's date, whatever its type. */
export const dateOf = (item: CaptureItem): string | null => item.start?.slice(0, 10) ?? null;

/** Switches an item's type, keeping its date where the new type has one. */
export function withType(item: CaptureItem, type: CaptureItemType, today: string): CaptureItem {
  const date = dateOf(item);
  // Only a task repeats.
  if (type !== "task" && item.repeat) item = { ...item, repeat: null };
  if (type === "note") return { ...item, type, start: null, end: null, all_day: false };
  if (type === "task") return { ...item, type, start: date, end: null, all_day: false };
  if (item.type === "event") return item;
  // A task becoming an event: an all-day event on its day, or today.
  return { ...item, type, start: date ?? today, end: null, all_day: true };
}

/** Turns all-day on or off, keeping the day. */
export function withAllDay(item: CaptureItem, allDay: boolean): CaptureItem {
  const date = dateOf(item);
  if (date === null || allDay === item.all_day) return item;
  if (allDay) {
    const end = item.end ? item.end.slice(0, 10) : null;
    return { ...item, all_day: true, start: date, end: end && end > date ? end : null };
  }
  return { ...item, all_day: false, start: joinInstant(date, DEFAULT_TIME), end: null };
}

/**
 * A timed event's date and times → start and end. An end at or before the start is the next
 * day (an evening running past midnight); an empty end means none.
 */
export function withTimes(
  item: CaptureItem,
  date: string,
  startTime: string,
  endTime: string,
): CaptureItem {
  const start = joinInstant(date, startTime);
  if (!endTime) return { ...item, start, end: null };
  const endDate = endTime <= startTime ? nextDay(date) : date;
  return { ...item, start, end: joinInstant(endDate, endTime) };
}

/** A clipboard copied longer ago than this isn't prefilled, only offered. */
export const FRESH_CLIPBOARD_SECS = 120;

/** An empty item to fill in by hand. */
export const blankItem = (): CaptureItem => ({
  type: "task",
  title: "",
  start: null,
  end: null,
  all_day: false,
  date_confidence: "high",
  date_reasoning: null,
  notes: null,
});

/** `2027-01-12` → "Tue, Jan 12". */
export function dayLabel(date: string): string {
  return new Date(`${date}T12:00:00`).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

/** An item's when, as the chips show it: day and times, or null where there's no date. */
export function whenLabels(item: CaptureItem): { day: string | null; time: string | null } {
  if (item.type === "note" || !item.start) return { day: null, time: null };
  if (item.type === "task") return { day: dayLabel(item.start.slice(0, 10)), time: null };
  if (item.all_day) {
    const last = item.end && item.end > item.start ? item.end : null;
    return {
      day: last ? `${dayLabel(item.start)} – ${dayLabel(last)}` : dayLabel(item.start),
      time: "All day",
    };
  }
  const start = splitInstant(item.start);
  if (!item.end) return { day: dayLabel(start.date), time: showTime(start.time) };
  return { day: dayLabel(start.date), time: showTimes(start.time, splitInstant(item.end).time) };
}

export const TYPE_LABELS: Record<CaptureItemType, string> = {
  event: "Event",
  task: "Task",
  note: "Note",
};
