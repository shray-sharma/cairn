import type { CalendarEvent } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { newEventTimes, nextHalfHour, timedEntries, type Entry, type Gap } from "./event-layout.ts";

// Times are UTC: the layout works on instants, never on the PC's zone.
const at = (hhmm: string) => `2027-01-11T${hhmm}:00.000Z`;
const event = (id: string, from: string, to: string, all_day = false): CalendarEvent => ({
  id,
  calendar_id: "c",
  title: id,
  all_day,
  busy_only: false,
  work: false,
  start: all_day ? from : at(from),
  end: all_day ? to : at(to),
  html_link: null,
  editable: true,
  recurring: false,
});

/** The entries as short strings: an event's id, a gap's start, "now" for the line alone. */
const shape = (entries: Entry[]) =>
  entries.map((x) =>
    x.kind === "event"
      ? x.event.id
      : x.kind === "now"
        ? "now"
        : `${x.place}${x.now ? "*" : ""}:${x.start?.toISOString().slice(11, 16) ?? "-"}`,
  );
const gaps = (entries: Entry[]) => entries.filter((x): x is Gap => x.kind === "gap");

describe("timedEntries", () => {
  it("puts a gap only where there's free time, starting at the latest end", () => {
    const entries = timedEntries(
      [
        event("a", "12:00", "13:00"),
        event("b", "13:00", "14:00"),
        event("c", "13:30", "15:00"),
        event("d", "16:00", "17:00"),
        event("holiday", "2027-01-11", "2027-01-12", true),
      ],
      null,
    );
    expect(shape(entries)).toEqual(["lead:-", "a", "b", "c", "between:15:00", "d", "end:17:00"]);
  });

  it("starts a gap after the longest earlier event, not the one just before", () => {
    const entries = timedEntries(
      [
        event("long", "09:00", "17:00"),
        event("short", "10:00", "11:00"),
        event("late", "18:00", "19:00"),
      ],
      null,
    );
    expect(shape(entries)).toEqual([
      "lead:-",
      "long",
      "short",
      "between:17:00",
      "late",
      "end:19:00",
    ]);
  });

  it("leaves the time empty on an empty day", () => {
    expect(shape(timedEntries([], null))).toEqual(["end:-"]);
  });

  it("today, makes the gap that holds now the now line, from the next half hour", () => {
    const events = [event("a", "12:00", "13:00"), event("b", "16:00", "17:00")];
    expect(shape(timedEntries(events, new Date(at("14:10"))))).toEqual([
      "lead:-",
      "a",
      "between*:14:30",
      "b",
      "end:17:00",
    ]);
    expect(shape(timedEntries(events, new Date(at("09:00"))))).toEqual([
      "lead*:09:00",
      "a",
      "between:13:00",
      "b",
      "end:17:00",
    ]);
    expect(shape(timedEntries(events, new Date(at("20:05"))))).toEqual([
      "lead:-",
      "a",
      "between:13:00",
      "b",
      "end*:20:30",
    ]);
    expect(shape(timedEntries([], new Date(at("20:05"))))).toEqual(["end*:20:30"]);
  });

  it("starts at now when the half hour would reach the next event", () => {
    const events = [event("a", "12:00", "13:00"), event("b", "14:20", "15:00")];
    expect(shape(timedEntries(events, new Date(at("14:07"))))).toContain("between*:14:07");
  });

  it("marks now on its own during an event, before what comes after it", () => {
    const events = [
      event("a", "12:00", "13:00"),
      event("b", "13:00", "14:00"),
      event("c", "16:00", "17:00"),
    ];
    expect(shape(timedEntries(events, new Date(at("12:30"))))).toEqual([
      "lead:-",
      "a",
      "now",
      "b",
      "between:14:00",
      "c",
      "end:17:00",
    ]);
    expect(shape(timedEntries(events, new Date(at("13:30"))))).toEqual([
      "lead:-",
      "a",
      "b",
      "now",
      "between:14:00",
      "c",
      "end:17:00",
    ]);
  });

  it("fades events that have ended", () => {
    const entries = timedEntries(
      [event("a", "12:00", "13:00"), event("b", "13:00", "14:00")],
      new Date(at("13:30")),
    );
    expect(entries.flatMap((x) => (x.kind === "event" ? [x.past] : []))).toEqual([true, false]);
  });
});

describe("newEventTimes", () => {
  it("makes an hour, ending by the next event", () => {
    const [, between, end] = gaps(
      timedEntries([event("a", "12:00", "13:00"), event("b", "13:30", "15:00")], null),
    );
    expect(newEventTimes(between!)).toEqual({
      start: new Date(at("13:00")),
      end: new Date(at("13:30")),
    });
    expect(newEventTimes(end!)).toEqual({
      start: new Date(at("15:00")),
      end: new Date(at("16:00")),
    });
  });

  it("has no time above the first event", () => {
    const [lead] = gaps(timedEntries([event("a", "12:00", "13:00")], null));
    expect(newEventTimes(lead!)).toBeNull();
  });
});

describe("nextHalfHour", () => {
  it("rounds up to the half hour, keeping one already on it", () => {
    expect(nextHalfHour(new Date(at("13:10")))).toEqual(new Date(at("13:30")));
    expect(nextHalfHour(new Date(at("13:30")))).toEqual(new Date(at("13:30")));
    expect(nextHalfHour(new Date(at("13:31")))).toEqual(new Date(at("14:00")));
  });
});
