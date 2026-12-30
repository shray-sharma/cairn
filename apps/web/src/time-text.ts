// Times typed by hand, for TimeInput: "9", "930", "9:30", "9.30", "9:30p", "9:30 pm", "21:30".
// Values are 24-hour "HH:MM", as the API and <input type="time"> use. And how long ago something was.

const pad = (n: number) => String(n).padStart(2, "0");

/** "HH:MM" from minutes after midnight. */
export const fromMinutes = (m: number) => `${pad(Math.floor(m / 60) % 24)}:${pad(m % 60)}`;

/** Minutes after midnight from "HH:MM", or null. */
export function toMinutes(value: string): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h < 24 && min < 60 ? h * 60 + min : null;
}

/* oxlint-disable no-underscore-dangle -- the shell's name for it */
declare global {
  /** Set by the desktop shell before the page loads: whether Windows shows 12-hour times. */
  // oxlint-disable-next-line no-var -- only `var` declares a property of globalThis
  var __CAIRN_HOUR12__: boolean | undefined;
}

/** Times are shown as Windows shows them: "9:30 PM", or "21:30". Without word from it, 12-hour. */
const hour12 = () => globalThis.__CAIRN_HOUR12__ !== false;
/* oxlint-enable no-underscore-dangle */

/** "9:30 AM" for "09:30"; the same "09:30" where Windows has 24-hour times. */
export function showTime(value: string): string {
  const m = toMinutes(value);
  if (m === null || !hour12()) return value;
  const h = Math.floor(m / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${pad(m % 60)} ${h < 12 ? "AM" : "PM"}`;
}

/** "4:00 – 4:45 PM" when both share AM or PM, "11:30 AM – 12:15 PM" across noon, "16:00 – 16:45". */
export function showTimes(from: string, to: string): string {
  const a = showTime(from);
  const b = showTime(to);
  const sameHalf = hour12() && a.slice(-2) === b.slice(-2);
  return `${sameHalf ? a.slice(0, -3) : a} – ${b}`;
}

/** An instant's "HH:MM" in this PC's time zone. */
export function localTime(iso: string): string {
  const d = new Date(iso);
  return fromMinutes(d.getHours() * 60 + d.getMinutes());
}

/** "4:00 PM" in this PC's time zone. */
export const clock = (iso: string) => showTime(localTime(iso));

/** "4:00 – 4:45 PM" in this PC's time zone. */
export const clockRange = (start: string, end: string) =>
  showTimes(localTime(start), localTime(end));

/** "HH:MM" from what was typed, or null if it isn't a time. Without AM/PM it's read as 24-hour. */
export function parseTime(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/\s+/g, "");
  const m = /^(\d{1,2})(?:[:.h]?(\d{2}))?(a|am|p|pm)?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const half = m[3]?.[0];
  if (min > 59) return null;
  if (half) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (half === "p" ? 12 : 0);
  } else if (h > 23) {
    return null;
  }
  return `${pad(h)}:${pad(min)}`;
}

/** With a dot between. Where a line breaks, it's after one of them. */
export const dotted = (...parts: string[]) =>
  parts.map((p) => p.replaceAll(" ", "\u00A0")).join("\u00A0· ");

/** 40 → "just now", 600 → "10 min ago", 7200 → "2h ago", 200000 → "2 days ago". */
export function ageLabel(secs: number): string {
  if (secs < 60) return "just now";
  if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
  if (secs < 86_400) return `${Math.floor(secs / 3600)}h ago`;
  const days = Math.floor(secs / 86_400);
  return days === 1 ? "1 day ago" : `${days} days ago`;
}
