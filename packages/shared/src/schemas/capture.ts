// Quick capture (SPEC §4.1): text and/or a screenshot in, a proposal of items out, nothing written
// until the user confirms.
import { z } from "zod";
import { LogicalDate } from "./checkins.ts";
import { Timestamp } from "./common.ts";
import { TaskRepeat } from "./tasks.ts";

/** Most items one capture can propose (SPEC §4.1: untrusted input, capped). */
export const MAX_CAPTURE_ITEMS = 10;

/** Largest screenshot accepted, in bytes before base64. */
export const MAX_CAPTURE_IMAGE_BYTES = 5 * 1024 * 1024;

/** A capture id: client-chosen, short enough that ids derived from it stay valid task ids. */
export const CaptureId = z.string().regex(/^[A-Za-z0-9_-]{8,56}$/);

export const CaptureItemType = z.enum(["event", "task", "note"]).meta({ id: "CaptureItemType" });
export type CaptureItemType = z.infer<typeof CaptureItemType>;

export const DateConfidence = z.enum(["high", "low"]).meta({ id: "DateConfidence" });

/** An instant with its UTC offset, e.g. `2027-01-12T19:00:00-05:00`. */
const OffsetDateTime = z.iso.datetime({ offset: true, local: false });

const isDate = (v: string | null) => v !== null && LogicalDate.safeParse(v).success;
const isInstant = (v: string | null) => v !== null && OffsetDateTime.safeParse(v).success;

/**
 * One proposed item, as parsed and as the user leaves it after editing.
 * - event: `start`/`end` are instants with an offset, or dates when `all_day` (`end` is the last
 *   day, inclusive). A missing `end` means one hour, or one day.
 * - task: `start` is the day it's planned for, or null. `end` is null.
 * - note: no dates.
 * Only a task can repeat, and only by hand: the parser never proposes it.
 */
export const CaptureItem = z
  .object({
    type: CaptureItemType,
    title: z.string().trim().min(1).max(200),
    start: z.string().nullable(),
    end: z.string().nullable(),
    all_day: z.boolean(),
    /** low: the date had to be guessed, so the preview asks the user to check it. */
    date_confidence: DateConfidence,
    /** How the date was worked out, shown when confidence is low. */
    date_reasoning: z.string().max(500).nullable(),
    notes: z.string().max(4000).nullable(),
    repeat: TaskRepeat.nullable().optional(),
  })
  .superRefine((item, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (item.type !== "task" && item.repeat) bad("Only a task repeats");
    if (item.type === "note") {
      if (item.start !== null || item.end !== null) bad("A note has no dates");
    } else if (item.type === "task") {
      if (item.start !== null && !isDate(item.start)) bad("A task's start is a date");
      if (item.end !== null) bad("A task has no end");
    } else if (item.all_day) {
      if (!isDate(item.start)) bad("An all-day event starts on a date");
      if (item.end !== null && !(isDate(item.end) && item.end >= (item.start ?? ""))) {
        bad("An all-day event ends on a date, not before it starts");
      }
    } else {
      if (!isInstant(item.start)) bad("An event starts at a time with an offset");
      if (
        item.end !== null &&
        !(isInstant(item.end) && Date.parse(item.end) > Date.parse(item.start ?? ""))
      ) {
        bad("An event ends at a time after it starts");
      }
    }
  })
  .meta({ id: "CaptureItem" });
export type CaptureItem = z.infer<typeof CaptureItem>;

export const CaptureImage = z
  .object({
    media_type: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]),
    /** Base64, no data: prefix. */
    data: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(Math.ceil(MAX_CAPTURE_IMAGE_BYTES / 3) * 4),
  })
  .meta({ id: "CaptureImage" });
export type CaptureImage = z.infer<typeof CaptureImage>;

/** Sending the same id again returns the stored capture instead of parsing twice. */
export const CaptureRequest = z
  .object({
    id: CaptureId,
    /** Pasted or shared text. */
    text: z.string().trim().max(20_000).nullable(),
    /** The user's own words about it ("this is for next week"). */
    context: z.string().trim().max(1000).nullable(),
    image: CaptureImage.nullable(),
  })
  .refine((r) => Boolean(r.text) || r.image !== null, "A capture needs text or an image")
  .meta({ id: "CaptureRequest" });
export type CaptureRequest = z.infer<typeof CaptureRequest>;

export const CaptureStatus = z
  .enum(["pending", "confirmed", "discarded"])
  .meta({ id: "CaptureStatus" });

export const Capture = z
  .object({
    id: CaptureId,
    status: CaptureStatus,
    /** The proposal while pending; what was saved once confirmed. */
    items: z.array(CaptureItem).max(MAX_CAPTURE_ITEMS),
    created_at: Timestamp,
    resolved_at: Timestamp.nullable(),
  })
  .meta({ id: "Capture" });
export type Capture = z.infer<typeof Capture>;

export const CaptureIdParams = z.object({ id: CaptureId });

/**
 * The items to save, as edited: the proposal's and any added by hand. Items the user removed are
 * left out. Safe to replay.
 */
export const ConfirmCaptureRequest = z
  .object({ items: z.array(CaptureItem).min(1).max(MAX_CAPTURE_ITEMS) })
  .meta({ id: "ConfirmCaptureRequest" });
export type ConfirmCaptureRequest = z.infer<typeof ConfirmCaptureRequest>;
