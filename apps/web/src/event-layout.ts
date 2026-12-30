// How a day's events are laid out in the week column and the day's Schedule (SPEC 4.3): all-day
// events at the top, then the timed ones in order, with a quiet divider where there's free time
// between them. Every gap is also where a new event can be made: it starts when the time before
// it is free.
import type { CalendarEvent } from "@cairn/shared";

const HOUR_MS = 3_600_000;
const HALF_HOUR_MS = HOUR_MS / 2;

/**
 * Free time before the next event, after the last one, or above the first. `start`: where a new
 * event made here begins (null: above the first event or on an empty day, the time is left
 * empty). `next`: the start of the event after it, which caps a new event's end.
 */
export type Gap = {
  kind: "gap";
  key: string;
  /** When the free time begins: the latest end before it (null above the first event). */
  from: Date | null;
  start: Date | null;
  next: Date | null;
  /** lead: above the first event. between: between two events. end: after the last (or all). */
  place: "lead" | "between" | "end";
  /** The now line marks it (today): it starts at the next half hour. */
  now: boolean;
};

export type Entry =
  | { kind: "event"; event: CalendarEvent; past: boolean }
  | Gap
  /** Now, during an event (no free time to start one in). */
  | { kind: "now" };

/** The next half hour at or after `now` (1:10 → 1:30, 1:30 → 1:30). */
export function nextHalfHour(now: Date): Date {
  return new Date(Math.ceil(now.getTime() / HALF_HOUR_MS) * HALF_HOUR_MS);
}

const makeGap = (place: Gap["place"], from: number | null, next: number | null): Gap => ({
  kind: "gap",
  key: `${place}-${from ?? "top"}`,
  from: from === null ? null : new Date(from),
  // Above the first event, or on an empty day, the time is left empty.
  start: from === null ? null : new Date(from),
  next: next === null ? null : new Date(next),
  place,
  now: false,
});
/**
 * The timed events of a day with their gaps. A gap is free time: the next event starts after
 * every earlier one has ended (back-to-back or overlapping events have none), and it starts at
 * the latest end. `now` is given for today only: the gap that holds it is the now line, and a new
 * event there starts at the next half hour; if now is during an event, the line stands alone.
 */
export function timedEntries(events: CalendarEvent[], now: Date | null): Entry[] {
  const timed = events
    .filter((e) => !e.all_day)
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const at = now?.getTime() ?? null;
  const entries: Entry[] = [];

  let latestEnd: number | null = null;
  for (const e of timed) {
    const start = Date.parse(e.start);
    if (latestEnd === null) entries.push(makeGap("lead", null, start));
    else if (start > latestEnd) entries.push(makeGap("between", latestEnd, start));
    entries.push({ kind: "event", event: e, past: at !== null && Date.parse(e.end) <= at });
    latestEnd = Math.max(latestEnd ?? -Infinity, Date.parse(e.end));
  }
  entries.push(makeGap("end", latestEnd, null));
  if (at === null) return entries;

  const holder = entries.find(
    (x): x is Gap =>
      x.kind === "gap" &&
      (x.from === null || at >= x.from.getTime()) &&
      (x.next === null || at < x.next.getTime()),
  );
  if (holder) {
    holder.now = true;
    const half = nextHalfHour(new Date(at)).getTime();
    // Too close to the next event for the half hour: from now, to the minute.
    const next = holder.next?.getTime() ?? Infinity;
    holder.start = new Date(half < next ? half : Math.floor(at / 60_000) * 60_000);
  } else {
    // During an event: the line goes before whatever comes after now.
    const after = entries.findIndex((x) =>
      x.kind === "event"
        ? Date.parse(x.event.start) > at
        : x.kind === "gap" && x.from !== null && x.from.getTime() > at,
    );
    entries.splice(after === -1 ? entries.length : after, 0, { kind: "now" });
  }
  return entries;
}

/** A new event in a gap: from its start, an hour long, ending by the next event. */
export function newEventTimes(gap: Gap): { start: Date; end: Date } | null {
  if (!gap.start) return null;
  const hour = gap.start.getTime() + HOUR_MS;
  const end = gap.next ? Math.min(hour, gap.next.getTime()) : hour;
  return { start: gap.start, end: new Date(end) };
}
