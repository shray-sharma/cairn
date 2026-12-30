import { z } from "zod";
import { Timestamp } from "./common.ts";

/** `YYYY-MM-DD`, a logical day (05:00 → 05:00 local by default). */
export const LogicalDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** `HH:MM`, 24-hour local time. */
export const ClockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

/** A client-generated id (UUID or similar). Makes writes safe to replay from an offline queue. */
export const ClientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);

export const Slot = z.enum(["morning", "afternoon", "evening", "late_night"]).meta({ id: "Slot" });
export type Slot = z.infer<typeof Slot>;

export const CheckinStatus = z
  .enum(["pending", "answered", "expired", "skipped"])
  .meta({ id: "CheckinStatus" });

export const LateNightAnswer = z.enum(["intentional", "autopilot"]).meta({ id: "LateNightAnswer" });

const Mood = z.int().min(1).max(5);
const Tag = z.string().trim().min(1).max(32);

export const Checkin = z
  .object({
    id: z.string(),
    slot: Slot,
    logical_date: LogicalDate,
    scheduled_at: Timestamp,
    /** Unanswered check-ins become `expired` at this time. */
    expires_at: Timestamp,
    status: CheckinStatus,
    /** The device showing it, if any. */
    delivered_to: z.string().nullable(),
    released_at: Timestamp.nullable(),
    responded_at: Timestamp.nullable(),
    mood: Mood.nullable(),
    energy: Mood.nullable(),
    late_night: LateNightAnswer.nullable(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
  })
  .meta({ id: "Checkin" });
export type Checkin = z.infer<typeof Checkin>;

export const CheckinIdParams = z.object({ id: z.string().min(1).max(64) });

/** A corrected mood for an answered check-in (a wrong tap, changed in History). */
export const CheckinMoodInput = z.object({ mood: Mood }).meta({ id: "CheckinMoodInput" });

export const ClaimRequest = z
  .object({ slot: Slot, logical_date: LogicalDate })
  .meta({ id: "ClaimRequest" });
export type ClaimRequest = z.infer<typeof ClaimRequest>;

export const ClaimResponse = z
  .object({
    /** True if this device should show the check-in. */
    claimed: z.boolean(),
    checkin: Checkin,
  })
  .meta({ id: "ClaimResponse" });
export type ClaimResponse = z.infer<typeof ClaimResponse>;

/**
 * An answer. Keyed by slot and logical date, so a device that never reached the server can
 * answer later. Re-sending the same `answer_id` updates the answer (the 2am follow-up does this);
 * omitted fields are left as they were.
 */
export const AnswerRequest = z
  .object({
    slot: Slot,
    logical_date: LogicalDate,
    answer_id: ClientId,
    responded_at: Timestamp,
    /** Dismissed without answering. */
    skipped: z.boolean().default(false),
    mood: Mood.nullable().optional(),
    energy: Mood.nullable().optional(),
    late_night: LateNightAnswer.nullable().optional(),
    tags: z.array(Tag).max(10).optional(),
    note: z.string().max(4000).nullable().optional(),
    /** Voice clips (POST /api/voice) the note was dictated from; linked to this check-in. */
    audio_ids: z
      .array(z.string().regex(/^[A-Za-z0-9_-]{8,56}$/))
      .max(10)
      .optional(),
  })
  .meta({ id: "AnswerRequest" });
export type AnswerRequest = z.input<typeof AnswerRequest>;

export const AnswerResponse = z
  .object({
    /** False if another device already answered this check-in; that answer is kept. */
    accepted: z.boolean(),
    checkin: Checkin,
  })
  .meta({ id: "AnswerResponse" });
export type AnswerResponse = z.infer<typeof AnswerResponse>;
