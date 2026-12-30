import { PHONE_CATEGORIES } from "@cairn/shared";
import { sql } from "drizzle-orm";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// All timestamps are UTC ISO-8601 strings (SPEC §3).

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const devices = sqliteTable(
  "devices",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    kind: text("kind", { enum: ["desktop", "phone"] }).notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    lastActiveAt: text("last_active_at"),
    createdAt: text("created_at").notNull(),
    /** Set when it's removed in Settings or by `cli revoke`: its token stops working. */
    revokedAt: text("revoked_at"),
  },
  (t) => [check("devices_kind_check", sql`${t.kind} IN ('desktop', 'phone')`)],
);

/** One-time codes from Settings or `cli pair-code`. Only the hash is stored. */
export const pairingCodes = sqliteTable("pairing_codes", {
  codeHash: text("code_hash").primaryKey(),
  createdAt: text("created_at").notNull(),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
  deviceId: text("device_id").references(() => devices.id),
});

/** Passive signals (app_open, idle_start, idle_end, ...). Written from M1. */
export const appEvents = sqliteTable(
  "app_events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    at: text("at").notNull(),
    deviceId: text("device_id"),
    kind: text("kind").notNull(),
    payload: text("payload"),
  },
  (t) => [index("app_events_at_idx").on(t.at)],
);

/** One row per slot and logical day. Unanswered ones become `expired`, never deleted (SPEC §1.4). */
export const checkins = sqliteTable(
  "checkins",
  {
    id: text("id").primaryKey(),
    slot: text("slot", { enum: ["morning", "afternoon", "evening", "late_night"] }).notNull(),
    logicalDate: text("logical_date").notNull(),
    scheduledAt: text("scheduled_at").notNull(),
    deliveredAt: text("delivered_at"),
    deliveredTo: text("delivered_to").references(() => devices.id),
    /** The desktop handed it off after 10 min idle; cleared when another device takes it. */
    releasedAt: text("released_at"),
    respondedAt: text("responded_at"),
    answeredBy: text("answered_by").references(() => devices.id),
    /** Client-generated; the same id again updates the answer. */
    answerId: text("answer_id"),
    status: text("status", { enum: ["pending", "answered", "expired", "skipped"] })
      .notNull()
      .default("pending"),
    mood: integer("mood"),
    energy: integer("energy"),
    lateNight: text("late_night", { enum: ["intentional", "autopilot"] }),
    /** JSON array of strings. */
    tags: text("tags"),
    gameId: text("game_id"),
    note: text("note"),
  },
  (t) => [
    uniqueIndex("checkins_slot_date_uq").on(t.slot, t.logicalDate),
    index("checkins_status_scheduled_idx").on(t.status, t.scheduledAt),
    check(
      "checkins_slot_check",
      sql`${t.slot} IN ('morning', 'afternoon', 'evening', 'late_night')`,
    ),
    check(
      "checkins_status_check",
      sql`${t.status} IN ('pending', 'answered', 'expired', 'skipped')`,
    ),
    check("checkins_mood_check", sql`${t.mood} BETWEEN 1 AND 5`),
    check("checkins_energy_check", sql`${t.energy} BETWEEN 1 AND 5`),
    check("checkins_late_night_check", sql`${t.lateNight} IN ('intentional', 'autopilot')`),
  ],
);

/** The user's daily basics. Never deleted, only deactivated, so history keeps its labels. */
export const basics = sqliteTable(
  "basics",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    /** Not read since 1.0.2: every check-in lists what isn't ticked yet. */
    window: text("window", { enum: ["morning", "afternoon", "evening", "any"] }).notNull(),
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    sort: integer("sort").notNull().default(0),
    createdAt: text("created_at").notNull(),
    /**
     * When it was last turned off; null while active. A past day's total counts the basics there
     * were then. Basics turned off before this was kept have none and aren't counted.
     */
    deactivatedAt: text("deactivated_at"),
  },
  (t) => [
    check("basics_window_check", sql`${t.window} IN ('morning', 'afternoon', 'evening', 'any')`),
  ],
);

/** A row means the basic was done that logical day. */
export const basicsLog = sqliteTable(
  "basics_log",
  {
    logicalDate: text("logical_date").notNull(),
    basicId: text("basic_id")
      .notNull()
      .references(() => basics.id),
    doneAt: text("done_at").notNull(),
    /** The device that ticked it. */
    source: text("source"),
  },
  (t) => [primaryKey({ columns: [t.logicalDate, t.basicId] })],
);

