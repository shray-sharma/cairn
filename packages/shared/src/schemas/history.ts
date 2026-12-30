import { z } from "zod";
import { PhoneScreenTimeDay, ScreenTimeDay, WorthIt } from "./activity.ts";
import { LateNightAnswer, LogicalDate, Slot } from "./checkins.ts";
import { Timestamp } from "./common.ts";
import { CalendarEvent } from "./tasks.ts";
import { JournalEntry } from "./journal.ts";
import { AudioClip } from "./voice.ts";

/** Longest numbered range one History request covers; "all" has no limit. */
export const MAX_HISTORY_DAYS = 120;

/**
 * The `days` logical days ending with `to` (default: today, on the server's logical date).
 * "all" starts at the first day anything was recorded, imports included.
 */
export const HistoryQuery = z.object({
  to: LogicalDate.optional(),
  days: z
    .union([z.literal("all"), z.coerce.number().int().min(1).max(MAX_HISTORY_DAYS)])
    .default(30),
});
export type HistoryQuery = z.infer<typeof HistoryQuery>;

/** An answered check-in and the clips dictated into its note. */
export const HistoryCheckin = z
  .object({
    id: z.string(),
    slot: Slot,
    responded_at: Timestamp.nullable(),
    mood: z.int().nullable(),
    energy: z.int().nullable(),
    late_night: LateNightAnswer.nullable(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
    clips: z.array(AudioClip),
  })
  .meta({ id: "HistoryCheckin" });
export type HistoryCheckin = z.infer<typeof HistoryCheckin>;

/** Where imported history came from (SPEC 4.12). */
export const ImportSource = z.enum(["daylio", "finch"]).meta({ id: "ImportSource" });
export type ImportSource = z.infer<typeof ImportSource>;

/** An entry imported from another app: a Daylio day, or a Finch reflection (no mood). */
export const ImportedEntry = z
  .object({
    source: ImportSource,
    at: Timestamp,
    mood: z.int().min(1).max(5).nullable(),
    tags: z.array(z.string()),
    note: z.string().nullable(),
  })
  .meta({ id: "ImportedEntry" });
export type ImportedEntry = z.infer<typeof ImportedEntry>;

/** A self-care goal finished in another app (Finch). Counts with the basics in the chart. */
export const ImportedDone = z
  .object({ source: ImportSource, label: z.string() })
  .meta({ id: "ImportedDone" });
export type ImportedDone = z.infer<typeof ImportedDone>;

export const HistoryGame = z
  .object({
    name: z.string(),
    started_at: Timestamp,
    minutes: z.int(),
    worth_it: WorthIt.nullable(),
  })
  .meta({ id: "HistoryGame" });
export type HistoryGame = z.infer<typeof HistoryGame>;

/**
 * One logical day as it was recorded. Only what happened is listed; the one total is the day's
 * basics, so a day reads "5 of 8" (owner's call, 2026-12-16).
 */
export const HistoryDay = z
  .object({
    logical_date: LogicalDate,
    checkins: z.array(HistoryCheckin),
    /** Labels of the basics ticked that day. */
    basics_done: z.array(z.string()),
    /** Their ids, in the same order (History ticks and unticks them). */
    basic_ids_done: z.array(z.string()),
    /**
     * The basics there were that day: added by its end and not turned off before it, plus any
     * ticked. 0 before any basics existed. Imported goals aren't in it.
     */
    basics_total: z.int().min(0),
    /** Their ids (`basics_total` of them): what History compares mood against, basic by basic. */
    basic_ids: z.array(z.string()),
    /** Titles of top-level tasks finished that day. Deleted tasks never count. */
    tasks_done: z.array(z.string()),
    /** From the daily calendar snapshot; null where none was taken (calendar not connected). */
    events: z
      .object({
        count: z.int(),
        minutes: z.int(),
        /**
         * The same without events on work calendars, which History leaves out unless asked. (Until
         * M17, those were the busy-only ones.) Null for days from before the events were kept.
         */
        without_busy: z.object({ count: z.int(), minutes: z.int() }).nullable(),
      })
      .nullable(),
    /**
     * The day's events as they were, all-day ones first, then by start. Null for days before
     * these were kept (only the count above is known).
     */
    event_list: z.array(CalendarEvent).nullable(),
    /** Null where the desktop recorded nothing. */
    screen_time: ScreenTimeDay.nullable(),
    /** Null where the phone recorded nothing. */
    phone_screen_time: PhoneScreenTimeDay.nullable(),
    games: z.array(HistoryGame),
    /** Notes saved from capture. */
    notes: z.array(z.string()),
    /** Imported entries, by time. Never counted as check-ins. */
    imported: z.array(ImportedEntry),
    /** Imported goals finished that day. */
    imported_done: z.array(ImportedDone),
    /** Journal entries recorded that day, in order. */
    journal: z.array(JournalEntry),
  })
  .meta({ id: "HistoryDay" });
export type HistoryDay = z.infer<typeof HistoryDay>;

export const HistoryResponse = z
  .object({
    today: LogicalDate,
    /** Oldest first, every day in the range. */
    days: z.array(HistoryDay),
  })
  .meta({ id: "HistoryResponse" });
export type HistoryResponse = z.infer<typeof HistoryResponse>;

/** What was typed or said at a check-in, for the journal's search (SPEC 4.9e). */
export const CheckinNote = z
  .object({
    /** The check-in's id, or its recording's if the check-in was closed without saving it. */
    id: z.string(),
    /** Null for a recording that was never saved to a check-in. */
    slot: Slot.nullable(),
    logical_date: LogicalDate,
    /** When it was answered, or recorded if it wasn't saved. */
    at: Timestamp,
    mood: z.int().nullable(),
    /** Never empty: a recording without words only shows under its day. */
    text: z.string().min(1),
    clips: z.array(AudioClip),
  })
  .meta({ id: "CheckinNote" });
export type CheckinNote = z.infer<typeof CheckinNote>;

export const CheckinNotesResponse = z
  .object({ notes: z.array(CheckinNote) })
  .meta({ id: "CheckinNotesResponse" });
export type CheckinNotesResponse = z.infer<typeof CheckinNotesResponse>;

export const DeletedResponse = z
  .object({ deleted: z.literal(true) })
  .meta({ id: "DeletedResponse" });
