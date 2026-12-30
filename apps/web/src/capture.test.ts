import type { CaptureItem } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import {
  joinInstant,
  nextDay,
  splitInstant,
  whenLabels,
  withAllDay,
  withTimes,
  withType,
} from "./capture.ts";

const event: CaptureItem = {
  type: "event",
  title: "Dinner",
  start: "2027-01-12T19:00:00-05:00",
  end: null,
  all_day: false,
  date_confidence: "high",
  date_reasoning: null,
  notes: null,
};

/** This machine's offset on a date, formatted like joinInstant's. */
function offsetOn(date: string, time: string) {
  const minutes = -new Date(`${date}T${time}:00`).getTimezoneOffset();
  const abs = Math.abs(minutes);
  return `${minutes < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

describe("capture editing", () => {
  it("splits an instant as written and joins with this PC's offset", () => {
    expect(splitInstant("2027-01-12T19:00:00-05:00")).toEqual({
      date: "2027-01-12",
      time: "19:00",
    });
    expect(joinInstant("2027-07-01", "08:30")).toBe(
      `2027-07-01T08:30:00${offsetOn("2027-07-01", "08:30")}`,
    );
  });

  it("rolls the end to the next day when it isn't after the start", () => {
    const late = withTimes(event, "2027-01-12", "22:00", "01:00");
    expect(late.end?.slice(0, 16)).toBe("2027-01-13T01:00");
    expect(withTimes(event, "2027-01-12", "19:00", "").end).toBeNull();
    expect(nextDay("2027-12-31")).toBe("2028-01-01");
  });

  it("keeps the day when switching type or all-day", () => {
    expect(withType(event, "task", "2027-01-11")).toMatchObject({
      type: "task",
      start: "2027-01-12",
      end: null,
    });
    expect(withType(event, "note", "2027-01-11")).toMatchObject({ start: null, end: null });
    const undatedTask = { ...event, type: "task" as const, start: null };
    expect(withType(undatedTask, "event", "2027-01-11")).toMatchObject({
      type: "event",
      all_day: true,
      start: "2027-01-11",
    });

    const allDay = withAllDay(event, true);
    expect(allDay).toMatchObject({ all_day: true, start: "2027-01-12", end: null });
    expect(withAllDay(allDay, false).start?.slice(0, 16)).toBe("2027-01-12T09:00");
  });

  it("labels the when for the chips", () => {
    expect(whenLabels(event)).toEqual({ day: "Tue, Jan 12", time: "7:00 PM" });
    expect(whenLabels({ ...event, end: "2027-01-12T21:30:00-05:00" }).time).toBe("7:00 – 9:30 PM");
    expect(
      whenLabels({ ...event, start: "2027-01-12T11:00:00-05:00", end: "2027-01-12T13:00:00-05:00" })
        .time,
    ).toBe("11:00 AM – 1:00 PM");
    expect(whenLabels({ ...event, all_day: true, start: "2027-01-12", end: "2027-01-14" })).toEqual(
      {
        day: "Tue, Jan 12 – Thu, Jan 14",
        time: "All day",
      },
    );
    expect(whenLabels({ ...event, type: "task", start: null })).toEqual({ day: null, time: null });
  });
});