/** Tasks and their subtasks. Never deleted: dropping one sets `status = 'dropped'`. */
export const tasks = sqliteTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    /** The user's own note. */
    description: text("description"),
    status: text("status", { enum: ["open", "done", "dropped", "someday"] })
      .notNull()
      .default("open"),
    parentId: text("parent_id").references((): AnySQLiteColumn => tasks.id),
    /** v2: projects table. */
    projectId: text("project_id"),
    scheduledDate: text("scheduled_date"),
    dueDate: text("due_date"),
    pickDate: text("pick_date"),
    pickOrder: integer("pick_order"),
    starred: integer("starred", { mode: "boolean" }).notNull().default(false),
    rolledCount: integer("rolled_count").notNull().default(0),
    source: text("source", { enum: ["manual", "capture", "make_smaller"] })
      .notNull()
      .default("manual"),
    captureId: text("capture_id"),
    createdAt: text("created_at").notNull(),
    completedAt: text("completed_at"),
    /** How it repeats (a `TaskRepeat` as JSON), or null. */
    repeatJson: text("repeat_json"),
  },
  (t) => [
    index("tasks_pick_date_idx").on(t.pickDate),
    index("tasks_scheduled_date_idx").on(t.scheduledDate),
    index("tasks_status_idx").on(t.status),
    index("tasks_parent_idx").on(t.parentId),
    check("tasks_status_check", sql`${t.status} IN ('open', 'done', 'dropped', 'someday')`),
    check("tasks_source_check", sql`${t.source} IN ('manual', 'capture', 'make_smaller')`),
  ],
);

/**
 * Events from the selected Google calendars. `start`/`end` are `YYYY-MM-DD` for all-day events
 * (end exclusive), UTC instants otherwise.
 */
export const calendarCache = sqliteTable(
  "calendar_cache",
  {
    googleEventId: text("google_event_id").notNull(),
    calendarId: text("calendar_id").notNull(),
    title: text("title").notNull(),
    start: text("start").notNull(),
    end: text("end").notNull(),
    allDay: integer("all_day", { mode: "boolean" }).notNull(),
    /** From a calendar shared as free/busy only: no title or details. */
    busyOnly: integer("busy_only", { mode: "boolean" }).notNull().default(false),
    /** Google's link to the event (Open in Google Calendar). */
    htmlLink: text("html_link"),
    /** Cairn may change or delete it: writable calendar, organized by you, no other guests. */
    editable: integer("editable", { mode: "boolean" }).notNull().default(false),
    /** One occurrence of a repeating event. */
    recurring: integer("recurring", { mode: "boolean" }).notNull().default(false),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    // Event ids are only unique within a calendar (SPEC §3 sketched a single-column key).
    primaryKey({ columns: [t.calendarId, t.googleEventId] }),
    index("calendar_cache_start_idx").on(t.start),
  ],
);

/**
 * The Google account Calendar syncs from (one row, id 1). The refresh token is a secret: it lives
 * only here and in the encrypted backups, and never goes to a client or a log.
 */
export const googleAccount = sqliteTable(
  "google_account",
  {
    id: integer("id").primaryKey(),
    refreshToken: text("refresh_token").notNull(),
    scope: text("scope").notNull(),
    connectedAt: text("connected_at").notNull(),
    /** Set when Google refuses the refresh token; cleared by connecting again. */
    needsReauthAt: text("needs_reauth_at"),
    lastSyncedAt: text("last_synced_at"),
  },
  (t) => [check("google_account_single_row", sql`${t.id} = 1`)],
);

/** Calendars from the account's calendar list. Only selected ones are synced. */
export const calendarSources = sqliteTable("calendar_sources", {
  calendarId: text("calendar_id").primaryKey(),
  name: text("name").notNull(),
  isPrimary: integer("is_primary", { mode: "boolean" }).notNull().default(false),
  selected: integer("selected", { mode: "boolean" }).notNull().default(false),
  /** Google's accessRole: owner, writer, reader or freeBusyReader. */
  accessRole: text("access_role").notNull().default("reader"),
  /** Google's incremental sync token; null means the next sync is a full one. */
  syncToken: text("sync_token"),
});

/**
 * Quick captures (SPEC §4.1). The proposal is kept as parsed, and the items as confirmed, so a
 * bad parse can be looked at later. The image lives in the data folder for 30 days.
 */
export const captures = sqliteTable(
  "captures",
  {
    id: text("id").primaryKey(),
    rawText: text("raw_text"),
    /** The user's own words about it ("this is for next week"). */
    context: text("context"),
    /** Relative to the data folder; null once the image is deleted. */
    imagePath: text("image_path"),
    /** Claude's parsed items (JSON); null until a parse succeeds. */
    proposalJson: text("proposal_json"),
    /** The items as saved (JSON). */
    confirmedJson: text("confirmed_json"),
    status: text("status", { enum: ["pending", "confirmed", "discarded"] })
      .notNull()
      .default("pending"),
    deviceId: text("device_id").notNull(),
    createdAt: text("created_at").notNull(),
    resolvedAt: text("resolved_at"),
  },
  (t) => [
    index("captures_created_at_idx").on(t.createdAt),
    check("captures_status_check", sql`${t.status} IN ('pending', 'confirmed', 'discarded')`),
  ],
);

