import type { Basic, HistoryDay } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { weekOf, weekRange } from "./tasks.ts";
import { hasAnything, lastWeekOf, reviewWeek } from "./week-review.ts";

const basic = (id: string, sort: number): Basic => ({
  id,
  label: id,

  active: true,
  sort,
});

/** Only the fields the review reads; the rest of a day doesn't matter here. */
function day(date: string, more: Record<string, unknown> = {}): HistoryDay {
  return {
    logical_date: date,
    checkins: [],
    imported: [],
    basic_ids: [],
    basic_ids_done: [],
    games: [],
    ...more,
  } as unknown as HistoryDay;
}

describe("weeks", () => {
  it("start on Monday", () => {
    expect(weekOf("2026-12-14")).toBe("2026-12-14"); // a Monday
    expect(weekOf("2026-12-20")).toBe("2026-12-14"); // its Sunday
    expect(lastWeekOf("2026-12-17")).toBe("2026-12-07");
  });

  it("read as their days", () => {
    expect(weekRange("2026-12-07")).toBe("Dec 7 – 13");
    expect(weekRange("2026-11-30")).toBe("Nov 30 – Dec 6");
  });
});

describe("reviewWeek", () => {
  const start = "2026-12-07";

  it("gives each day's mood, each basic's days and the games, for that week only", () => {
    const days = [
      day("2026-12-06", { basic_ids: ["b"], basic_ids_done: ["b"] }), // the week before
      day("2026-12-07", {
        checkins: [{ mood: 4 }, { mood: 2 }],
        basic_ids: ["a", "b"],
        basic_ids_done: ["a"],
        games: [{ name: "Valheim", started_at: "x", minutes: 90, worth_it: "yes" }],
      }),
      day("2026-12-09", { basic_ids: ["a", "b"], basic_ids_done: ["a", "b"] }),
    ];
    const r = reviewWeek(start, days, [basic("b", 1), basic("a", 0), basic("new", 2)]);
    expect(r.moods.map((m) => [m.day, m.mood])).toEqual([
      ["Mon", 3],
      ["Tue", null],
      ["Wed", null],
      ["Thu", null],
      ["Fri", null],
      ["Sat", null],
      ["Sun", null],
    ]);
    expect(r.basics).toEqual([
      { id: "a", label: "a", done: 2, of: 2, days: [true, null, true, null, null, null, null] },
      { id: "b", label: "b", done: 1, of: 2, days: [false, null, true, null, null, null, null] },
    ]);
    expect(r.games.map((g) => [g.name, g.minutes, g.worth.yes])).toEqual([["Valheim", 90, 1]]);
    expect(hasAnything(r)).toBe(true);
  });

  it("an empty week has nothing to look back on", () => {
    const r = reviewWeek(start, [day("2026-12-08", { basic_ids: ["a"] })], [basic("a", 0)]);
    expect(r.basics).toMatchObject([{ id: "a", done: 0, of: 1 }]);
    expect(hasAnything(r)).toBe(false);
  });
});
