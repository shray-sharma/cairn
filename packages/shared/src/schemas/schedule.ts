import { z } from "zod";
import { ClientId, ClockTime, LogicalDate, Slot } from "./checkins.ts";
import { Timestamp } from "./common.ts";

/** The 2am check-in's "What are you up to?" choices until Settings changes them (SPEC 4.4). */
export const DEFAULT_LATE_NIGHT_REASONS = ["Gaming", "Scrolling", "Work", "Can't sleep", "Other"];

/** A late-night reason, stored on the answer as its text. */
export const LateNightReason = z.string().trim().min(1).max(32);

/** One of something for each check-in. */
const eachCheckin = <T extends z.ZodType>(of: T) =>
  z.object({ morning: of, afternoon: of, evening: of, late_night: of });

const CheckinTimes = eachCheckin(ClockTime);
const CheckinSwitches = eachCheckin(z.boolean());

export const Settings = z
  .object({
    /** IANA time zone, e.g. `America/New_York`. */
    timezone: z.string().min(1).max(64),
    /** The logical day starts at this local hour. */
    day_boundary_hour: z.int().min(0).max(12),
    /**
     * A new day-boundary hour waits for the next boundary (SPEC §1.6): from `from` on, the day
     * starts at `hour`.
     */
    day_boundary_next: z
      .object({ hour: z.int().min(0).max(12), from: Timestamp })
      .nullable()
      .default(null),
    checkin_times: CheckinTimes,
    /** Which check-ins are asked. One that's turned on starts with its next time. */
    checkins_on: CheckinSwitches,
    /** When the first of them was turned on; null with all of them off. For apps from before M17. */
    checkins_from: Timestamp.nullable(),
    /** The late-night check-in's reasons, in order. Removing one leaves past answers as they are. */
    late_night_reasons: z.array(LateNightReason).max(12).default(DEFAULT_LATE_NIGHT_REASONS),
  })
  .meta({ id: "Settings" });
export type Settings = z.infer<typeof Settings>;

/** Only the settings that change, so two devices can't undo each other's. */
export const SettingsChanges = z
  .object({
    timezone: Settings.shape.timezone,
    day_boundary_hour: Settings.shape.day_boundary_hour,
    checkin_times: CheckinTimes.partial(),
    checkins_on: CheckinSwitches.partial(),
    late_night_reasons: z.array(LateNightReason).max(12),
  })
  .partial()
  .meta({ id: "SettingsChanges" });
export type SettingsChanges = z.infer<typeof SettingsChanges>;

/** The settings as apps from before M17 send them: whole, with one switch for all the check-ins. */
export const SettingsReplacement = Settings.omit({ checkins_on: true }).meta({
  id: "SettingsReplacement",
});

export const BasicInput = z
  .object({
    label: z.string().trim().min(1).max(64),
    /** Basics are never deleted, only deactivated, so their history stays. */
    active: z.boolean(),
    sort: z.int().min(0).max(10_000),
  })
  .meta({ id: "BasicInput" });
export type BasicInput = z.infer<typeof BasicInput>;

/** Only the fields that change. */
export const BasicChanges = BasicInput.partial().meta({ id: "BasicChanges" });
export type BasicChanges = z.infer<typeof BasicChanges>;

export const Basic = BasicInput.extend({
  id: z.string(),
  /** Always "any", for apps from before 1.0.2: they ask about a basic at the check-in it names. */
  window: z.string().optional(),
}).meta({ id: "Basic" });
export type Basic = z.infer<typeof Basic>;

export const BasicsResponse = z.object({ basics: z.array(Basic) }).meta({ id: "BasicsResponse" });

export const BasicIdParams = z.object({ id: ClientId });

/** Basics in the order to list them. Ones left out keep their place in the list. */
export const BasicOrder = z.object({ ids: z.array(ClientId).max(200) }).meta({ id: "BasicOrder" });

export const BasicLogRequest = z
  .object({
    logical_date: LogicalDate,
    done: z.boolean(),
    /** When it was ticked on the device (it may arrive later from an offline queue). */
    at: Timestamp,
  })
  .meta({ id: "BasicLogRequest" });
export type BasicLogRequest = z.infer<typeof BasicLogRequest>;

export const BasicLogResponse = z
  .object({ basic_id: z.string(), logical_date: LogicalDate, done: z.boolean() })
  .meta({ id: "BasicLogResponse" });

export const ScheduleSlot = z
  .object({
    slot: Slot,
    logical_date: LogicalDate,
    at: Timestamp,
    expires_at: Timestamp,
  })
  .meta({ id: "ScheduleSlot" });
export type ScheduleSlot = z.infer<typeof ScheduleSlot>;

export const LogicalDay = z
  .object({ logical_date: LogicalDate, starts_at: Timestamp, ends_at: Timestamp })
  .meta({ id: "LogicalDay" });
export type LogicalDay = z.infer<typeof LogicalDay>;

/**
 * Everything a client needs to run check-ins and basics offline for a week. Clients don't do any
 * time-zone math: they set timers for `slots[].at` and find the current day in `days`.
 */
export const ScheduleResponse = z
  .object({
    generated_at: Timestamp,
    checkins_on: z.boolean(),
    /** Yesterday's logical day, today's and the next 7. Find the current one by its bounds. */
    days: z.array(LogicalDay),
    /** Slots that haven't expired yet, up to 7 days ahead, in order. */
    slots: z.array(ScheduleSlot),
    /** Active basics, in display order. */
    basics: z.array(Basic),
    /** The late-night check-in's reasons (Settings), so every device offers the same ones. */
    late_night_reasons: z.array(z.string()),
    today: z.object({ logical_date: LogicalDate, done_basic_ids: z.array(z.string()) }),
  })
  .meta({ id: "ScheduleResponse" });
export type ScheduleResponse = z.infer<typeof ScheduleResponse>;
