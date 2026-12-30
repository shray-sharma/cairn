import { describe, expect, it } from "vitest";
import {
  authenticate,
  createPairingCode,
  createSetupKey,
  redeemPairingCode,
  SETUP_KEY_TTL_MS,
} from "./devices.ts";
import { testConnection } from "./test-helpers.ts";

describe("authenticate", () => {
  it("rewrites last_active_at that is in the future (clock set back)", () => {
    const { db } = testConnection();
    const ahead = new Date("2026-12-04T16:00:00.000Z");
    const { code } = createPairingCode(db, ahead);
    const paired = redeemPairingCode(db, { code, name: "PC", kind: "desktop" }, ahead);
    expect(paired).not.toBeNull();
    expect(authenticate(db, paired!.token, ahead)?.lastActiveAt).toBe(ahead.toISOString());

    const corrected = new Date("2026-12-04T15:00:00.000Z");
    expect(authenticate(db, paired!.token, corrected)?.lastActiveAt).toBe(corrected.toISOString());
  });
});

const now = new Date("2026-12-04T15:00:00.000Z");
const after = (ms: number) => new Date(now.getTime() + ms);
const days = (n: number) => n * 24 * 60 * 60 * 1000;

function setup() {
  const { db } = testConnection();
  const pairs = (code: string, at: Date) =>
    redeemPairingCode(db, { code, name: "PC", kind: "desktop" }, at) !== null;
  return { db, pairs };
}

describe("the setup key", () => {
  it("pairs once", () => {
    const { db, pairs } = setup();
    const key = createSetupKey(db, now);
    expect(key).toMatch(/^[2-9A-HJKMNP-TV-Z]{24}$/);
    expect(pairs(key, after(days(3)))).toBe(true);
    expect(pairs(key, after(days(3)))).toBe(false);
  });

  it("works for 30 days", () => {
    const { db, pairs } = setup();
    expect(SETUP_KEY_TTL_MS).toBe(days(30));
    const key = createSetupKey(db, now);
    expect(pairs(key, after(days(30)))).toBe(false);
    expect(pairs(key, after(days(30) - 1))).toBe(true);
  });

  it("voids the one before it, but not a code made for typing", () => {
    const { db, pairs } = setup();
    const { code } = createPairingCode(db, now);
    const old = createSetupKey(db, now);
    const key = createSetupKey(db, after(1000));
    expect(pairs(old, after(2000))).toBe(false);
    expect(pairs(code, after(2000))).toBe(true);
    expect(pairs(key, after(2000))).toBe(true);
  });

  it("can be made again after the last one was used", () => {
    const { db, pairs } = setup();
    expect(pairs(createSetupKey(db, now), now)).toBe(true);
    expect(pairs(createSetupKey(db, after(1000)), after(1000))).toBe(true);
  });
});
