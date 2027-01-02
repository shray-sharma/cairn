import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import type { AnswerRequest, Checkin, ScheduleSlot, Slot } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { appEvents, audio, checkins, devices } from "./db/schema.ts";
import {
  CHECKIN_TTL_MS,
  isAsked,
  SCHEDULE_HORIZON_DAYS,
  slotInstant,
  slotsBetween,
} from "./schedule.ts";
import { getSettings, type StoredSettings } from "./settings.ts";

/**
 * Reasons were sent as ids before they became editable (2026-12-14); an answer queued offline on
 * an older app may still carry one. Stored as text, like migration 0012 did for older answers.
 */
const LEGACY_TAGS: Record<string, string> = {
  gaming: "Gaming",
  scrolling: "Scrolling",
  work: "Work",
  cant_sleep: "Can't sleep",
  other: "Other",
};

export type CheckinRow = typeof checkins.$inferSelect;

/** A client's timer may fire a little early (clock drift); accept it. */
const EARLY_TOLERANCE_MS = 2 * 60 * 1000;

/**
 * A PC or a browser that Cairn is open on asks the server something every 25 s, and `authenticate`
 * notes that once a minute. After this long without, it's off, asleep or closed.
 */
const SILENT_MS = 3 * 60 * 1000;

/** Whether the PC that's asking this check-in has gone without letting go of it. Phones are quiet. */
function holderIsGone(tx: Pick<Db, "select">, deviceId: string, now: Date): boolean {
  const holder = tx.select().from(devices).where(eq(devices.id, deviceId)).get();
  if (holder?.kind !== "desktop" || holder.lastActiveAt === null) return false;
  return now.getTime() - Date.parse(holder.lastActiveAt) >= SILENT_MS;
}

const expiresAt = (row: CheckinRow) =>
  new Date(Date.parse(row.scheduledAt) + CHECKIN_TTL_MS).toISOString();

export function toCheckinPayload(row: CheckinRow): Checkin {
  return {
    id: row.id,
    slot: row.slot,
    logical_date: row.logicalDate,
    scheduled_at: row.scheduledAt,
    expires_at: expiresAt(row),
    status: row.status,
    delivered_to: row.deliveredTo,
    released_at: row.releasedAt,
    responded_at: row.respondedAt,
    mood: row.mood,
    energy: row.energy,
    late_night: row.lateNight,
    tags: row.tags ? (JSON.parse(row.tags) as string[]) : [],
    note: row.note,
  };
}

function findCheckin(db: Db, slot: Slot, logicalDate: string): CheckinRow | undefined {
  return db
    .select()
    .from(checkins)
    .where(and(eq(checkins.slot, slot), eq(checkins.logicalDate, logicalDate)))
    .get();
}

/**
 * The record for a slot, created if it's due and doesn't exist yet. Null if the slot isn't due, or
 * isn't asked: it's off, or was when it was due. Created already `expired` if its window has passed.
 */
export function ensureCheckin(
  db: Db,
  settings: StoredSettings,
  slot: Slot,
  logicalDate: string,
  now: Date,
  { evenIfOff = false } = {},
): CheckinRow | null {
  const at = slotInstant(settings, slot, logicalDate);
  if (at.getTime() > now.getTime() + EARLY_TOLERANCE_MS) return null;
  if (!evenIfOff && !isAsked(settings, slot, at.getTime())) return null;

  const expired = now.getTime() >= at.getTime() + CHECKIN_TTL_MS;
  db.insert(checkins)
    .values({
      id: randomUUID(),
      slot,
      logicalDate,
      scheduledAt: at.toISOString(),
      status: expired ? "expired" : "pending",
    })
    .onConflictDoNothing()
    .run();
  return findCheckin(db, slot, logicalDate) ?? null;
}

/**
 * Creates the records for slots that have come due (including ones missed while the server was
 * down, which are created as `expired`, not delivered) and expires unanswered ones. Idempotent;
 * runs every minute and at startup.
 */
