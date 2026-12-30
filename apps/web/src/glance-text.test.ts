import type { CalendarDay, CalendarEvent } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { agenda, dayLabel, duration, moreEvents } from "./glance-text.ts";

const event = (title: string, start: string, end: string, all_day = false): CalendarEvent => ({
  id: title,
  calendar_id: "c",
  title,
  all_day,
  busy_only: false,
  work: false,
  html_link: null,
  editable: false,
  recurring: false,
  start,
  end,
});

describe("duration", () => {
  it("shows minutes, then hours with padded minutes", () => {
    expect(duration(0)).toBe("0m");
    expect(duration(40)).toBe("40m");
    expect(duration(125)).toBe("2h 05m");
  });
});

// Local times, so clock() reads them back the same in any time zone.
const at = (h: number, m = 0) => new Date(2027, 0, 11, h, m).toISOString();

const day = (logical_date: string, events: CalendarEvent[]): CalendarDay => ({
  logical_date,
  events,
  tasks: [],
});

describe("agenda", () => {
  const days = [
    day("2027-01-10", [event("Yesterday", at(9), at(10))]),
    day("2027-01-11", [
      event("Holiday", "2027-01-11", "2027-01-12", true),
      event("Standup", at(9), at(9, 15)),
      event("Planning", at(16), at(16, 45)),
    ]),
    day("2027-01-12", []),
    day("2027-01-13", [event("Dentist", at(10), at(11))]),
  ];

  it("drops past days, today's finished events and empty days", () => {
    const result = agenda(days, "2027-01-11", new Date(2027, 0, 11, 12));
    expect(result.map((d) => [d.date, d.events.map((e) => e.title)])).toEqual([
      ["2027-01-11", ["Holiday", "Planning"]],
      ["2027-01-13", ["Dentist"]],
    ]);
  });

  it("can leave out work events, and the days left empty", () => {
    const review = { ...event("Review", at(10, 30), at(11)), id: "b", work: true };
    const withWork = [...days, day("2027-01-14", [review])];
    expect(agenda(withWork, "2027-01-11", new Date(2027, 0, 11, 12)).at(-1)?.date).toBe(
      "2027-01-14",
    );
    expect(agenda(withWork, "2027-01-11", new Date(2027, 0, 11, 12), true).at(-1)?.date).toBe(
      "2027-01-13",
    );
  });

  it("labels a day with its weekday and date", () => {
    expect(dayLabel("2027-01-11")).toEqual({ weekday: "Mon", day: 11 });
  });
});

it("says which day has more events", () => {
  expect(moreEvents(3, "2026-12-31", "2026-12-31")).toBe("3 more today");
  expect(moreEvents(1, "2027-01-01", "2026-12-31")).toBe("1 more tomorrow");
  expect(moreEvents(2, "2027-01-02", "2026-12-31")).toBe("2 more on Sat");
});
