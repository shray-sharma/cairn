import type { CalendarEvent, Task, TaskRepeat } from "@cairn/shared";
import { describe, expect, it, test } from "vitest";
import { addDays, eventTime, eventTiming, picksChange, placeAt, repeatText } from "./tasks.ts";

const event = (overrides: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "e1",
  calendar_id: "c",
  title: "Dentist",
  all_day: false,
  busy_only: false,
  work: false,
  html_link: null,
  editable: false,
  recurring: false,
  start: "2027-01-11T16:00:00.000Z",
  end: "2027-01-11T16:45:00.000Z",
  ...overrides,
});

test("a change of picks is called after its task", () => {
  const tasks = ["a", "b", "c"].map((id) => ({ id, title: id.toUpperCase() }) as Task);
  expect(picksChange(tasks, ["a", "b"], ["c", "a", "b"])).toBe("C");
  expect(picksChange(tasks, ["a", "b"], ["b"])).toBe("A");
  expect(picksChange(tasks, ["a", "b"], ["b", "a"])).toBe("Order of picks");
});

describe("placeAt", () => {
  it("reorders, inserts and keeps the limit", () => {
    expect(placeAt(["a", "b", "c"], "c", 0, 3)).toEqual(["c", "a", "b"]);
    expect(placeAt(["a", "b", "c"], "a", 2, 3)).toEqual(["b", "c", "a"]);
    expect(placeAt(["a"], "b", 5, 3)).toEqual(["a", "b"]);
    expect(placeAt(["a", "b"], "a", -1, 3)).toEqual(["a", "b"]);
  });
});

describe("addDays", () => {
  it("steps calendar days, across months and DST changes", () => {
    expect(addDays("2027-01-31", 1)).toBe("2027-02-01");
    expect(addDays("2027-03-13", 1)).toBe("2027-03-14");
    expect(addDays("2027-03-14", 1)).toBe("2027-03-15");
    expect(addDays("2027-11-07", -7)).toBe("2027-10-31");
  });
});

describe("eventTiming", () => {
  it("says how soon, during, and nothing for past or far-off events", () => {
    const at = (time: string) =>
      eventTiming(event(), "2027-01-11", new Date(`2027-01-11T${time}:00.000Z`))?.replaceAll(
        "\u00A0",
        " ",
      );
    expect(at("14:30")).toMatch(/^in 1h 30m · until /);
    expect(at("14:55")).toMatch(/^in 1h 05m · until /);
    expect(at("15:00")).toMatch(/^in 1h · until /);
    expect(at("15:36")).toMatch(/^in 24 min · until /);
    expect(at("16:10")).toMatch(/^now · until /);
    expect(at("17:00")).toBeUndefined();
    expect(at("12:00")).toBeUndefined();
    expect(
      eventTiming(event({ all_day: true }), "2027-01-11", new Date("2027-01-11T15:36:00.000Z")),
    ).toBeNull();
  });
});

describe("an event that goes on into another day", () => {
  // Without a zone, an instant is this PC's own time.
  const train = event({ start: "2027-01-11T22:00:00", end: "2027-01-13T17:30:00" });

  it("says when it starts, then when it ends", () => {
    expect(["2027-01-11", "2027-01-12", "2027-01-13"].map((d) => eventTime(train, d))).toEqual([
      "10:00 PM",
      "All day",
      "to 5:30 PM",
    ]);
    expect(eventTime(train, "2027-01-13", true)).toBe("to 5:30 PM");
    expect(eventTime(event({ ...train, end: "2027-01-13T00:00:00" }), "2027-01-12")).toBe(
      "All day",
    );
  });

  it("keeps its start on the day before, which ends in the night", () => {
    const late = event({ start: "2027-01-12T01:30:00", end: "2027-01-12T02:30:00" });
    expect(eventTime(late, "2027-01-11")).toBe("1:30 AM");
    expect(eventTime(late, "2027-01-11", true)).toBe("1:30 – 2:30 AM");
  });

  it("only says that it's on, as its time says until when", () => {
    expect(eventTiming(train, "2027-01-13", new Date("2027-01-13T09:00:00"))).toBe("now");
  });
});

const repeatRule = (changes: Partial<TaskRepeat>): TaskRepeat => ({
  after_done: false,
  every: 1,
  unit: "week",
  weekdays: [],
  month_day: null,
  from: "2026-12-01",
  ...changes,
});

const said = (changes: Partial<TaskRepeat>, date: string | null = null) =>
  repeatText(repeatRule(changes), date);

describe("repeatText", () => {
  it("says which weekdays", () => {
    expect(said({ weekdays: [2] })).toBe("Every Tue");
    expect(said({ weekdays: [5, 1, 3] })).toBe("Every Mon, Wed, Fri");
    expect(said({ weekdays: [1, 2, 3, 4, 5] })).toBe("Every weekday");
    expect(said({ weekdays: [0, 1, 2, 3, 4, 5, 6] })).toBe("Every day");
    expect(said({ every: 2, weekdays: [4] })).toBe("Every 2 weeks on Thu");
  });

  it("says which day of the month, or of the year", () => {
    expect(said({ unit: "month", month_day: 1 })).toBe("Every month on the 1st");
    expect(said({ unit: "month", every: 3, month_day: 2 })).toBe("Every 3 months on the 2nd");
    expect(said({ unit: "month", month_day: 13 })).toBe("Every month on the 13th");
    expect(said({ unit: "month", month_day: 23 })).toBe("Every month on the 23rd");
    expect(said({ unit: "month", month_day: 31 })).toBe("Every month on the last day");
    expect(said({ unit: "month", every: 12, month_day: 1 }, "2027-03-01")).toBe(
      "Every year on Mar 1",
    );
    expect(said({ unit: "month", every: 12, month_day: 31 }, "2027-02-28")).toBe(
      "Every year on Feb 28",
    );
  });

  it("says how long after it's done", () => {
    const after = { after_done: true, from: null };
    expect(said({ ...after, unit: "day", every: 3 })).toBe("3 days after it's done");
    expect(said({ ...after, unit: "week" })).toBe("1 week after it's done");
    expect(said({ ...after, unit: "month", every: 2 })).toBe("2 months after it's done");
  });
});
