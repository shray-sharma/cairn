import { describe, expect, it } from "vitest";
import { computeAlerts, offsiteAlerts } from "./alerts.ts";
import { isBackupDue, isCheckDue, parseOffsiteLog } from "./backup.ts";
import { appEvents, devices } from "./db/schema.ts";
import { noteTailscale } from "./settings.ts";
import { testConnection } from "./test-helpers.ts";

function setup() {
  const conn = testConnection();
  const record = (at: string, ok: boolean, kind = "backup") =>
    conn.db
      .insert(appEvents)
      .values({ at, kind, payload: JSON.stringify({ ok }) })
      .run();
  const pair = (createdAt: string) =>
    conn.db
      .insert(devices)
      .values({ id: "d1", name: "PC", kind: "desktop", tokenHash: "h1", createdAt })
      .run();
  return { db: conn.db, record, pair };
}

const ON = { configured: true, remind: true, since: null };
const OFF = { ...ON, configured: false };

// 20:00 EST on 2027-01-11 is 2027-01-12T01:00Z.
const TONIGHT = "2027-01-12T01:00:00.000Z";

describe("isBackupDue", () => {
  it("runs right away when there has never been a backup", () => {
    const { db } = setup();
    expect(isBackupDue(db, new Date("2027-01-11T15:00:00.000Z"))).toBe(true);
  });

  it("runs nightly at 20:00, once", () => {
    const { db, record } = setup();
    record("2027-01-11T12:00:00.000Z", true); // a catch-up run this morning
    expect(isBackupDue(db, new Date("2027-01-12T00:59:00.000Z"))).toBe(false);
    expect(isBackupDue(db, new Date(TONIGHT))).toBe(true);
    record(TONIGHT, true);
    expect(isBackupDue(db, new Date("2027-01-12T03:00:00.000Z"))).toBe(false);
  });

  it("catches up after the PC was off, retrying hourly on failure", () => {
    const { db, record } = setup();
    record("2027-01-09T01:00:00.000Z", true); // two days ago
    const morning = new Date("2027-01-11T14:00:00.000Z");
    expect(isBackupDue(db, morning)).toBe(true);
    record(morning.toISOString(), false);
    expect(isBackupDue(db, new Date("2027-01-11T14:30:00.000Z"))).toBe(false);
    expect(isBackupDue(db, new Date("2027-01-11T15:00:00.000Z"))).toBe(true);
  });
});

const at = (day: number, hour = 1) => new Date(Date.UTC(2027, 0, day, hour));

describe("isCheckDue", () => {
  it("waits for the first backup, then for 30 days", () => {
    const { db, record } = setup();
    expect(isCheckDue(db, at(1))).toBe(false);
    record(at(1).toISOString(), false);
    expect(isCheckDue(db, at(1))).toBe(false);
    record(at(1, 2).toISOString(), true);
    expect(isCheckDue(db, at(1, 2))).toBe(true);
    record(at(1, 2).toISOString(), true, "backup_check");
    expect(isCheckDue(db, at(31, 1))).toBe(false);
    expect(isCheckDue(db, at(31, 2))).toBe(true);
  });

  it("tries again a day after one that failed", () => {
    const { db, record } = setup();
    record(at(1).toISOString(), true);
    record(at(1).toISOString(), false, "backup_check");
    expect(isCheckDue(db, at(2, 0))).toBe(false);
    expect(isCheckDue(db, at(2, 1))).toBe(true);
  });
});