/** Google events Cairn created. The id is derived from the capture item, so confirm can replay. */
export const createdEvents = sqliteTable("created_events", {
  id: text("id").primaryKey(),
  captureId: text("capture_id").references(() => captures.id),
  googleEventId: text("google_event_id").notNull(),
  calendarId: text("calendar_id").notNull(),
  createdAt: text("created_at").notNull(),
});

/** Free-form notes; shown in History next to the day's check-ins (later milestone). */
export const notes = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    logicalDate: text("logical_date").notNull(),
    text: text("text").notNull(),
    source: text("source", { enum: ["capture", "checkin", "voice"] }).notNull(),
    /** A kept recording (M3.5). */
    audioId: text("audio_id"),
    checkinId: text("checkin_id"),
    captureId: text("capture_id").references(() => captures.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("notes_logical_date_idx").on(t.logicalDate),
    check("notes_source_check", sql`${t.source} IN ('capture', 'checkin', 'voice')`),
  ],
);

/**
 * Recorded clips (SPEC 4.9a). The file is under data/audio/. Unkept clips go after `delete_after`;
 * kept ones stay until deleted.
 */
export const audio = sqliteTable(
  "audio",
  {
    id: text("id").primaryKey(),
    /** Relative to the data folder. */
    path: text("path").notNull(),
    mediaType: text("media_type").notNull(),
    durationS: real("duration_s").notNull(),
    transcript: text("transcript").notNull(),
    model: text("model").notNull(),
    kept: integer("kept", { mode: "boolean" }).notNull().default(false),
    deleteAfter: text("delete_after"),
    checkinId: text("checkin_id").references(() => checkins.id),
    createdAt: text("created_at").notNull(),
  },
  (t) => [index("audio_delete_after_idx").on(t.deleteAfter)],
);

/**
 * The voice journal (SPEC 4.9e). Each entry's recording is the `audio` row with the same id,
 * kept for good. `text` is empty until transcribed.
 */
export const journalEntries = sqliteTable(
  "journal_entries",
  {
    id: text("id").primaryKey(),
    logicalDate: text("logical_date").notNull(),
    recordedAt: text("recorded_at").notNull(),
    text: text("text").notNull(),
    status: text("status", { enum: ["transcribing", "done", "failed"] }).notNull(),
    edited: integer("edited", { mode: "boolean" }).notNull().default(false),
    /** The key points of `text`, picked out by a local model; null until then (SPEC 4.9e). */
    keyPoints: text("key_points", { mode: "json" }).$type<string[]>(),
    /** They were changed by hand, or removed (null): the model doesn't write over that. */
    pointsEdited: integer("points_edited", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    index("journal_logical_date_idx").on(t.logicalDate),
    check("journal_status_check", sql`${t.status} IN ('transcribing', 'done', 'failed')`),
  ],
);

/**
 * A week's journal key points, boiled down by the local model (SPEC 4.9d). Kept with the text they
 * came from, so a changed entry writes them again; derived, so safe to clear.
 */
export const journalWeeks = sqliteTable("journal_weeks", {
  /** The week's Monday (logical date). */
  start: text("start").primaryKey(),
  source: text("source").notNull(),
  points: text("points", { mode: "json" }).$type<string[]>().notNull(),
  createdAt: text("created_at").notNull(),
});

/** Games the desktop watches for (SPEC 4.6a). Never deleted, only deactivated. */
export const games = sqliteTable("games", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** JSON array of program file names, e.g. ["VALORANT-Win64-Shipping.exe"]. */
  processNames: text("process_names").notNull(),
  /** Only this process counts as playing, for games with a separate client. */
  matchProcess: text("match_process"),
  watched: integer("watched", { mode: "boolean" }).notNull().default(false),
  /** Break reminders come up while it's played. Null until it's chosen: startsWithBreaks. */
  breaksDuring: integer("breaks_during", { mode: "boolean" }),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  createdAt: text("created_at").notNull(),
});

/** Stretches of play. Nothing in the UI judges them; "Worth it?" is optional. */
export const gameSessions = sqliteTable(
  "game_sessions",
  {
    id: text("id").primaryKey(),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id),
    startedAt: text("started_at").notNull(),
    endedAt: text("ended_at"),
    logicalDate: text("logical_date").notNull(),
    worthIt: text("worth_it", { enum: ["yes", "meh", "no"] }),
  },
  (t) => [
    index("game_sessions_logical_date_idx").on(t.logicalDate),
    check("game_sessions_worth_it_check", sql`${t.worthIt} IN ('yes', 'meh', 'no')`),
  ],
);

