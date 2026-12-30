// History (SPEC 4.12): what each logical day held, and the daily calendar snapshot behind it.
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, min } from "drizzle-orm";
import type {
  CalendarEvent,
  CheckinNote,
  HistoryCheckin,
  HistoryDay,
  HistoryResponse,
  ImportedEntry,
  PhoneScreenTimeDay,
  ScreenTimeDay,
} from "@cairn/shared";
import { emptyPhoneDay } from "./activity.ts";
import type { Db } from "./db/client.ts";
import {
  audio,
  basics,
  basicsLog,
  checkins,
  dayStats,
  pastEvents,
  gameSessions,
  games,
  googleAccount,
  importedDone,
  importedEntries,
  notes,
  phoneScreenTime,
  screenTime,
  tasks,
  journalEntries,
} from "./db/schema.ts";
import { currentLogicalDate } from "./schedule.ts";
import { getSettings, getWorkMarks, isWork } from "./settings.ts";
import { eventsBetween } from "./tasks.ts";
import { journalByDay } from "./journal.ts";
import { toClip } from "./voice.ts";
import { addDays, logicalDateOf, logicalDayBounds } from "./time/logical-date.ts";

/** Days the calendar cache still covers in full, today included (google.ts keeps 7 days back). */
export const SNAPSHOT_DAYS = 7;

