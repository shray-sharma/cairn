import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  DEFAULT_LATE_NIGHT_REASONS,
  Settings,
  Slot,
  TailscaleUrl,
  Timestamp,
  type SettingsChanges,
  type SetupRequest,
} from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { basics, settings } from "./db/schema.ts";
import { addDays, logicalDateOf, logicalDayBounds } from "./time/logical-date.ts";

/** The settings as they're kept: with when each check-in was turned on, null while it's off. */
const StoredSettings = Settings.omit({ checkins_on: true, checkins_from: true }).extend({
  checkins_since: z.record(Slot, Timestamp.nullable()),
});
export type StoredSettings = z.infer<typeof StoredSettings>;

/** The same for every check-in. */
export const everyCheckin = <T>(value: T): Record<Slot, T> => ({
  morning: value,
  afternoon: value,
  evening: value,
  late_night: value,
});

/** Defaults before onboarding (SPEC §4.4). Check-ins stay off until they're turned on. */
export const DEFAULT_SETTINGS: StoredSettings = {
  timezone: "America/New_York",
  day_boundary_hour: 5,
  checkin_times: { morning: "11:00", afternoon: "16:00", evening: "21:00", late_night: "02:00" },
  checkins_since: everyCheckin(null),
  day_boundary_next: null,
  late_night_reasons: DEFAULT_LATE_NIGHT_REASONS,
};

const KEY = "app";

/** When the first check-in was turned on: one time for all four, as it was kept before M17. */
function firstOn({ checkins_since }: StoredSettings): string | null {
  const times = Slot.options.flatMap((slot) => checkins_since[slot] ?? []);
  return times.toSorted()[0] ?? null;
}

function readValue(db: Db, key: string): Record<string, unknown> {
  const row = db.select().from(settings).where(eq(settings.key, key)).get();
  const stored: unknown = row ? JSON.parse(row.value) : null;
  return typeof stored === "object" && stored !== null ? { ...stored } : {};
}

function writeValue(db: Db, key: string, value: object): void {
  const json = JSON.stringify(value);
  db.insert(settings)
    .values({ key, value: json })
    .onConflictDoUpdate({ target: settings.key, set: { value: json } })
    .run();
}

const DAY_START_KEY = "day_start";

/** The last logical day whose start was handled (tasks.ts), or null before the first. */
export function getDayStarted(db: Db): string | null {
  const { date } = readValue(db, DAY_START_KEY);
  return typeof date === "string" ? date : null;
}

export const setDayStarted = (db: Db, date: string): void =>
  writeValue(db, DAY_START_KEY, { date });

