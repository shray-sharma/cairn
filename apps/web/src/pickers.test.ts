import { describe, expect, it } from "vitest";
import { quickPicks } from "./pickers.tsx";

const picks = (today: string, range = false) =>
  Object.fromEntries(quickPicks(today, range).map((q) => [q.label, [q.start, q.end]]));

describe("date quick picks", () => {
  it("on a Wednesday: tomorrow, the coming weekend, the next Monday", () => {
    expect(picks("2026-12-02")).toEqual({
      Today: ["2026-12-02", null],
      Tomorrow: ["2026-12-03", null],
      "This weekend": ["2026-12-05", null],
      "Next week": ["2026-12-07", null],
    });
  });

  it("a range takes the whole weekend", () => {
    expect(picks("2026-12-02", true)["This weekend"]).toEqual(["2026-12-05", "2026-12-06"]);
  });

  it("on a Saturday the weekend is today", () => {
    expect(picks("2026-12-05", true)["This weekend"]).toEqual(["2026-12-05", "2026-12-06"]);
  });

  it("on a Sunday the weekend is today alone, and next week is tomorrow", () => {
    expect(picks("2026-12-06", true)["This weekend"]).toEqual(["2026-12-06", null]);
    expect(picks("2026-12-06")["Next week"]).toEqual(["2026-12-07", null]);
  });

  it("on a Monday next week is a week out", () => {
    expect(picks("2026-12-07")["Next week"]).toEqual(["2026-12-14", null]);
  });

  it("crosses months and years", () => {
    expect(picks("2026-12-31")).toMatchObject({
      Tomorrow: ["2027-01-01", null],
      "This weekend": ["2027-01-02", null],
      "Next week": ["2027-01-04", null],
    });
  });
});