export function runCheckinTick(db: Db, now: Date): void {
  const settings = getSettings(db);
  const since = new Date(now.getTime() - SCHEDULE_HORIZON_DAYS * 24 * 3600_000);
  const due = slotsBetween(settings, since, new Date(now.getTime() + 1));
  db.transaction((tx) => {
    for (const s of due) ensureCheckin(tx, settings, s.slot, s.logical_date, now);
    const cutoff = new Date(now.getTime() - CHECKIN_TTL_MS).toISOString();
    tx.update(checkins)
      .set({ status: "expired" })
      .where(and(eq(checkins.status, "pending"), lte(checkins.scheduledAt, cutoff)))
      .run();
  });
}

export type ClaimResult = { kind: "not_due" } | { kind: "ok"; claimed: boolean; row: CheckinRow };

/**
 * First device wins. The holder claiming again is fine, also after it let go of it, as a browser does
 * when its page is loaded again; a released check-in moves to the caller, and so does one that a PC
 * has that's gone.
 */
export function claimCheckin(
  db: Db,
  input: { slot: Slot; logicalDate: string; deviceId: string },
  now: Date,
): ClaimResult {
  return db.transaction((tx) => {
    const settings = getSettings(tx);
    const row = ensureCheckin(tx, settings, input.slot, input.logicalDate, now);
    if (!row) return { kind: "not_due" };
    if (row.status !== "pending") return { kind: "ok", claimed: false, row };
    if (row.deliveredTo === input.deviceId) {
      if (row.releasedAt) {
        tx.update(checkins).set({ releasedAt: null }).where(eq(checkins.id, row.id)).run();
      }
      return { kind: "ok", claimed: true, row: { ...row, releasedAt: null } };
    }
    if (
      row.deliveredTo !== null &&
      row.releasedAt === null &&
      !holderIsGone(tx, row.deliveredTo, now)
    ) {
      return { kind: "ok", claimed: false, row };
    }

    const nowIso = now.toISOString();
    if (row.deliveredTo !== null) {
      tx.insert(appEvents)
        .values({
          at: nowIso,
          deviceId: input.deviceId,
          kind: "checkin_handoff",
          payload: JSON.stringify({ checkin_id: row.id, from: row.deliveredTo }),
        })
        .run();
    }
    tx.update(checkins)
      .set({ deliveredTo: input.deviceId, deliveredAt: nowIso, releasedAt: null })
      .where(eq(checkins.id, row.id))
      .run();
    return {
      kind: "ok",
      claimed: true,
      row: { ...row, deliveredTo: input.deviceId, deliveredAt: nowIso, releasedAt: null },
    };
  });
}

export type ReleaseResult =
  | { kind: "not_found" }
  | { kind: "not_holder" }
  | { kind: "ok"; row: CheckinRow };

export function releaseCheckin(db: Db, id: string, deviceId: string, now: Date): ReleaseResult {
  return db.transaction((tx) => {
    const row = tx.select().from(checkins).where(eq(checkins.id, id)).get();
    if (!row) return { kind: "not_found" };
    if (row.deliveredTo !== deviceId) return { kind: "not_holder" };
    if (row.status !== "pending" || row.releasedAt) return { kind: "ok", row };
    const releasedAt = now.toISOString();
    tx.update(checkins).set({ releasedAt }).where(eq(checkins.id, id)).run();
    return { kind: "ok", row: { ...row, releasedAt } };
  });
}

export type AnswerResult =
  | { kind: "not_due" }
  | { kind: "invalid"; message: string }
  | { kind: "ok"; accepted: boolean; row: CheckinRow };

/**
 * Stores an answer. A late answer replaces `expired`. The same `answer_id` again updates the
 * answer (omitted fields keep their value); a different one is ignored if the check-in already
 * has an answer, and logged, so a rare offline duplicate never overwrites the first answer. One to
 * a check-in that's off counts too: it was asked on a device that didn't know yet.
 */
