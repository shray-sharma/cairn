import { describe, expect, it } from "vitest";
import { settings } from "./db/schema.ts";
import {
  changeSettings,
  DEFAULT_SETTINGS,
  everyCheckin,
  getSettings,
  putSettings,
  startDayBoundaryChange,
} from "./settings.ts";
import { testConnection } from "./test-helpers.ts";
import { logicalDateOf } from "./time/logical-date.ts";

const setup = () => testConnection();

const ny = { ...DEFAULT_SETTINGS, timezone: "America/New_York", day_boundary_hour: 5 };

describe("startDayBoundaryChange", () => {
  it("switches once the time has come, not before", () => {
    const { db } = setup();
    putSettings(db, changeSettings(ny, { day_boundary_hour: 7 }, new Date("2027-01-12T04:00:00Z")));
    expect(startDayBoundaryChange(db, new Date("2027-01-12T11:59:00Z"))).toBe(false);
    expect(getSettings(db).day_boundary_hour).toBe(5);
    expect(startDayBoundaryChange(db, new Date("2027-01-12T12:00:00Z"))).toBe(true);
    expect(getSettings(db)).toMatchObject({ day_boundary_hour: 7, day_boundary_next: null });
  });
});

describe("changeSettings: a new day boundary waits for the next one", () => {
  // 2027-01-11 23:00 in New York: logical day 2027-01-11 under the 05:00 rule.
  const now = new Date("2027-01-12T04:00:00Z");

  it("a later hour starts at that hour tomorrow", () => {
    const next = changeSettings(ny, { day_boundary_hour: 7 }, now);
    expect(next.day_boundary_hour).toBe(5);
    // 07:00 New York on Jan 12.
    expect(next.day_boundary_next).toEqual({ hour: 7, from: "2027-01-12T12:00:00.000Z" });
  });

  it("an earlier hour starts at the old one, where both rules agree", () => {
    const next = changeSettings(ny, { day_boundary_hour: 3 }, now);
    expect(next.day_boundary_next).toEqual({ hour: 3, from: "2027-01-12T10:00:00.000Z" });
  });

  it("at the switch, both rules already give the next day, so no time is in two days or none", () => {
    for (const hour of [0, 3, 7, 12]) {
      const next = changeSettings(ny, { day_boundary_hour: hour }, now).day_boundary_next;
      const from = new Date(next?.from ?? "");
      expect(logicalDateOf(from, ny.timezone, 5)).toBe("2027-01-12");
      expect(logicalDateOf(from, ny.timezone, hour)).toBe("2027-01-12");
      // Just before it, the old rule still runs and never jumps back.
      expect(logicalDateOf(new Date(from.getTime() - 60_000), ny.timezone, 5) <= "2027-01-12").toBe(
        true,
      );
    }
  });

  it("asking for the current hour cancels it; other changes keep it", () => {
    const waiting = changeSettings(ny, { day_boundary_hour: 7 }, now);
    const later = new Date(now.getTime() + 3600_000);
    const kept = changeSettings(waiting, { checkin_times: { morning: "10:00" } }, later);
    expect(kept.day_boundary_next).toEqual(waiting.day_boundary_next);
    expect(kept.checkin_times).toEqual({ ...ny.checkin_times, morning: "10:00" });
    expect(changeSettings(waiting, { day_boundary_hour: 7 }, later)).toEqual(waiting);
    expect(changeSettings(waiting, { day_boundary_hour: 5 }, now).day_boundary_next).toBeNull();
  });

  it("waits for the boundary where you are when the time zone changes too", () => {
    const waiting = changeSettings(ny, { day_boundary_hour: 7 }, now);
    const moved = changeSettings(waiting, { timezone: "America/Los_Angeles" }, now);
    // 07:00 in Los Angeles on Jan 12.
    expect(moved.day_boundary_next).toEqual({ hour: 7, from: "2027-01-12T15:00:00.000Z" });
  });

  it("finds the switch across a DST change", () => {
    // 2027-03-13 22:00 New York (EST); clocks go forward at 02:00 on Mar 14.
    const next = changeSettings(ny, { day_boundary_hour: 6 }, new Date("2027-03-14T03:00:00Z"));
    // 06:00 EDT on Mar 14.
    expect(next.day_boundary_next?.from).toBe("2027-03-14T10:00:00.000Z");
  });
});

const store = (db: ReturnType<typeof setup>["db"], value: object) =>
  db
    .insert(settings)
    .values({ key: "app", value: JSON.stringify(value) })
    .run();

describe("what's stored", () => {
  it("takes one switch from before M17 as every check-in's, and keeps it for a rollback", () => {
    const { db } = setup();
    const { checkins_since: _, ...old } = ny;
    const from = "2026-12-04T05:00:00.000Z";
    store(db, { ...old, checkins_from: from });
    expect(getSettings(db)).toEqual({ ...ny, checkins_since: everyCheckin(from) });

    const now = new Date("2027-01-12T04:00:00Z");
    putSettings(db, changeSettings(getSettings(db), { checkins_on: { morning: false } }, now));
    expect(getSettings(db).checkins_since).toEqual({ ...everyCheckin(from), morning: null });
    const kept: unknown = JSON.parse(db.select().from(settings).get()?.value ?? "");
    expect(kept).toMatchObject({ checkins_from: from });
  });

  it("falls back to the defaults where it can't be read", () => {
    const { db } = setup();
    store(db, { timezone: 5 });
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });
});