/** Active PC time per logical day and category, aggregated in place (SPEC 4.6b). */
export const screenTime = sqliteTable(
  "screen_time",
  {
    logicalDate: text("logical_date").notNull(),
    category: text("category", { enum: ["games", "youtube", "reddit", "other"] }).notNull(),
    seconds: integer("seconds").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.logicalDate, t.category] }),
    check(
      "screen_time_category_check",
      sql`${t.category} IN ('games', 'youtube', 'reddit', 'other')`,
    ),
  ],
);

/**
 * Phone use per logical day and category (SPEC 4.6c), kept apart from the PC's table: its
 * categories differ, and the PC rows stay as they are (no rebuild of a table with user data).
 */
export const phoneScreenTime = sqliteTable(
  "phone_screen_time",
  {
    logicalDate: text("logical_date").notNull(),
    // PHONE_CATEGORIES in packages/shared; no CHECK, so a new category needs no rebuild.
    category: text("category", { enum: PHONE_CATEGORIES }).notNull(),
    seconds: integer("seconds").notNull(),
  },
  (t) => [primaryKey({ columns: [t.logicalDate, t.category] })],
);

/**
 * A per-day snapshot of what the calendar held (History, Trends). The calendar cache keeps only
 * about a week of the past, so each sync records the last 7 days here; older days stay as they were.
 */
export const dayStats = sqliteTable("day_stats", {
  logicalDate: text("logical_date").primaryKey(),
  /** Events that overlap the day, all-day ones included. */
  events: integer("events").notNull(),
  /** Minutes of timed events inside the day, overlaps counted once. */
  eventMinutes: integer("event_minutes").notNull(),
  updatedAt: text("updated_at").notNull(),
});

/**
 * What the calendar held on each past day (SPEC §3), copied from the cache, which keeps only about
 * a week back. Each snapshot replaces the last 7 days' rows; older days stay as they were.
 * An event spanning several days has a row on each.
 */
export const pastEvents = sqliteTable(
  "past_events",
  {
    logicalDate: text("logical_date").notNull(),
    calendarId: text("calendar_id").notNull(),
    googleEventId: text("google_event_id").notNull(),
    title: text("title").notNull(),
    start: text("start").notNull(),
    end: text("end").notNull(),
    allDay: integer("all_day", { mode: "boolean" }).notNull(),
    busyOnly: integer("busy_only", { mode: "boolean" }).notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.logicalDate, t.calendarId, t.googleEventId] })],
);

/** Break reminders and what became of them (SPEC 4.6). */
export const breaks = sqliteTable(
  "breaks",
  {
    id: text("id").primaryKey(),
    dueAt: text("due_at").notNull(),
    deliveredAt: text("delivered_at"),
    outcome: text("outcome", {
      enum: ["done", "snoozed", "dismissed", "ignored", "auto_idle"],
    }),
    deferredForGame: integer("deferred_for_game", { mode: "boolean" }).notNull().default(false),
    resolvedAt: text("resolved_at"),
  },
  (t) => [
    index("breaks_due_at_idx").on(t.dueAt),
    check(
      "breaks_outcome_check",
      sql`${t.outcome} IN ('done', 'snoozed', 'dismissed', 'ignored', 'auto_idle')`,
    ),
  ],
);

/**
 * History imported from other apps (M10): one row per Daylio entry or Finch reflection. Kept
 * apart from check-ins, which have a schedule and a lifecycle; History merges the two. The id
 * comes from the original entry, so importing again adds nothing.
 */
export const importedEntries = sqliteTable(
  "imported_entries",
  {
    id: text("id").primaryKey(),
    source: text("source", { enum: ["daylio", "finch"] }).notNull(),
    logicalDate: text("logical_date").notNull(),
    at: text("at").notNull(),
    mood: integer("mood"),
    /** JSON array of strings. */
    tags: text("tags").notNull(),
    note: text("note"),
    importedAt: text("imported_at").notNull(),
  },
  (t) => [
    index("imported_entries_date_idx").on(t.logicalDate),
    check("imported_entries_source_check", sql`${t.source} IN ('daylio', 'finch')`),
    check("imported_entries_mood_check", sql`${t.mood} BETWEEN 1 AND 5`),
  ],
);

/** Self-care goals finished in another app (Finch), one row per goal and day. */
export const importedDone = sqliteTable(
  "imported_done",
  {
    source: text("source", { enum: ["daylio", "finch"] }).notNull(),
    logicalDate: text("logical_date").notNull(),
    label: text("label").notNull(),
    importedAt: text("imported_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.source, t.logicalDate, t.label] }),
    check("imported_done_source_check", sql`${t.source} IN ('daylio', 'finch')`),
  ],
);
