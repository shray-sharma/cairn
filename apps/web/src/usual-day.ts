// A new server's first settings from one usual day: when it ends, and when to ask. Pure, so odd
// days can be tested: night work, bed after noon, hardly any time awake.
import type { Settings } from "@cairn/shared";
import { fromMinutes, toMinutes } from "./time-text.ts";

const DAY = 24 * 60;
/** The most a day end can be: noon (Settings.day_boundary_hour). */
const LATEST_END_H = 12;
const EARLIEST_END_H = 3;

export type UsualDay = {
  dayEnd: Settings["day_boundary_hour"];
  times: Settings["checkin_times"];
};

/**
 * `wake` and `bed` are "HH:MM". Everything is counted in minutes from the midnight before getting
 * up, so bed at 12:30 AM is 24:30, and the day ends after that, on the next date.
 *
 * The four times come out in order, between getting up and the day's end. That's also the order the
 * server asks in: it puts a time from before the day's end on the next date.
 */
export function usualDay(wake: string, bed: string): UsualDay {
  const up = toMinutes(wake) ?? 0;
  const down = up + (((toMinutes(bed) ?? 0) - up + DAY) % DAY || DAY);

  const endHour =
    Math.min(
      Math.max(Math.ceil((down + 120) / 60), 24 + EARLIEST_END_H),
      24 + Math.min(Math.floor(up / 60), LATEST_END_H),
    ) - 24;
  const end = DAY + endHour * 60;

  // An hour after getting up, 2 hours before bed and 1.5 after it, moved closer where the day
  // ends sooner than that or is too short for it.
  const morning = up + 60;
  const evening = Math.max(Math.min(down - 120, end - 60), morning + 60);
  const late = Math.max(Math.min(down + 90, end - 30), evening + 30);
  const afternoon = Math.floor((morning + evening) / 2 / 30) * 30;

  return {
    dayEnd: endHour,
    times: {
      morning: fromMinutes(morning % DAY),
      afternoon: fromMinutes(afternoon % DAY),
      evening: fromMinutes(evening % DAY),
      late_night: fromMinutes(late % DAY),
    },
  };
}
