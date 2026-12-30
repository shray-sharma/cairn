import type { HistoryDay } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { dayList } from "./day-list.ts";
import { addDays } from "./tasks.ts";

/** Every day from `first` to `last`, with something recorded only on `recorded`. */
function days(first: string, last: string, recorded: string[]): HistoryDay[] {
  const out: HistoryDay[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    out.push({
      logical_date: date,
      checkins: [],
      basics_done: recorded.includes(date) ? ["Teeth"] : [],
      tasks_done: [],
      screen_time: null,
      phone_screen_time: null,
      games: [],
      notes: [],
      imported: [],
      imported_done: [],
      journal: [],
    } as unknown as HistoryDay);
  }
  return out;
}

/** "Nov 30: 12-04, 11-30..12-03" for a week, "gap 10-24..12-03" for a gap. */
const read = (first: string, last: string, recorded: string[], today = last) =>
  dayList(days(first, last, recorded), today).map((b) =>
    b.kind === "gap"
      ? `gap ${b.first.slice(5)}..${b.last.slice(5)}`
      : `${b.monday.slice(5)}: ${b.rows
          .map((r) =>
            r.kind === "day"
              ? r.day.logical_date.slice(5)
              : `${r.first.slice(5)}..${r.last.slice(5)}`,
          )
          .join(", ")}`,
  );

describe("dayList", () => {
  it("makes one gap of a long empty stretch, its part weeks included", () => {
    expect(
      read("2026-10-21", "2026-12-06", ["2026-10-21", "2026-10-23", "2026-12-04", "2026-12-06"]),
    ).toEqual([
      "11-30: 12-06, 12-05..12-05, 12-04",
      "gap 10-24..12-03",
      "10-19: 10-23, 10-22..10-22, 10-21",
    ]);
  });

  it("keeps a shorter stretch in its weeks, split where they meet", () => {
    // Tue, Nov 17 to Sat, Nov 28: 12 days, but no whole week.
    expect(read("2026-11-16", "2026-11-29", ["2026-11-16", "2026-11-29"])).toEqual([
      "11-23: 11-29, 11-23..11-28",
      "11-16: 11-17..11-22, 11-16",
    ]);
  });

  it("counts exactly Monday to Sunday as a whole week", () => {
    expect(read("2026-11-15", "2026-11-23", ["2026-11-15", "2026-11-23"])).toEqual([
      "11-23: 11-23",
      "gap 11-16..11-22",
      "11-09: 11-15",
    ]);
  });

  it("always shows today, and a gap can run to the start of the range", () => {
    expect(read("2026-11-19", "2026-12-14", ["2026-12-13"])).toEqual([
      "12-14: 12-14",
      "12-07: 12-13",
      "gap 11-19..12-12",
    ]);
  });

  it("is only today with nothing recorded before it", () => {
    expect(read("2026-11-19", "2026-12-14", [])).toEqual(["12-14: 12-14"]);
    expect(read("2026-11-19", "2026-12-16", ["2026-12-16"])).toEqual(["12-14: 12-16"]);
  });

  it("isn't thrown off by the clocks changing", () => {
    // 2026-11-01 is the Sunday the clocks go back.
    expect(read("2026-10-25", "2026-11-02", ["2026-10-25", "2026-11-02"])).toEqual([
      "11-02: 11-02",
      "gap 10-26..11-01",
      "10-19: 10-25",
    ]);
  });
});