/** The settings, stored as one JSON value. Unknown or invalid stored fields fall back to defaults. */
export function getSettings(db: Db): StoredSettings {
  const stored = readValue(db, KEY);
  const parsed = StoredSettings.safeParse({
    ...DEFAULT_SETTINGS,
    checkins_since: everyCheckin(stored.checkins_from ?? null),
    ...stored,
  });
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

/**
 * Whether a new server's first questions are answered: the settings have been saved, or there are
 * basics, for a server from before the questions that runs on the default settings.
 */
export const isSetUp = (db: Db): boolean =>
  db.select({ key: settings.key }).from(settings).where(eq(settings.key, KEY)).get() !==
    undefined || db.select({ id: basics.id }).from(basics).limit(1).get() !== undefined;

/** `checkins_from` goes along for a server from before M17, should an update be rolled back. */
export function putSettings(db: Db, value: StoredSettings): StoredSettings {
  writeValue(db, KEY, { ...value, checkins_from: firstOn(value) });
  return value;
}

export function toSettingsPayload(stored: StoredSettings): Settings {
  const { checkins_since: since, ...rest } = stored;
  return {
    ...rest,
    checkins_on: {
      morning: since.morning !== null,
      afternoon: since.afternoon !== null,
      evening: since.evening !== null,
      late_night: since.late_night !== null,
    },
    checkins_from: firstOn(stored),
  };
}

export const checkinsOn = (value: StoredSettings): boolean => firstOn(value) !== null;

/**
 * A new server's settings. The day end applies at once, unlike in changeSettings(): there are no
 * days yet that would have to keep their dates.
 */
export function firstSettings(answers: Omit<SetupRequest, "basics">, now: Date): StoredSettings {
  const since = everyCheckin<string | null>(null);
  for (const slot of Slot.options) if (answers.checkins_on[slot]) since[slot] = now.toISOString();
  return {
    ...DEFAULT_SETTINGS,
    timezone: answers.timezone,
    day_boundary_hour: answers.day_boundary_hour,
    checkin_times: answers.checkin_times,
    checkins_since: since,
  };
}

/**
 * The settings with some of them changed.
 *
 * A new day boundary doesn't start at once (SPEC §1.6: days already under way keep their dates):
 * it waits for the next boundary, at the later of the old and new hours, the one instant where
 * both rules agree that a new day has begun. Asking for the current hour again cancels a waiting
 * change.
 *
 * A check-in that's turned on starts now, so the time it was off doesn't fill up with missed ones.
 */
export function changeSettings(
  current: StoredSettings,
  changes: SettingsChanges,
  now: Date,
): StoredSettings {
  const timezone = changes.timezone ?? current.timezone;
  const hour = current.day_boundary_hour;
  const waiting = current.day_boundary_next;
  const wanted = changes.day_boundary_hour ?? waiting?.hour ?? hour;
  let next: StoredSettings["day_boundary_next"] = null;
  if (wanted !== hour) {
    if (waiting?.hour === wanted && timezone === current.timezone) {
      next = waiting;
    } else {
      const today = logicalDateOf(now, timezone, hour);
      const from = logicalDayBounds(addDays(today, 1), timezone, Math.max(hour, wanted)).start;
      next = { hour: wanted, from: from.toISOString() };
    }
  }

  const times = { ...current.checkin_times };
  const since = { ...current.checkins_since };
  for (const slot of Slot.options) {
    times[slot] = changes.checkin_times?.[slot] ?? times[slot];
    const on = changes.checkins_on?.[slot] ?? since[slot] !== null;
    since[slot] = on ? (since[slot] ?? now.toISOString()) : null;
  }
  return {
    timezone,
    day_boundary_hour: hour,
    day_boundary_next: next,
    checkin_times: times,
    checkins_since: since,
    late_night_reasons: changes.late_night_reasons ?? current.late_night_reasons,
  };
}

/** Starts a waiting day-boundary change once its time has come (the scheduler, every minute). */
export function startDayBoundaryChange(db: Db, now: Date): boolean {
  const current = getSettings(db);
  const next = current.day_boundary_next;
  if (!next || now.getTime() < Date.parse(next.from)) return false;
  putSettings(db, { ...current, day_boundary_hour: next.hour, day_boundary_next: null });
  return true;
}

const TAILSCALE_KEY = "tailscale";
const DAY = 24 * 3600_000;

/** When a device last came through Tailscale, to about a day. */
function tailscaleSeenAt(db: Db): string | null {
  const parsed = Timestamp.safeParse(readValue(db, TAILSCALE_KEY).seen_at);
  return parsed.success ? parsed.data : null;
}

/** Remembers that one did, at most once a day (or if the clock was set back). */
export function noteTailscale(db: Db, now: Date): void {
  const seen = tailscaleSeenAt(db);
  const ago = seen === null ? DAY : now.getTime() - Date.parse(seen);
  if (ago >= DAY || ago < 0) changeTailscale(db, { seen_at: now.toISOString() });
}

const changeTailscale = (db: Db, changes: { seen_at?: string; url?: string | null }) =>
  writeValue(db, TAILSCALE_KEY, { ...readValue(db, TAILSCALE_KEY), ...changes });

/** The server's address there, as its own PC said. Phones that were connected at home are told. */
export function getTailscaleUrl(db: Db): string | null {
  const parsed = TailscaleUrl.safeParse(readValue(db, TAILSCALE_KEY).url);
  return parsed.success ? parsed.data : null;
}

export const setTailscaleUrl = (db: Db, url: string | null): void => changeTailscale(db, { url });

/** How long after a device came through Tailscale it still counts as used. */
const TAILSCALE_MS = 30 * DAY;

export function usesTailscale(db: Db, now: Date): boolean {
  const seen = tailscaleSeenAt(db);
  return seen !== null && now.getTime() - Date.parse(seen) <= TAILSCALE_MS;
}

const HOME_KEY = "home_network";

/** Whether the server was opened to the home network, where it isn't from the start. */
export const isHomeNetworkOn = (db: Db): boolean => readValue(db, HOME_KEY).on === true;

export function keepHomeNetworkOn(db: Db): void {
  if (!isHomeNetworkOn(db)) writeValue(db, HOME_KEY, { on: true });
}

const WORK_KEY = "work_calendars";
const WorkMarks = z.record(z.string(), z.boolean());

/** The calendars marked as work or not, by id. The rest go by whether they share only busy times. */
export type WorkMarks = z.infer<typeof WorkMarks>;

export function getWorkMarks(db: Db): WorkMarks {
  const parsed = WorkMarks.safeParse(readValue(db, WORK_KEY));
  return parsed.success ? parsed.data : {};
}

export function markWork(db: Db, calendarId: string, work: boolean): void {
  writeValue(db, WORK_KEY, { ...getWorkMarks(db), [calendarId]: work });
}

export const isWork = (marks: WorkMarks, calendarId: string, busyOnly: boolean): boolean =>
  marks[calendarId] ?? busyOnly;
