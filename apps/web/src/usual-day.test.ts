import { SetupRequest } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { fromMinutes, toMinutes } from "./time-text.ts";
import { usualDay, type UsualDay } from "./usual-day.ts";

const read = ({ dayEnd, times: t }: UsualDay) =>
  [dayEnd, t.morning, t.afternoon, t.evening, t.late_night].join(" ");

describe("usualDay", () => {
  it.each([
    ["the ones it starts with", "08:00", "00:30", "3 09:00 15:30 22:30 02:00"],
    ["bed at 9 PM", "05:00", "21:00", "3 06:00 12:30 19:00 22:30"],
    ["bed at 4 AM", "12:00", "04:00", "6 13:00 19:30 02:00 05:30"],
    ["a night worker, asleep 9 AM to 5 PM", "17:00", "09:00", "11 18:00 00:30 07:00 10:30"],
    ["up before 3 AM: the day ends as they get up", "02:15", "18:00", "2 03:15 09:30 16:00 19:30"],
    ["bed just before getting up", "08:00", "07:30", "8 09:00 19:00 05:30 07:30"],
    ["bed as they get up", "08:00", "08:00", "8 09:00 19:30 06:00 07:30"],
    ["bed after noon: the day can't end later", "22:00", "14:00", "12 23:00 05:00 11:00 11:30"],
    ["hardly awake", "08:00", "09:00", "3 09:00 09:30 10:00 10:30"],
  ])("%s", (_, wake, bed, expected) => {
    expect(read(usualDay(wake, bed))).toBe(expected);
  });

  it("is always valid, and asks in order within one day", () => {
    const wrong: string[] = [];
    for (let up = 0; up < 1440; up += 5) {
      for (let down = 0; down < 1440; down += 5) {
        const day = usualDay(fromMinutes(up), fromMinutes(down));
        const { dayEnd, times } = day;
        const valid =
          SetupRequest.shape.day_boundary_hour.safeParse(dayEnd).success &&
          SetupRequest.shape.checkin_times.safeParse(times).success &&
          dayEnd * 60 <= up;
        // As the server places them: minutes after the day began, at the day end's hour.
        const at = (t: string) => (toMinutes(t)! - dayEnd * 60 + 1440) % 1440;
        const order = [up, times.morning, times.afternoon, times.evening, times.late_night].map(
          (t) => at(typeof t === "number" ? fromMinutes(t) : t),
        );
        const inOrder = order.every((t, i) => i === 0 || t > (order[i - 1] ?? 0));
        if (!valid || !inOrder) wrong.push(`${fromMinutes(up)} ${fromMinutes(down)}: ${read(day)}`);
      }
    }
    expect(wrong).toEqual([]);
  });
});