export function answerCheckin(
  db: Db,
  input: { request: AnswerRequest; deviceId: string },
  now: Date,
): AnswerResult {
  const req = input.request;
  return db.transaction((tx) => {
    const settings = getSettings(tx);
    const row = ensureCheckin(tx, settings, req.slot, req.logical_date, now, { evenIfOff: true });
    if (!row) return { kind: "not_due" };

    const sameAnswer = row.answerId === req.answer_id;
    const alreadyAnswered = row.status === "answered" || row.status === "skipped";
    if (alreadyAnswered && !sameAnswer) {
      tx.insert(appEvents)
        .values({
          at: now.toISOString(),
          deviceId: input.deviceId,
          kind: "checkin_duplicate_answer",
          payload: JSON.stringify({ checkin_id: row.id, answer: req }),
        })
        .run();
      return { kind: "ok", accepted: false, row };
    }

    const pick = <T>(value: T | undefined, previous: T | null): T | null =>
      value !== undefined ? value : sameAnswer ? previous : null;
    const previousTags = row.tags ? (JSON.parse(row.tags) as string[]) : [];
    const skipped = req.skipped ?? false;
    const next = {
      mood: pick(req.mood, row.mood),
      energy: pick(req.energy, row.energy),
      lateNight: pick(req.late_night, row.lateNight),
      tags: req.tags?.map((t) => LEGACY_TAGS[t] ?? t) ?? (sameAnswer ? previousTags : []),
      note: pick(req.note, row.note),
    };
    if (!skipped) {
      if (req.slot === "late_night" && next.lateNight === null) {
        return { kind: "invalid", message: "The late-night check-in needs late_night" };
      }
      if (req.slot !== "late_night" && next.mood === null) {
        return { kind: "invalid", message: "A mood check-in needs mood" };
      }
    }

    const updated: CheckinRow = {
      ...row,
      ...next,
      tags: next.tags.length > 0 ? JSON.stringify(next.tags) : null,
      status: skipped ? "skipped" : "answered",
      answerId: req.answer_id,
      answeredBy: input.deviceId,
      respondedAt: sameAnswer && row.respondedAt ? row.respondedAt : req.responded_at,
      deliveredTo: row.deliveredTo ?? input.deviceId,
      deliveredAt: row.deliveredAt ?? req.responded_at,
    };
    tx.update(checkins).set(updated).where(eq(checkins.id, row.id)).run();
    if (req.audio_ids && req.audio_ids.length > 0) {
      tx.update(audio).set({ checkinId: row.id }).where(inArray(audio.id, req.audio_ids)).run();
    }
    return { kind: "ok", accepted: true, row: updated };
  });
}

/**
 * The day's latest check-in while nobody has answered or skipped it, expired or not (SPEC 4.4).
 * Null once the 2am one is due: that one asks about the moment, so a late answer means little. Null
 * too if it was turned off since.
 */
export function unansweredCheckin(
  db: Db,
  settings: StoredSettings,
  logicalDate: string,
): ScheduleSlot | null {
  const last = db
    .select()
    .from(checkins)
    .where(eq(checkins.logicalDate, logicalDate))
    .orderBy(desc(checkins.scheduledAt))
    .limit(1)
    .get();
  if (!last || last.slot === "late_night") return null;
  if (last.status !== "pending" && last.status !== "expired") return null;
  if (!isAsked(settings, last.slot, Date.parse(last.scheduledAt))) return null;
  return {
    slot: last.slot,
    logical_date: last.logicalDate,
    at: last.scheduledAt,
    expires_at: expiresAt(last),
  };
}

export type MoodResult =
  | { kind: "not_found" }
  | { kind: "no_mood" }
  | { kind: "ok"; row: CheckinRow };

/** Corrects an answered mood. When it was answered, and the rest of the answer, stay. */
export function setCheckinMood(db: Db, id: string, mood: number): MoodResult {
  const row = db.select().from(checkins).where(eq(checkins.id, id)).get();
  if (!row) return { kind: "not_found" };
  if (row.status !== "answered" || row.mood === null) return { kind: "no_mood" };
  db.update(checkins).set({ mood }).where(eq(checkins.id, id)).run();
  return { kind: "ok", row: { ...row, mood } };
}
