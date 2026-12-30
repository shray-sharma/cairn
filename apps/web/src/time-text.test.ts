/* oxlint-disable no-underscore-dangle -- the shell's name for __CAIRN_HOUR12__ */
import { afterEach, describe, expect, it } from "vitest";
import {
  ageLabel,
  clock,
  clockRange,
  dotted,
  fromMinutes,
  parseTime,
  showTime,
  showTimes,
  toMinutes,
} from "./time-text.ts";

describe("parseTime", () => {
  it.each([
    ["9", "09:00"],
    ["930", "09:30"],
    ["9:30", "09:30"],
    ["9.30", "09:30"],
    ["21:30", "21:30"],
    ["2130", "21:30"],
    ["9:30p", "21:30"],
    ["9:30 PM", "21:30"],
    ["12am", "00:00"],
    ["12 pm", "12:00"],
    [" 7:05 a ", "07:05"],
  ])("reads %j as %s", (text, value) => {
    expect(parseTime(text)).toBe(value);
  });

  it.each(["", "25", "9:75", "13pm", "0am", "noon", "9:3"])("rejects %j", (text) => {
    expect(parseTime(text)).toBeNull();
  });
});

describe("showTime", () => {
  it("shows 12-hour times like clock()", () => {
    expect(showTime("00:15")).toBe("12:15 AM");
    expect(showTime("12:00")).toBe("12:00 PM");
    expect(showTime("21:30")).toBe("9:30 PM");
  });
});

describe("ranges", () => {
  it("say AM or PM once when both share it", () => {
    expect(showTimes("16:00", "16:45")).toBe("4:00 – 4:45 PM");
    expect(showTimes("11:30", "12:15")).toBe("11:30 AM – 12:15 PM");
  });
});

describe("where Windows has 24-hour times", () => {
  afterEach(() => {
    globalThis.__CAIRN_HOUR12__ = undefined;
  });

  it("shows them the same way", () => {
    globalThis.__CAIRN_HOUR12__ = false;
    expect(showTime("00:15")).toBe("00:15");
    expect(showTime("09:00")).toBe("09:00");
    expect(showTimes("16:00", "16:45")).toBe("16:00 – 16:45");
    // Without a zone, an instant is this PC's own time.
    expect(clock("2026-12-14T00:05:00")).toBe("00:05");
    expect(clockRange("2026-12-14T09:00:00", "2026-12-14T15:30:00")).toBe("09:00 – 15:30");
  });

  it("goes back to 12-hour times where it says so", () => {
    globalThis.__CAIRN_HOUR12__ = true;
    expect(clock("2026-12-14T15:30:00")).toBe("3:30 PM");
  });
});

describe("minutes", () => {
  it("round-trips", () => {
    expect(toMinutes("23:45")).toBe(1425);
    expect(fromMinutes(1425)).toBe("23:45");
    expect(toMinutes("24:00")).toBeNull();
  });
});

describe("dotted", () => {
  it("only has a space that breaks after a dot", () => {
    expect(dotted("in 1h 30m", "until 5:15 PM").split(" ")).toEqual([
      "in\u00A01h\u00A030m\u00A0·",
      "until\u00A05:15\u00A0PM",
    ]);
  });
});

describe("ageLabel", () => {
  it.each([
    [-5, "just now"],
    [59, "just now"],
    [60, "1 min ago"],
    [3599, "59 min ago"],
    [7200, "2h ago"],
    [86_400, "1 day ago"],
    [200_000, "2 days ago"],
  ])("%s seconds -> %s", (secs, expected) => {
    expect(ageLabel(secs)).toBe(expected);
  });
});
