import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { firstRepeat, nextRepeat } from "./repeat.ts";
import { TaskRepeat } from "./schemas/tasks.ts";

type Case = { name: string; repeat: unknown; date: string; next: string; first: string };
const cases = JSON.parse(
  readFileSync(new URL("../repeat-cases.json", import.meta.url), "utf8"),
) as Case[];

describe("repeat dates", () => {
  it.each(cases)("$name", ({ repeat, date, next, first }) => {
    const rule = TaskRepeat.parse(repeat);
    expect(nextRepeat(rule, date)).toBe(next);
    expect(firstRepeat(rule, date)).toBe(first);
  });

  it("refuses rules that don't say which days", () => {
    const weekly = {
      after_done: false,
      every: 1,
      unit: "week",
      weekdays: [2],
      month_day: null,
      from: "2027-01-05",
    };
    expect(TaskRepeat.safeParse(weekly).success).toBe(true);
    for (const wrong of [
      { weekdays: [] },
      { weekdays: [2, 2] },
      { every: 13 },
      { unit: "day" },
      { unit: "month" },
      { month_day: 5 },
      { from: null },
      { after_done: true },
    ]) {
      expect(TaskRepeat.safeParse({ ...weekly, ...wrong }).success).toBe(false);
    }
  });
});
