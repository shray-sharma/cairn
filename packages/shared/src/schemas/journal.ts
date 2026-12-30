// The journal (SPEC 4.9e): entries are spoken, kept, and transcribed on this machine, or typed.
import { z } from "zod";
import { LogicalDate } from "./checkins.ts";
import { Timestamp } from "./common.ts";
import { AudioId } from "./voice.ts";

/** Longest entry, in seconds. Clients stop recording here. */
export const MAX_JOURNAL_SECONDS = 30 * 60;
/** Largest entry accepted, in bytes before base64: 30 min of Opus at 32 kbps, with room to spare. */
export const MAX_JOURNAL_BYTES = 10 * 1024 * 1024;

/** A recorded entry. Sending the same id again returns the stored entry. */
export const JournalUpload = z
  .object({
    /** The entry's id, and its recording's. Made by the client, so a retried upload is the same. */
    id: AudioId,
    /** When recording started: the entry's logical day comes from it. */
    recorded_at: Timestamp,
    /** Whole seconds, as the client measured it; the server's own measure replaces it. */
    duration_s: z
      .int()
      .min(0)
      .max(MAX_JOURNAL_SECONDS + 60),
    media_type: z.enum(["audio/webm", "audio/ogg"]),
    /** Base64, no data: prefix. */
    data: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(Math.ceil(MAX_JOURNAL_BYTES / 3) * 4),
  })
  .meta({ id: "JournalUpload" });
export type JournalUpload = z.infer<typeof JournalUpload>;

/** An entry's text, as typed. Its words and its key points are worked with as a spoken one's are. */
const EntryText = z.string().trim().min(1).max(100_000);

/** A typed entry. Sending the same id again returns the stored entry. */
export const JournalTyped = z
  .object({
    /** The entry's id. Made by the client, so a retried save is the same. */
    id: AudioId,
    /** When it was saved on the device: the entry's logical day comes from it. */
    written_at: Timestamp,
    text: EntryText,
  })
  .meta({ id: "JournalTyped" });
export type JournalTyped = z.infer<typeof JournalTyped>;

/** transcribing: saved, text on its way. failed: saved, but not turned into text. */
export const JournalStatus = z.enum(["transcribing", "done", "failed"]);
export type JournalStatus = z.infer<typeof JournalStatus>;

export const JournalEntry = z
  .object({
    /** Also its recording's id (GET /api/audio/{id} plays it). */
    id: AudioId,
    logical_date: LogicalDate,
    /** When it was spoken, or saved if it was typed. */
    recorded_at: Timestamp,
    /** 0 for a typed entry. */
    duration_s: z.number(),
    /** Typed, so there's no recording to play or transcribe. Left out before 1.3: spoken. */
    typed: z.boolean().optional(),
    /** Empty until transcribed. */
    text: z.string(),
    status: JournalStatus,
    /** The text was changed by hand. */
    edited: z.boolean(),
    /**
     * The text's key points, as short notes, picked out on the server by a local model (SPEC 4.9e).
     * Null until written, for a short entry (its text is short enough), and without a model set up.
     */
    key_points: z.array(z.string()).nullable(),
  })
  .meta({ id: "JournalEntry" });
export type JournalEntry = z.infer<typeof JournalEntry>;

export const JournalListResponse = z
  .object({ entries: z.array(JournalEntry) })
  .meta({ id: "JournalListResponse" });
export type JournalListResponse = z.infer<typeof JournalListResponse>;

export const JournalParams = z.object({ id: AudioId });

/** An entry put right by hand: its text, or its key points. What's left out stays. */
export const JournalChanges = z
  .object({
    /** New key points are written for it, unless they were changed by hand. */
    text: EntryText.optional(),
    /** Blank ones are left out. Without any, the entry shows its text. */
    key_points: z.array(z.string().max(500)).max(50).optional(),
  })
  .meta({ id: "JournalChanges" });
export type JournalChanges = z.infer<typeof JournalChanges>;

/** A week of the journal, by its Monday (a logical date). */
export const JournalWeekQuery = z.object({ start: LogicalDate });
export type JournalWeekQuery = z.infer<typeof JournalWeekQuery>;

/** What the week's entries said, for the weekly look-back (SPEC 4.9d). */
export const JournalWeek = z
  .object({
    start: LogicalDate,
    /** Entries made that week, failed transcriptions left out. */
    entries: z.int().min(0),
    /**
     * The week's key points, as short notes. A few points are passed on as they are; more are
     * boiled down by the local model. Empty with no entries; null while they're being written.
     */
    points: z.array(z.string()).nullable(),
  })
  .meta({ id: "JournalWeek" });
export type JournalWeek = z.infer<typeof JournalWeek>;
