import { describe, expect, it } from "vitest";
import {
  addDays,
  instantInLogicalDay,
  isValidTimeZone,
  logicalDateOf,
  logicalDayBounds,
  zonedInstant,
} from "./logical-date.ts";

const NY = "America/New_York";
const at = (iso: string) => new Date(iso);

describe("logicalDateOf", () => {
  it("puts times before 05:00 on the previous day", () => {
    // 2027-01-12 04:59 EST = 09:59Z; 05:00 EST = 10:00Z
    expect(logicalDateOf(at("2027-01-12T09:59:59Z"), NY, 5)).toBe("2027-01-11");
    expect(logicalDateOf(at("2027-01-12T10:00:00Z"), NY, 5)).toBe("2027-01-12");
  });

  it("handles month and year edges", () => {
    // 2027-01-01 03:00 EST belongs to 2026-12-31
    expect(logicalDateOf(at("2027-01-01T08:00:00Z"), NY, 5)).toBe("2026-12-31");
  });

  it("uses local time, not UTC", () => {
    // 23:30 EST on Jan 11 is already Jan 12 in UTC
    expect(logicalDateOf(at("2027-01-12T04:30:00Z"), NY, 5)).toBe("2027-01-11");
  });

  it("respects a different boundary hour", () => {
    expect(logicalDateOf(at("2027-01-12T06:30:00Z"), NY, 0)).toBe("2027-01-12");
  });
});

describe("zonedInstant", () => {
  it("converts ordinary times", () => {
    expect(zonedInstant("2027-01-12", "11:00", NY).toISOString()).toBe("2027-01-12T16:00:00.000Z");
    expect(zonedInstant("2027-07-12", "11:00", NY).toISOString()).toBe("2027-07-12T15:00:00.000Z");
  });

  it("moves a time in the spring-forward gap to the first valid instant after it", () => {
    // 2027-03-14: 02:00 EST jumps to 03:00 EDT (07:00Z)
    expect(zonedInstant("2027-03-14", "02:00", NY).toISOString()).toBe("2027-03-14T07:00:00.000Z");
    expect(zonedInstant("2027-03-14", "02:30", NY).toISOString()).toBe("2027-03-14T07:00:00.000Z");
    expect(zonedInstant("2027-03-14", "03:00", NY).toISOString()).toBe("2027-03-14T07:00:00.000Z");
  });

  it("uses the first occurrence of a repeated time at fall-back", () => {
    // 2027-11-07: 01:00–02:00 happens twice; first is EDT (UTC-4)
    expect(zonedInstant("2027-11-07", "01:30", NY).toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(zonedInstant("2027-11-07", "02:00", NY).toISOString()).toBe("2027-11-07T07:00:00.000Z");
  });
});

describe("instantInLogicalDay", () => {
  it("puts the 02:00 slot on the next calendar date", () => {
    expect(instantInLogicalDay("2027-01-11", "02:00", NY, 5).toISOString()).toBe(
      "2027-01-12T07:00:00.000Z",
    );
    expect(instantInLogicalDay("2027-01-11", "21:00", NY, 5).toISOString()).toBe(
      "2027-01-12T02:00:00.000Z",
    );
  });

  it("fires the spring-forward 02:00 slot at 03:00, still on the previous logical day", () => {
    const slot = instantInLogicalDay("2027-03-13", "02:00", NY, 5);
    expect(slot.toISOString()).toBe("2027-03-14T07:00:00.000Z");
    expect(logicalDateOf(slot, NY, 5)).toBe("2027-03-13");
  });

  it("fires the fall-back 01:30 slot once, at the first occurrence", () => {
    const slot = instantInLogicalDay("2027-11-06", "01:30", NY, 5);
    expect(slot.toISOString()).toBe("2027-11-07T05:30:00.000Z");
    expect(logicalDateOf(slot, NY, 5)).toBe("2027-11-06");
  });
});

describe("logicalDayBounds", () => {
  it("is 23 hours on the spring-forward day and 25 on the fall-back day", () => {
    const spring = logicalDayBounds("2027-03-13", NY, 5);
    expect(spring.end.getTime() - spring.start.getTime()).toBe(23 * 3600_000);
    const fall = logicalDayBounds("2027-11-06", NY, 5);
    expect(fall.end.getTime() - fall.start.getTime()).toBe(25 * 3600_000);
  });
});

describe("helpers", () => {
  it("adds days across months and leap years", () => {
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-03-01", -1)).toBe("2027-02-28");
  });

  it("validates time zones", () => {
    expect(isValidTimeZone(NY)).toBe(true);
    expect(isValidTimeZone("Mars/Olympus")).toBe(false);
  });
});
