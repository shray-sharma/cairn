import { Slot, type ScheduleResponse, type ScheduleSlot } from "@cairn/shared";
import { doneBasicIds, listBasics } from "./basics.ts";
import type { Db } from "./db/client.ts";
import { checkinsOn, getSettings, type StoredSettings } from "./settings.ts";
import {
  addDays,
  instantInLogicalDay,
  logicalDateOf,
  logicalDayBounds,
} from "./time/logical-date.ts";

/** An unanswered check-in expires this long after its slot (SPEC §4.4). */
export const CHECKIN_TTL_MS = 90 * 60 * 1000;
/** How far ahead the schedule reaches, so clients keep working through a week offline. */
export const SCHEDULE_HORIZON_DAYS = 7;

export function slotInstant(settings: StoredSettings, slot: Slot, logicalDate: string): Date {
  return instantInLogicalDay(
    logicalDate,
    settings.checkin_times[slot],
    settings.timezone,
    settings.day_boundary_hour,
  );
}

export function currentLogicalDate(settings: StoredSettings, now: Date): string {
  return logicalDateOf(now, settings.timezone, settings.day_boundary_hour);
}

/** Whether a check-in is on, and was already when it was due. */
export function isAsked(settings: StoredSettings, slot: Slot, at: number): boolean {
  const since = settings.checkins_since[slot];
  return since !== null && at >= Date.parse(since);
}

/** The slots asked with `from <= at < to`, in time order. */
export function slotsBetween(settings: StoredSettings, from: Date, to: Date): ScheduleSlot[] {
  const first = addDays(currentLogicalDate(settings, from), -1);
  const last = addDays(currentLogicalDate(settings, to), 1);

  const result: ScheduleSlot[] = [];
  for (let date = first; date <= last; date = addDays(date, 1)) {
    for (const slot of Slot.options) {
      const at = slotInstant(settings, slot, date).getTime();
      if (at < from.getTime() || at >= to.getTime() || !isAsked(settings, slot, at)) continue;
      result.push({
        slot,
        logical_date: date,
        at: new Date(at).toISOString(),
        expires_at: new Date(at + CHECKIN_TTL_MS).toISOString(),
      });
    }
  }
  return result.toSorted((a, b) => a.at.localeCompare(b.at));
}

export function buildSchedule(db: Db, now: Date): ScheduleResponse {
  const settings = getSettings(db);
  const today = currentLogicalDate(settings, now);

  const days = [];
  // From yesterday: the phone finishes counting a day's screen time after the boundary (4.6c).
  for (let i = -1; i <= SCHEDULE_HORIZON_DAYS; i++) {
    const date = addDays(today, i);
    const { start, end } = logicalDayBounds(date, settings.timezone, settings.day_boundary_hour);
    days.push({ logical_date: date, starts_at: start.toISOString(), ends_at: end.toISOString() });
  }

  const horizon = new Date(now.getTime() + SCHEDULE_HORIZON_DAYS * 24 * 3600_000);
  return {
    generated_at: now.toISOString(),
    checkins_on: checkinsOn(settings),
    days,
    // Include slots still open (not yet expired) so a client can show one that's pending.
    slots: slotsBetween(settings, new Date(now.getTime() - CHECKIN_TTL_MS + 1), horizon),
    basics: listBasics(db, { activeOnly: true }),
    late_night_reasons: settings.late_night_reasons,
    today: { logical_date: today, done_basic_ids: doneBasicIds(db, today) },
  };
}
