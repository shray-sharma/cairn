/**
 * The logical-date helper (SPEC §1.6, §4.4). Every date-dependent rule goes through here.
 *
 * A logical day runs from `boundaryHour` local time to the same hour the next day, so a 02:00
 * check-in belongs to the day before. Clients never do this math: the server sends them exact
 * instants (GET /api/schedule).
 */

/** `YYYY-MM-DD` */
export type LogicalDate = string;

type Wall = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** True if the runtime knows this IANA time zone. */
export function isValidTimeZone(timeZone: string): boolean {
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

function wallAt(ms: number, timeZone: string): Wall {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return {
    year: parts.year ?? 0,
    month: parts.month ?? 0,
    day: parts.day ?? 0,
    hour: parts.hour ?? 0,
    minute: parts.minute ?? 0,
    second: parts.second ?? 0,
  };
}

/** Local time minus UTC, in ms, at an instant. */
function offsetAt(ms: number, timeZone: string): number {
  const w = wallAt(ms, timeZone);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

function parseDate(date: LogicalDate): [number, number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Not a YYYY-MM-DD date: ${date}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function parseClock(time: string): [number, number] {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (!m) throw new Error(`Not an HH:MM time: ${time}`);
  return [Number(m[1]), Number(m[2])];
}

function formatDate(year: number, month: number, day: number): LogicalDate {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDays(date: LogicalDate, days: number): LogicalDate {
  const [y, m, d] = parseDate(date);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return formatDate(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/**
 * The instant a local wall-clock time happens on a calendar date.
 * - A time that doesn't exist (spring-forward gap) resolves to the first valid instant after it.
 * - A time that happens twice (fall-back) resolves to the first occurrence.
 */
export function zonedInstant(date: LogicalDate, time: string, timeZone: string): Date {
  const [y, mo, d] = parseDate(date);
  const [h, mi] = parseClock(time);
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  const before = offsetAt(naive - 12 * 3600_000, timeZone);
  const after = offsetAt(naive + 12 * 3600_000, timeZone);

  const matches = (ms: number) => {
    const w = wallAt(ms, timeZone);
    return w.year === y && w.month === mo && w.day === d && w.hour === h && w.minute === mi;
  };
  const candidates = [naive - before, naive - after].filter(matches);
  if (candidates.length > 0) return new Date(Math.min(...candidates));

  // In a gap: find the transition, the first instant on the new offset.
  let lo = naive - after;
  let hi = naive - before;
  if (lo > hi) [lo, hi] = [hi, lo];
  const loOffset = offsetAt(lo, timeZone);
  while (hi - lo > 1000) {
    const mid = Math.floor((lo + hi) / 2000) * 1000;
    if (offsetAt(mid, timeZone) === loOffset) lo = mid;
    else hi = mid;
  }
  return new Date(hi);
}

/** The logical date an instant belongs to. */
export function logicalDateOf(instant: Date, timeZone: string, boundaryHour: number): LogicalDate {
  const w = wallAt(instant.getTime(), timeZone);
  const calendar = formatDate(w.year, w.month, w.day);
  return w.hour < boundaryHour ? addDays(calendar, -1) : calendar;
}

/** When a logical day starts and ends. Days around DST changes are 23 or 25 hours. */
export function logicalDayBounds(
  date: LogicalDate,
  timeZone: string,
  boundaryHour: number,
): { start: Date; end: Date } {
  const clock = `${String(boundaryHour).padStart(2, "0")}:00`;
  return {
    start: zonedInstant(date, clock, timeZone),
    end: zonedInstant(addDays(date, 1), clock, timeZone),
  };
}

/**
 * The instant of a daily time within a logical day. Times before the boundary hour fall on the
 * next calendar date (the 02:00 check-in of Monday's logical day happens early Tuesday).
 */
export function instantInLogicalDay(
  date: LogicalDate,
  time: string,
  timeZone: string,
  boundaryHour: number,
): Date {
  const [h] = parseClock(time);
  return zonedInstant(h < boundaryHour ? addDays(date, 1) : date, time, timeZone);
}

/** `+HH:MM` / `-HH:MM`: the zone's offset from UTC at an instant. */
export function offsetString(instant: Date, timeZone: string): string {
  const minutes = Math.round(offsetAt(instant.getTime(), timeZone) / 60_000);
  const sign = minutes < 0 ? "-" : "+";
  const abs = Math.abs(minutes);
  return `${sign}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** An instant as local wall-clock time with its offset: `2027-01-12T19:00:00-05:00`. */
export function localIso(instant: Date, timeZone: string): string {
  const w = wallAt(instant.getTime(), timeZone);
  return `${formatDate(w.year, w.month, w.day)}T${pad2(w.hour)}:${pad2(w.minute)}:${pad2(w.second)}${offsetString(instant, timeZone)}`;
}
