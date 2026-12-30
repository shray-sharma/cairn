import type { HistoryDay } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import {
  chartPoints,
  measureValue,
  moodText,
  weekPoints,
  type ChartPoint,
} from "./HistoryChart.tsx";

describe("moodText", () => {
  it("says the average's nearest word, then the range when it varied", () => {
    expect(moodText({ mood: 3.4, moodMin: 2, moodMax: 5, answers: 3 })).toBe(
      "Meh · Bad to Great · 3 check-ins",
    );
    expect(moodText({ mood: 3.6, moodMin: 3, moodMax: 4, answers: 2 })).toBe(
      "Good · Meh to Good · 2 check-ins",
    );
    expect(moodText({ mood: 1, moodMin: 1, moodMax: 1, answers: 1 })).toBe("Awful");
    expect(moodText({ mood: null, moodMin: null, moodMax: null, answers: 0 })).toBe("No check-ins");
  });

  it("names the app an imported mood came from", () => {
    expect(moodText({ mood: 4, moodMin: 4, moodMax: 4, answers: 1, moodFrom: "Daylio" })).toBe(
      "Good · Daylio",
    );
  });

  it("says a week's range is its days'", () => {
    const week = { mood: 3.4, moodMin: 2.2, moodMax: 4.6, answers: 14 };
    expect(moodText(week, true)).toBe("Meh · days from Bad to Great · 14 check-ins");
    // Days that differ by less than a word have no range to name.
    expect(moodText({ ...week, moodMin: 3, moodMax: 3.4 }, true)).toBe("Meh · 14 check-ins");
  });
});

const point = (date: string, over: Partial<ChartPoint> = {}): ChartPoint => ({
  date,
  mood: null,
  moodMin: null,
  moodMax: null,
  answers: 0,
  moodFrom: null,
  screen: null,
  basics: 0,
  basicsTotal: null,
  basicsFrom: null,
  tasks: 0,
  events: null,
  ...over,
});
const mood = (m: number, answers = 1) => ({ mood: m, moodMin: 1, moodMax: 5, answers });

describe("weekPoints", () => {
  it("groups days Monday to Sunday, across the clocks going back", () => {
    // 2026-11-01 is the Sunday the clocks change.
    const days = ["2026-10-31", "2026-11-01", "2026-11-02", "2026-11-08", "2026-11-09"];
    expect(weekPoints(days.map((d) => point(d))).map((w) => w.date)).toEqual([
      "2026-10-26",
      "2026-11-02",
      "2026-11-09",
    ]);
  });

  it("averages the days, each counting once, and ranges from the lowest day to the highest", () => {
    const [week] = weekPoints([
      point("2026-12-07", mood(2, 3)),
      point("2026-12-08", mood(4)),
      point("2026-12-09"),
    ]);
    expect(week).toMatchObject({ mood: 3, moodMin: 2, moodMax: 4, answers: 4 });
  });

  it("leaves out days with nothing recorded instead of counting them as 0", () => {
    const [week] = weekPoints([
      point("2026-12-07"),
      point("2026-12-08", { screen: 100, events: 3, basics: 3, basicsTotal: 4, tasks: 1 }),
      point("2026-12-09", { screen: 201, events: 0, basics: 2, basicsTotal: 4 }),
    ]);
    expect(week).toMatchObject({
      screen: 151,
      events: 1.5,
      basics: 2.5,
      basicsTotal: 4,
      tasks: 0.3,
    });
  });

  it("is a gap with no check-ins, and names each app once", () => {
    const [empty, imported] = weekPoints([
      point("2026-12-07", { tasks: 2 }),
      point("2026-12-14", { ...mood(4), moodFrom: "Daylio", basics: 2, basicsFrom: "Finch" }),
      point("2026-12-15", { ...mood(5), moodFrom: "Daylio" }),
    ]);
    expect(empty).toMatchObject({ mood: null, moodMin: null, screen: null, events: null });
    expect(imported).toMatchObject({
      moodFrom: "Daylio",
      basics: 2,
      basicsTotal: null,
      basicsFrom: "Finch",
    });
  });
});

describe("measureValue", () => {
  it("is null with nothing recorded, and 0 when there was something to count", () => {
    const before = point("2026-08-17");
    expect(measureValue(before, "screen")).toBeNull();
    expect(measureValue(before, "events")).toBeNull();
    expect(measureValue(before, "basics")).toBeNull();

    const quiet = point("2026-12-14", { screen: 0, events: 0, basicsTotal: 4 });
    expect(measureValue(quiet, "screen")).toBe("0m");
    expect(measureValue(quiet, "events")).toBe("0 events");
    expect(measureValue(quiet, "basics")).toBe("0 of 4 basics");
    // Imported goals count, though the day's total isn't known.
    expect(measureValue(point("2026-09-10", { basics: 2 }), "basics")).toBe("2 basics");
  });
});

describe("chartPoints", () => {
  it("counts every phone category in the screen total", () => {
    const day = {
      logical_date: "2027-01-11",
      checkins: [],
      basics_done: [],
      tasks_done: [],
      imported: [],
      imported_done: [],
      events: null,
      screen_time: null,
      phone_screen_time: {
        games: 60,
        youtube: 600,
        twitch: 300,
        browser: 300,
        social: 120,
        video: 0,
        other: 60,
      },
    } as unknown as HistoryDay;
    expect(chartPoints([day])[0]?.screen).toBe(24);
  });

  it("puts imported moods on the line and imported goals with the basics", () => {
    const day = {
      logical_date: "2026-09-10",
      checkins: [],
      basics_done: ["Teeth"],
      tasks_done: [],
      events: null,
      screen_time: null,
      phone_screen_time: null,
      imported: [{ source: "daylio", at: "2026-09-11T00:00:00Z", mood: 5, tags: [], note: null }],
      imported_done: [{ source: "finch", label: "Stretch" }],
    } as unknown as HistoryDay;
    expect(chartPoints([day])[0]).toMatchObject({
      mood: 5,
      moodFrom: "Daylio",
      basics: 2,
      basicsFrom: "Finch",
    });
  });
});
