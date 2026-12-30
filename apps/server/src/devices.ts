import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import type { Device, DeviceKind } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { checkins, devices, pairingCodes } from "./db/schema.ts";
import { codeItself, newPairingCode, newSetupKey, newToken, sha256 } from "./tokens.ts";

export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
/** How long the installer's key works: the app may first be opened days after the install. */
export const SETUP_KEY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** last_active_at is written at most this often per device. */
const TOUCH_INTERVAL_MS = 60 * 1000;

export type DeviceRow = typeof devices.$inferSelect;

export function toDevicePayload(row: DeviceRow): Device {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    created_at: row.createdAt,
    last_active_at: row.lastActiveAt,
  };
}

export function createPairingCode(db: Db, now: Date): { code: string; expiresAt: string } {
  const code = newPairingCode();
  return { code, expiresAt: storeCode(db, code, PAIRING_CODE_TTL_MS, now) };
}

/**
 * A pairing code for the installer, which leaves it in a file for the desktop app on the same PC.
 * A new one voids the ones before it that weren't used, but not the codes made for typing.
 */
export function createSetupKey(db: Db, now: Date): string {
  const key = newSetupKey();
  db.transaction((tx) => {
    for (const row of tx.select().from(pairingCodes).where(isNull(pairingCodes.usedAt)).all()) {
      // Only setup keys are valid for longer than a typed code.
      if (Date.parse(row.expiresAt) - Date.parse(row.createdAt) <= PAIRING_CODE_TTL_MS) continue;
      tx.delete(pairingCodes).where(eq(pairingCodes.codeHash, row.codeHash)).run();
    }
    storeCode(tx, key, SETUP_KEY_TTL_MS, now);
  });
  return key;
}

/** Keeps a code's hash. Returns when it expires. */
function storeCode(db: Db, code: string, ttlMs: number, now: Date): string {
  const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
  db.insert(pairingCodes)
    .values({
      codeHash: sha256(codeItself(code)),
      createdAt: now.toISOString(),
      expiresAt,
    })
    .run();
  return expiresAt;
}

const unused = (code: string) =>
  and(eq(pairingCodes.codeHash, sha256(codeItself(code))), isNull(pairingCodes.usedAt));

/** Whether a device could still be connected with a code. */
export const isCodeOpen = (db: Db, code: string, now: Date): boolean =>
  db
    .select()
    .from(pairingCodes)
    .where(and(unused(code), gt(pairingCodes.expiresAt, now.toISOString())))
    .get() !== undefined;

/** Whether any code made for typing, or for a link, still works. */
export const isAnyCodeOpen = (db: Db, now: Date): boolean =>
  db
    .select()
    .from(pairingCodes)
    .where(and(isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, now.toISOString())))
    .all()
    // An installer's key works for longer, and nobody is waiting with that.
    .some((row) => Date.parse(row.expiresAt) - now.getTime() <= PAIRING_CODE_TTL_MS);

/** Makes a code useless, unless it was already used. */
export function voidCode(db: Db, code: string): void {
  db.delete(pairingCodes).where(unused(code)).run();
}

/** Uses up a valid code and creates the device. Returns null if the code is wrong, used or expired. */
export function redeemPairingCode(
  db: Db,
  input: { code: string; name: string; kind: DeviceKind },
  now: Date,
): { deviceId: string; token: string } | null {
  const codeHash = sha256(codeItself(input.code));
  const nowIso = now.toISOString();

  return db.transaction((tx) => {
    const row = tx
      .select()
      .from(pairingCodes)
      .where(
        and(
          eq(pairingCodes.codeHash, codeHash),
          isNull(pairingCodes.usedAt),
          gt(pairingCodes.expiresAt, nowIso),
        ),
      )
      .get();
    if (!row) return null;

    const deviceId = randomUUID();
    const token = newToken();
    tx.insert(devices)
      .values({
        id: deviceId,
        name: input.name,
        kind: input.kind,
        tokenHash: sha256(token),
        createdAt: nowIso,
      })
      .run();
    tx.update(pairingCodes)
      .set({ usedAt: nowIso, deviceId })
      .where(eq(pairingCodes.codeHash, codeHash))
      .run();
    return { deviceId, token };
  });
}

/** The active (not revoked) device for a bearer token, touching last_active_at. */
export function authenticate(db: Db, token: string, now: Date): DeviceRow | null {
  const row = db
    .select()
    .from(devices)
    .where(and(eq(devices.tokenHash, sha256(token)), isNull(devices.revokedAt)))
    .get();
  if (!row) return null;

  const last = row.lastActiveAt ? Date.parse(row.lastActiveAt) : 0;
  // Also write when the stored time is in the future (the clock was set back).
  if (now.getTime() - last >= TOUCH_INTERVAL_MS || now.getTime() < last) {
    const lastActiveAt = now.toISOString();
    db.update(devices).set({ lastActiveAt }).where(eq(devices.id, row.id)).run();
    return { ...row, lastActiveAt };
  }
  return row;
}

/** Every device there's been, removed ones too. */
export function listDevices(db: Db): DeviceRow[] {
  return db.select().from(devices).orderBy(desc(devices.createdAt)).all();
}

/** The devices that can connect, newest first. */
export function activeDevices(db: Db): DeviceRow[] {
  return db
    .select()
    .from(devices)
    .where(isNull(devices.revokedAt))
    .orderBy(desc(devices.createdAt))
    .all();
}

/**
 * Removes a device: its token stops working at once, and a check-in it was asking is free for
 * another device to ask. Returns false if no active device has that id.
 */
export function revokeDevice(db: Db, id: string, now: Date): boolean {
  const revokedAt = now.toISOString();
  return db.transaction((tx) => {
    const result = tx
      .update(devices)
      .set({ revokedAt })
      .where(and(eq(devices.id, id), isNull(devices.revokedAt)))
      .run();
    if (result.changes === 0) return false;
    tx.update(checkins)
      .set({ releasedAt: revokedAt })
      .where(
        and(
          eq(checkins.deliveredTo, id),
          eq(checkins.status, "pending"),
          isNull(checkins.releasedAt),
        ),
      )
      .run();
    return true;
  });
}