describe("alerts", () => {
  const now = new Date("2027-01-11T15:00:00.000Z");

  it("reports backups that aren't set up, a week after the first device was paired", () => {
    const { db, pair } = setup();
    expect(computeAlerts(db, { backups: OFF, now })).toEqual([]);
    pair("2027-01-04T15:00:00.000Z");
    expect(computeAlerts(db, { backups: OFF, now })).toEqual([]);
    const later = new Date(now.getTime() + 1);
    expect(computeAlerts(db, { backups: OFF, now: later })).toEqual([
      {
        id: "backup_not_configured",
        message: "Backups aren't set up. That's in Settings on the PC.",
        since: null,
      },
    ]);
    expect(computeAlerts(db, { backups: { ...OFF, remind: false }, now: later })).toEqual([]);
  });

  it("reports a backup that couldn't be opened, until one could", () => {
    const { db, record } = setup();
    record("2027-01-11T01:00:00.000Z", true);
    record("2027-01-11T01:01:00.000Z", false, "backup_check");
    expect(computeAlerts(db, { backups: ON, now })).toEqual([
      {
        id: "backup_failed",
        message: "The last backup couldn't be opened.",
        since: "2027-01-11T01:01:00.000Z",
      },
    ]);
    // Not about the folder they go to now.
    const moved = { ...ON, since: "2027-01-11T02:00:00.000Z" };
    expect(computeAlerts(db, { backups: moved, now })).toEqual([]);
    record("2027-01-11T14:00:00.000Z", true, "backup_check");
    expect(computeAlerts(db, { backups: ON, now })).toEqual([]);
  });

  it("reports a failed or stale backup", () => {
    const { db, record } = setup();
    record("2027-01-08T01:00:00.000Z", true);
    expect(computeAlerts(db, { backups: ON, now })).toEqual([
      {
        id: "backup_stale",
        message: "Last backup was 3 days ago.",
        since: "2027-01-08T01:00:00.000Z",
      },
    ]);
    record("2027-01-11T01:00:00.000Z", false);
    expect(computeAlerts(db, { backups: ON, now }).map((a) => a.id)).toEqual(["backup_failed"]);
  });

  it("reports a phone that hasn't synced in a day", () => {
    const { db, record } = setup();
    record("2027-01-11T01:00:00.000Z", true);
    const phone = {
      id: "p1",
      name: "Phone",
      kind: "phone" as const,
      tokenHash: "h",
      createdAt: "2027-01-01T00:00:00.000Z",
      lastActiveAt: "2027-01-10T14:00:00.000Z",
    };
    db.insert(devices).values(phone).run();
    // At home only, being away for a day or two is normal.
    expect(computeAlerts(db, { backups: ON, now })).toEqual([]);
    const later = new Date("2027-01-13T14:00:00.001Z");
    expect(
      computeAlerts(db, { backups: ON, now: later }).filter((a) => a.id === "phone_not_synced"),
    ).toEqual([
      {
        id: "phone_not_synced",
        message: "The phone hasn't synced in 3 days.",
        since: phone.lastActiveAt,
      },
    ]);
    noteTailscale(db, now);
    expect(computeAlerts(db, { backups: ON, now })).toEqual([
      {
        id: "phone_not_synced",
        message: "The phone hasn't synced in a day.",
        since: phone.lastActiveAt,
      },
    ]);
    db.update(devices).set({ lastActiveAt: "2027-01-11T12:00:00.000Z" }).run();
    expect(computeAlerts(db, { backups: ON, now })).toEqual([]);
  });

  it("reads the off-site log and reports a missing, failed or stale copy", () => {
    const log = [
      "2027-01-05T21:30:02 copied (robocopy 1)",
      "garbage",
      "2027-01-06T21:30:05 Drive folder not found: F:\\Google Drive",
    ].join("\r\n");
    const status = parseOffsiteLog(log);
    expect(status.last?.ok).toBe(false);
    expect(status.lastOkAt).toBe(new Date("2027-01-05T21:30:02").toISOString());
    expect(offsiteAlerts(status, now).map((a) => a.id)).toEqual(["offsite_failed"]);

    const ok = parseOffsiteLog("2027-01-05T21:30:02 copied (robocopy 1)\n");
    const [stale] = offsiteAlerts(ok, now);
    expect(stale?.id).toBe("offsite_stale");
    expect(stale?.message).toMatch(/^Last off-site backup was \d+ days ago\.$/);
    expect(stale?.since).toBe(ok.lastOkAt);
    expect(
      offsiteAlerts(parseOffsiteLog(`${now.toISOString().slice(0, 19)} copied (robocopy 0)`), now),
    ).toEqual([]);
    expect(offsiteAlerts(null, now).map((a) => a.id)).toEqual(["offsite_missing"]);
    expect(offsiteAlerts(parseOffsiteLog(""), now).map((a) => a.id)).toEqual(["offsite_missing"]);
  });
});
