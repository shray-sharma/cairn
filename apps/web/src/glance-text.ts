// Text for the Glance window (SPEC 4.9): the agenda and screen time.
import type { CalendarDay, CalendarEvent } from "@cairn/shared";
import { minutesText } from "./ui.tsx";

/** "2h 05m", "40m", "0m". */
export const duration = minutesText;

export type AgendaDay = { date: string; events: CalendarEvent[] };

/**
 * The coming events by day, like the phone's Agenda widget (SPEC 4.11): from today on, today's
 * finished events dropped, days with none left out. `hideWork` leaves out work calendars' events.
 */
export function agenda(
  days: CalendarDay[],
  today: string,
  now: Date,
  hideWork = false,
): AgendaDay[] {
  const t = now.getTime();
  return days
    .filter((d) => d.logical_date >= today)
    .map((d) => ({
      date: d.logical_date,
      events: d.events.filter(
        (e) =>
          !(hideWork && e.work) && (d.logical_date !== today || e.all_day || Date.parse(e.end) > t),
      ),
    }))
    .filter((d) => d.events.length > 0);
}

/** "Mon" and "14" for a `YYYY-MM-DD` day. */
export function dayLabel(date: string): { weekday: string; day: number } {
  const [y, m, d] = date.split("-").map(Number);
  const local = new Date(y ?? 0, (m ?? 1) - 1, d ?? 1);
  return { weekday: local.toLocaleDateString("en-US", { weekday: "short" }), day: local.getDate() };
}

/** "3 more today", "1 more tomorrow", "2 more on Thu": the events of a day that didn't fit. */
export function moreEvents(count: number, date: string, today: string): string {
  if (date === today) return `${count} more today`;
  const tomorrow = Date.parse(date) - Date.parse(today) === 86_400_000;
  return `${count} more ${tomorrow ? "tomorrow" : `on ${dayLabel(date).weekday}`}`;
}