/** Minutes of timed events inside `[from, to)`, where events overlap counted once. */
export function eventMinutes(events: CalendarEvent[], from: Date, to: Date): number {
  const spans = events
    .filter((e) => !e.all_day)
    .map((e) => [
      Math.max(Date.parse(e.start), from.getTime()),
      Math.min(Date.parse(e.end), to.getTime()),
    ])
    .filter(([s, e]) => (e ?? 0) > (s ?? 0))
    .toSorted((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
  let total = 0;
  let end = -Infinity;
  for (const [s = 0, e = 0] of spans) {
    if (e <= end) continue;
    total += e - Math.max(s, end);
    end = e;
  }
  return Math.round(total / 60_000);
}

/**
 * Records what the calendar held on each of the last 7 days, today included, while the cache still
 * has them. Older days keep their snapshot. Skipped while the calendar isn't connected and synced,
 * so an empty cache never overwrites a real day with zero.
 */
export function recordDayStats(db: Db, now: Date): number {
  const account = db.select().from(googleAccount).get();
  if (!account?.lastSyncedAt || account.needsReauthAt) return 0;
  const settings = getSettings(db);
  const today = currentLogicalDate(settings, now);
  // Only after a sync since the last snapshot (the scheduler calls this every tick).
  const current = db.select().from(dayStats).where(eq(dayStats.logicalDate, today)).get();
  if (current && current.updatedAt >= account.lastSyncedAt) return 0;
  const first = addDays(today, -(SNAPSHOT_DAYS - 1));
  const bounds = (d: string) => logicalDayBounds(d, settings.timezone, settings.day_boundary_hour);
  const events = eventsBetween(db, first, today, bounds(first).start, bounds(today).end);
  const at = now.toISOString();
  db.transaction((tx) => {
    for (let i = 0; i < SNAPSHOT_DAYS; i++) {
      const date = addDays(first, i);
      const { start, end } = bounds(date);
      const onDay = events.filter((e) =>
        e.all_day
          ? e.start <= date && e.end > date
          : Date.parse(e.start) < end.getTime() && Date.parse(e.end) > start.getTime(),
      );
      const row = {
        events: onDay.length,
        eventMinutes: eventMinutes(onDay, start, end),
        updatedAt: at,
      };
      tx.insert(dayStats)
        .values({ logicalDate: date, ...row })
        .onConflictDoUpdate({ target: dayStats.logicalDate, set: row })
        .run();
      // The events themselves, so History can list them after the cache lets them go.
      tx.delete(pastEvents).where(eq(pastEvents.logicalDate, date)).run();
      if (onDay.length > 0) {
        tx.insert(pastEvents)
          .values(
            onDay.map((e) => ({
              logicalDate: date,
              calendarId: e.calendar_id,
              googleEventId: e.id,
              title: e.title,
              start: e.start,
              end: e.end,
              allDay: e.all_day,
              busyOnly: e.busy_only,
              updatedAt: at,
            })),
          )
          .onConflictDoNothing()
          .run();
      }
    }
  });
  return SNAPSHOT_DAYS;
}

function parseTags(json: string | null): string[] {
  if (!json) return [];
  try {
    const value: unknown = JSON.parse(json);
    return Array.isArray(value) ? value.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

const SLOT_ORDER = ["morning", "afternoon", "evening", "late_night"];

/** The first day anything was recorded, imports included; null with nothing yet. */
export function firstRecordedDate(db: Db): string | null {
  const firsts = [
    db
      .select({ d: min(checkins.logicalDate) })
      .from(checkins)
      .where(eq(checkins.status, "answered"))
      .get()?.d,
    db
      .select({ d: min(basicsLog.logicalDate) })
      .from(basicsLog)
      .get()?.d,
    db
      .select({ d: min(importedEntries.logicalDate) })
      .from(importedEntries)
      .get()?.d,
    db
      .select({ d: min(importedDone.logicalDate) })
      .from(importedDone)
      .get()?.d,
    db
      .select({ d: min(screenTime.logicalDate) })
      .from(screenTime)
      .get()?.d,
    db
      .select({ d: min(phoneScreenTime.logicalDate) })
      .from(phoneScreenTime)
      .get()?.d,
    db
      .select({ d: min(gameSessions.logicalDate) })
      .from(gameSessions)
      .get()?.d,
    db
      .select({ d: min(notes.logicalDate) })
      .from(notes)
      .get()?.d,
    db
      .select({ d: min(journalEntries.logicalDate) })
      .from(journalEntries)
      .get()?.d,
  ].filter((d): d is string => typeof d === "string");
  return firsts.toSorted()[0] ?? null;
}

/** `count` days ending with `last` (default today), or "all" from the first recorded day. */
export function buildHistory(
  db: Db,
  now: Date,
  count: number | "all",
  last?: string,
): HistoryResponse {
  const settings = getSettings(db);
  const today = currentLogicalDate(settings, now);
  const to = last ?? today;
  const first = count === "all" ? firstRecordedDate(db) : null;
  const from =
    count === "all" ? (first !== null && first < to ? first : to) : addDays(to, -(count - 1));
  const tz = settings.timezone;
  const boundary = settings.day_boundary_hour;
  const rangeStart = logicalDayBounds(from, tz, boundary).start.toISOString();
  const rangeEnd = logicalDayBounds(to, tz, boundary).end.toISOString();
  const dateOf = (iso: string) => logicalDateOf(new Date(iso), tz, boundary);

  const answered = db
    .select()
    .from(checkins)
    .where(
      and(
        eq(checkins.status, "answered"),
        gte(checkins.logicalDate, from),
        lte(checkins.logicalDate, to),
      ),
    )
    .all();
  const clips = answered.length
    ? db
        .select()
        .from(audio)
        .where(
          inArray(
            audio.checkinId,
            answered.map((c) => c.id),
          ),
        )
        .orderBy(asc(audio.createdAt))
        .all()
    : [];

  const ticked = db
    .select({ date: basicsLog.logicalDate, id: basics.id, label: basics.label, sort: basics.sort })
    .from(basicsLog)
    .innerJoin(basics, eq(basics.id, basicsLog.basicId))
    .where(and(gte(basicsLog.logicalDate, from), lte(basicsLog.logicalDate, to)))
    .orderBy(asc(basics.sort), asc(basics.label))
    .all();

  // Each basic's first logical day, and the day it was turned off (null: still on). Turned off on
  // a day, it isn't that day's: it left the list. Ones turned off before that was kept never count.
  const spans = db
    .select({
      id: basics.id,
      createdAt: basics.createdAt,
      active: basics.active,
      off: basics.deactivatedAt,
    })
    .from(basics)
    .all()
    .flatMap((b) =>
      b.active || b.off !== null
        ? [
            {
              id: b.id,
              from: dateOf(b.createdAt),
              until: b.active || b.off === null ? null : dateOf(b.off),
            },
          ]
        : [],
    );
  /** The basics there were that day, plus any ticked (a ticked one was there, whatever its dates). */
  /** The basics there were on a day: added by its end and not turned off before it, plus any ticked. */
  const basicsThere = (date: string, tickedIds: string[]) => [
    ...new Set([
      ...spans
        .filter((b) => b.from <= date && (b.until === null || b.until > date))
        .map((b) => b.id),
      ...tickedIds,
    ]),
  ];

  const finished = db
    .select({ title: tasks.title, completedAt: tasks.completedAt })
    .from(tasks)
    .where(
      and(
        eq(tasks.status, "done"),
        isNull(tasks.parentId),
        isNotNull(tasks.completedAt),
        gte(tasks.completedAt, rangeStart),
        lte(tasks.completedAt, rangeEnd),
      ),
    )
    .orderBy(asc(tasks.completedAt))
    .all();

  const stats = new Map(
    db
      .select()
      .from(dayStats)
      .where(and(gte(dayStats.logicalDate, from), lte(dayStats.logicalDate, to)))
      .all()
      .map((r) => [r.logicalDate, { count: r.events, minutes: r.eventMinutes }]),
  );
  const marks = getWorkMarks(db);
  const listed = new Map<string, CalendarEvent[]>();
  for (const r of db
    .select()
    .from(pastEvents)
    .where(and(gte(pastEvents.logicalDate, from), lte(pastEvents.logicalDate, to)))
    .all()) {
    const list = listed.get(r.logicalDate) ?? [];
    list.push({
      id: r.googleEventId,
      calendar_id: r.calendarId,
      title: r.title,
      all_day: r.allDay,
      busy_only: r.busyOnly,
      work: isWork(marks, r.calendarId, r.busyOnly),
      start: r.start,
      end: r.end,
      // A past day's events, as they were: shown, not changed.
      html_link: null,
      editable: false,
      recurring: false,
    });
    listed.set(r.logicalDate, list);
  }
  /** All-day first, then by start. Null for days from before events were kept. */
  const eventList = (date: string): CalendarEvent[] | null => {
    const list = listed.get(date);
    if (list) {
      return list.toSorted(
        (a, b) => Number(b.all_day) - Number(a.all_day) || a.start.localeCompare(b.start),
      );
    }
    return stats.get(date)?.count === 0 ? [] : null;
  };

  /** The snapshot's count and minutes, and the same without work events. */
  const dayEvents = (date: string) => {
    const stat = stats.get(date);
    if (!stat) return null;
    const list = eventList(date);
    if (!list) return { ...stat, without_busy: null };
    const own = list.filter((e) => !e.work);
    const { start, end } = logicalDayBounds(date, tz, boundary);
    return { ...stat, without_busy: { count: own.length, minutes: eventMinutes(own, start, end) } };
  };

  const screen = new Map<string, ScreenTimeDay>();
  for (const r of db
    .select()
    .from(screenTime)
    .where(and(gte(screenTime.logicalDate, from), lte(screenTime.logicalDate, to)))
    .all()) {
    const day = screen.get(r.logicalDate) ?? { games: 0, youtube: 0, reddit: 0, other: 0 };
    day[r.category] = r.seconds;
    screen.set(r.logicalDate, day);
  }
  const phone = new Map<string, PhoneScreenTimeDay>();
  for (const r of db
    .select()
    .from(phoneScreenTime)
    .where(and(gte(phoneScreenTime.logicalDate, from), lte(phoneScreenTime.logicalDate, to)))
    .all()) {
    const day = phone.get(r.logicalDate) ?? emptyPhoneDay();
    day[r.category] = r.seconds;
    phone.set(r.logicalDate, day);
  }

  const sessions = db
    .select({
      date: gameSessions.logicalDate,
      name: games.name,
      startedAt: gameSessions.startedAt,
      endedAt: gameSessions.endedAt,
      worthIt: gameSessions.worthIt,
    })
    .from(gameSessions)
    .innerJoin(games, eq(games.id, gameSessions.gameId))
    .where(and(gte(gameSessions.logicalDate, from), lte(gameSessions.logicalDate, to)))
    .orderBy(asc(gameSessions.startedAt))
    .all();

  const captureNotes = db
    .select({ date: notes.logicalDate, text: notes.text })
    .from(notes)
    .where(
      and(eq(notes.source, "capture"), gte(notes.logicalDate, from), lte(notes.logicalDate, to)),
    )
    .orderBy(asc(notes.createdAt))
    .all();

  const imported = new Map<string, ImportedEntry[]>();
  for (const r of db
    .select()
    .from(importedEntries)
    .where(and(gte(importedEntries.logicalDate, from), lte(importedEntries.logicalDate, to)))
    .orderBy(asc(importedEntries.at))
    .all()) {
    const list = imported.get(r.logicalDate) ?? [];
    list.push({ source: r.source, at: r.at, mood: r.mood, tags: parseTags(r.tags), note: r.note });
    imported.set(r.logicalDate, list);
  }
  const importedGoals = db
    .select()
    .from(importedDone)
    .where(and(gte(importedDone.logicalDate, from), lte(importedDone.logicalDate, to)))
    .orderBy(asc(importedDone.label))
    .all();

  const journal = journalByDay(db);
  const days: HistoryDay[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const dayCheckins: HistoryCheckin[] = answered
      .filter((c) => c.logicalDate === date)
      .toSorted((a, b) => SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot))
      .map((c) => ({
        id: c.id,
        slot: c.slot,
        responded_at: c.respondedAt,
        mood: c.mood,
        energy: c.energy,
        late_night: c.lateNight,
        tags: parseTags(c.tags),
        note: c.note,
        clips: clips.filter((a) => a.checkinId === c.id).map(toClip),
      }));
    const tickedThen = ticked.filter((b) => b.date === date);
    const there = basicsThere(
      date,
      tickedThen.map((b) => b.id),
    );
    days.push({
      logical_date: date,
      checkins: dayCheckins,
      basics_done: tickedThen.map((b) => b.label),
      basic_ids_done: tickedThen.map((b) => b.id),
      basics_total: there.length,
      basic_ids: there,
      tasks_done: finished
        .filter((t) => t.completedAt !== null && dateOf(t.completedAt) === date)
        .map((t) => t.title),
      events: dayEvents(date),
      event_list: eventList(date),
      screen_time: screen.get(date) ?? null,
      phone_screen_time: phone.get(date) ?? null,
      games: sessions
        .filter((s) => s.date === date)
        .map((s) => ({
          name: s.name,
          started_at: s.startedAt,
          minutes: Math.round(
            (Date.parse(s.endedAt ?? now.toISOString()) - Date.parse(s.startedAt)) / 60_000,
          ),
          worth_it: s.worthIt,
        })),
      notes: captureNotes.filter((n) => n.date === date).map((n) => n.text),
      imported: imported.get(date) ?? [],
      imported_done: importedGoals
        .filter((g) => g.logicalDate === date)
        .map((g) => ({ source: g.source, label: g.label })),
      journal: journal.get(date) ?? [],
    });
  }
  return { today, days };
}

/**
 * What was typed or said at every check-in, newest first (the journal's search). A clip whose
 * check-in was closed without saving it is one of its own, until it goes. Journal recordings are
 * left out: they're in the Journal, with their entry.
 */
export function listCheckinNotes(db: Db): CheckinNote[] {
  const settings = getSettings(db);
  const clips = db
    .select({ clip: audio })
    .from(audio)
    .leftJoin(journalEntries, eq(journalEntries.id, audio.id))
    .where(isNull(journalEntries.id))
    .orderBy(asc(audio.createdAt))
    .all()
    .map((r) => toClip(r.clip));
  const answered: CheckinNote[] = db
    .select()
    .from(checkins)
    .where(eq(checkins.status, "answered"))
    .all()
    .map((c) => {
      const own = clips.filter((clip) => clip.checkin_id === c.id);
      return {
        id: c.id,
        slot: c.slot,
        logical_date: c.logicalDate,
        at: c.respondedAt ?? c.scheduledAt,
        mood: c.mood,
        // The words can have been cleared from the note: then they're only in its recordings.
        text:
          c.note?.trim() ||
          own
            .map((clip) => clip.transcript.trim())
            .join(" ")
            .trim(),
        clips: own,
      };
    });
  const unsaved: CheckinNote[] = clips
    .filter((clip) => clip.checkin_id === null)
    .map((clip) => ({
      id: clip.id,
      slot: null,
      logical_date: currentLogicalDate(settings, new Date(clip.created_at)),
      at: clip.created_at,
      mood: null,
      text: clip.transcript.trim(),
      clips: [clip],
    }));
  return [...answered, ...unsaved]
    .filter((n) => n.text !== "")
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
