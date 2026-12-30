import { createHash } from "node:crypto";
import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, or, sql } from "drizzle-orm";
import type {
  CalendarEvent,
  NextAction,
  Task,
  TaskChanges,
  TaskInput,
  SkipRequest,
  TaskRepeat,
  TaskStatus,
  TaskStatusInput,
  TodayResponse,
  DaysResponse,
} from "@cairn/shared";
import { nextRepeat } from "@cairn/shared";
import { getPhoneScreenTime } from "./activity.ts";
import { doneBasicIds, listBasics } from "./basics.ts";
import { unansweredCheckin } from "./checkins.ts";
import type { Db } from "./db/client.ts";
import { calendarCache, tasks } from "./db/schema.ts";
import { currentLogicalDate } from "./schedule.ts";
import {
  getDayStarted,
  getSettings,
  getWorkMarks,
  isWork,
  setDayStarted,
  type WorkMarks,
} from "./settings.ts";
import { addDays, logicalDayBounds } from "./time/logical-date.ts";

type TaskRow = typeof tasks.$inferSelect;
export type EventRow = typeof calendarCache.$inferSelect;

/** "What's next?" suggests an event starting within this long (SPEC §4.2). */
export const EVENT_SOON_MS = 30 * 60 * 1000;
export const DEFAULT_RANGE_DAYS = 7;

/**
 * The id of the task that follows a finished repeating one. The phone makes the same id, so the
 * two can't make two: the first 32 characters of the lowercase hex SHA-256 of `<id>:next`.
 */
export const nextTaskId = (id: string): string =>
  createHash("sha256").update(`${id}:next`).digest("hex").slice(0, 32);

const ruleOf = (row: TaskRow): TaskRepeat | null =>
  row.repeatJson === null ? null : (JSON.parse(row.repeatJson) as TaskRepeat);

const later = (a: string, b: string): string => (a > b ? a : b);

function toTask(db: Db, row: TaskRow): Task {
  const next =
    row.status === "done" && row.repeatJson !== null ? getRow(db, nextTaskId(row.id)) : undefined;
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    status: row.status,
    parent_id: row.parentId,
    scheduled_date: row.scheduledDate,
    due_date: row.dueDate,
    starred: row.starred,
    pick_date: row.pickDate,
    pick_order: row.pickOrder,
    rolled_count: row.rolledCount,
    source: row.source,
    created_at: row.createdAt,
    completed_at: row.completedAt,
    repeat: ruleOf(row),
    next_date: next?.status === "open" ? next.scheduledDate : null,
  };
}

export function toEvent(row: EventRow, marks: WorkMarks): CalendarEvent {
  return {
    id: row.googleEventId,
    calendar_id: row.calendarId,
    title: row.title,
    all_day: row.allDay,
    busy_only: row.busyOnly,
    work: isWork(marks, row.calendarId, row.busyOnly),
    start: row.start,
    end: row.end,
    html_link: row.htmlLink,
    editable: row.editable,
    recurring: row.recurring,
  };
}

function getRow(db: Db, id: string): TaskRow | undefined {
  return db.select().from(tasks).where(eq(tasks.id, id)).get();
}

export function getTask(db: Db, id: string): Task | null {
  const row = getRow(db, id);
  return row ? toTask(db, row) : null;
}

export type UpsertResult = { kind: "ok"; task: Task } | { kind: "invalid"; message: string };

/** What a new status changes: when it was completed, and its place in the picks. */
function statusFields(status: TaskStatus, existing: TaskRow | undefined, now: Date) {
  const leavesPicks = status === "dropped" || status === "someday";
  return {
    status,
    completedAt: status === "done" ? (existing?.completedAt ?? now.toISOString()) : null,
    ...(leavesPicks ? { pickDate: null, pickOrder: null } : {}),
    // A goal doesn't repeat. A deleted task keeps its rule, for Undo.
    ...(status === "someday" ? { repeatJson: null } : {}),
  };
}

/** The rule as stored; undefined (Drizzle leaves the column alone) when none was sent. */
const repeatColumn = (repeat: TaskRepeat | null | undefined) =>
  repeat === undefined ? undefined : repeat === null ? null : JSON.stringify(repeat);

/**
 * Where a repeating task goes after a tick or skip that counts from `after`. One sent late can have
 * its next day here already: then it's the latest that has come, and one of today's picks, as
 * startDay would have it.
 */
function nextPlace(db: Db, rule: TaskRepeat, after: string, today: string) {
  let day = nextRepeat(rule, after);
  if (day > today) return { scheduledDate: day, pickDate: null, pickOrder: null };
  if (!rule.after_done) {
    for (let next = nextRepeat(rule, day); next <= today; next = nextRepeat(rule, day)) day = next;
  }
  const last = Math.max(-1, ...picksFor(db, today).map((t) => t.pick_order ?? -1));
  return { scheduledDate: day, pickDate: today, pickOrder: last + 1 };
}

/**
 * Keeps one open task in a repeating chain after a save: ticking makes the next one, or brings
 * back the one an untick dropped. Unticking drops it again, or, if it's already done, ends the
 * rule on this one. `before` is the task as it was.
 */
function followRepeat(
  db: Db,
  before: TaskRow | undefined,
  id: string,
  now: Date,
  tick: Pick<TaskStatusInput, "done_on" | "seen_date"> = {},
): void {
  const row = getRow(db, id);
  if (!row) return;
  const wasDone = before?.status === "done";
  const rule = ruleOf(row) ?? (before && wasDone ? ruleOf(before) : null);
  if (!rule || wasDone === (row.status === "done")) return;
  const nextId = nextTaskId(id);
  const next = getRow(db, nextId);

  if (wasDone) {
    if (next?.status === "open") {
      db.update(tasks)
        .set({ status: "dropped", pickDate: null, pickOrder: null })
        .where(eq(tasks.id, nextId))
        .run();
    } else if (next?.status === "done") {
      db.update(tasks).set({ repeatJson: null }).where(eq(tasks.id, id)).run();
    }
    return;
  }

  if (next && next.status !== "dropped") return;
  const today = currentLogicalDate(getSettings(db), now);
  const late = tick.done_on !== undefined && tick.done_on < today;
  const done = late && tick.done_on ? tick.done_on : today;
  const own = (late ? tick.seen_date : undefined) ?? row.scheduledDate ?? done;
  const fields = {
    title: row.title,
    description: row.description,
    starred: row.starred,
    repeatJson: row.repeatJson,
    parentId: row.parentId,
    ...nextPlace(db, rule, later(own, done), today),
    status: "open" as const,
    completedAt: null,
    rolledCount: 0,
  };
  if (next) db.update(tasks).set(fields).where(eq(tasks.id, nextId)).run();
  else {
    db.insert(tasks)
      .values({ id: nextId, ...fields, source: "manual", createdAt: now.toISOString() })
      .run();
  }
}

/**
 * Creates or replaces a task's editable fields. Completing sets `completed_at`; dropping or
 * moving to someday also takes it out of the picks.
 */
export function upsertTask(db: Db, id: string, input: TaskInput, now: Date): UpsertResult {
  return db.transaction((tx) => {
    if (input.parent_id !== null) {
      // Walk up from the new parent: a missing parent or a loop back to this task is invalid.
      let cursor: string | null = input.parent_id;
      for (let depth = 0; cursor !== null; depth++) {
        if (cursor === id || depth > 50) {
          return { kind: "invalid", message: "parent_id would make a loop" } as const;
        }
        const parent = getRow(tx, cursor);
        if (!parent) return { kind: "invalid", message: "No such parent task" } as const;
        cursor = parent.parentId;
      }
    }

    const existing = getRow(tx, id);
    const fields = {
      title: input.title,
      description: input.description,
      parentId: input.parent_id,
      scheduledDate: input.scheduled_date,
      dueDate: input.due_date,
      starred: input.starred,
      repeatJson: repeatColumn(input.repeat),
      ...statusFields(input.status, existing, now),
    };
    if (existing) {
      tx.update(tasks).set(fields).where(eq(tasks.id, id)).run();
    } else {
      tx.insert(tasks)
        .values({ id, ...fields, source: "manual", createdAt: now.toISOString() })
        .run();
    }
    followRepeat(tx, existing, id, now);
    const task = getTask(tx, id);
    if (!task) throw new Error("task vanished after upsert");
    return { kind: "ok", task } as const;
  });
}

/** Changes only the fields given; null for a task that doesn't exist. */
export function changeTask(
  db: Db,
  id: string,
  changes: TaskChanges & Pick<TaskStatusInput, "seen_date">,
  now: Date,
): Task | null {
  return db.transaction((tx) => {
    const existing = getRow(tx, id);
    if (!existing) return null;
    tx.update(tasks)
      .set({
        // Drizzle leaves out fields that are undefined.
        title: changes.title,
        description: changes.description,
        scheduledDate: changes.scheduled_date,
        dueDate: changes.due_date,
        starred: changes.starred,
        repeatJson: repeatColumn(changes.repeat),
        ...(changes.status === undefined ? {} : statusFields(changes.status, existing, now)),
      })
      .where(eq(tasks.id, id))
      .run();
    followRepeat(tx, existing, id, now, changes);
    return getTask(tx, id);
  });
}

/**
 * Skip this time: an open repeating task moves to its next day without counting as done. Nothing
 * changes if it isn't on `skip.date` any more, as when the same skip arrives twice.
 */
export function skipTask(db: Db, id: string, skip: SkipRequest, now: Date): Task | null {
  return db.transaction((tx) => {
    const row = getRow(tx, id);
    if (!row) return null;
    const rule = ruleOf(row);
    if (rule && row.status === "open" && row.scheduledDate === skip.date) {
      const today = currentLogicalDate(getSettings(tx), now);
      const on = skip.on !== undefined && skip.on < today ? skip.on : today;
      tx.update(tasks)
        .set({
          ...nextPlace(tx, rule, later(skip.date ?? on, on), today),
          rolledCount: 0,
        })
        .where(eq(tasks.id, id))
        .run();
    }
    return getTask(tx, id);
  });
}

/** Keep (SPEC §4.8): the user still wants it, so stop asking until it rolls 3 more times. */
export function keepTask(db: Db, id: string): Task | null {
  db.update(tasks).set({ rolledCount: 0 }).where(eq(tasks.id, id)).run();
  return getTask(db, id);
}

export type PicksResult =
  | { kind: "ok"; picks: Task[] }
  | { kind: "invalid"; message: string }
  | { kind: "not_found"; id: string }
  | { kind: "not_open"; id: string };

/** A day's picks in their order, with the done ones moved to the bottom (owner's call). */
function picksFor(db: Db, date: string): Task[] {
  return db
    .select()
    .from(tasks)
    .where(eq(tasks.pickDate, date))
    .orderBy(sql`${tasks.status} = 'done'`, asc(tasks.pickOrder), asc(tasks.createdAt))
    .all()
    .map((row) => toTask(db, row));
}

/**
 * Replaces a day's picks with `ids`, in order. Picks that are left out go back to the backlog;
 * a task picked for another day moves here. Done tasks may stay picked (they show ticked).
 */
export function setPicks(db: Db, date: string, ids: string[], now: Date): PicksResult {
  if (new Set(ids).size !== ids.length) return { kind: "invalid", message: "Duplicate task ids" };
  const today = currentLogicalDate(getSettings(db), now);
  if (date < today) return { kind: "invalid", message: "Can't change picks of a past day" };

  return db.transaction((tx) => {
    for (const id of ids) {
      const row = getRow(tx, id);
      if (!row) return { kind: "not_found", id } as const;
      if (row.status !== "open" && !(row.status === "done" && row.pickDate === date)) {
        return { kind: "not_open", id } as const;
      }
    }
    const current = tx
      .select({ id: tasks.id })
      .from(tasks)
      .where(eq(tasks.pickDate, date))
      .all()
      .map((r) => r.id)
      .filter((id) => !ids.includes(id));
    if (current.length > 0) {
      tx.update(tasks)
        .set({ pickDate: null, pickOrder: null })
        .where(inArray(tasks.id, current))
        .run();
    }
    ids.forEach((id, order) => {
      tx.update(tasks).set({ pickDate: date, pickOrder: order }).where(eq(tasks.id, id)).run();
    });
    return { kind: "ok", picks: picksFor(tx, date) } as const;
  });
}

/** A day's picks in the order they were put in, ticked ones too. */
function pickOrder(db: Db, date: string): string[] {
  return db
    .select({ id: tasks.id })
    .from(tasks)
    .where(eq(tasks.pickDate, date))
    .orderBy(asc(tasks.pickOrder), asc(tasks.createdAt))
    .all()
    .map((r) => r.id);
}

/** Makes a task one of a day's picks, or moves it: before the pick `before`, else last. */
export function placePick(
  db: Db,
  date: string,
  id: string,
  before: string | null,
  now: Date,
): PicksResult {
  return db.transaction((tx) => {
    const ids = pickOrder(tx, date).filter((other) => other !== id);
    const at = before === null ? -1 : ids.indexOf(before);
    ids.splice(at === -1 ? ids.length : at, 0, id);
    return setPicks(tx, date, ids, now);
  });
}

/** Sends one of a day's picks back to the backlog. */
export function removePick(db: Db, date: string, id: string, now: Date): PicksResult {
  return db.transaction((tx) =>
    setPicks(
      tx,
      date,
      pickOrder(tx, date).filter((other) => other !== id),
      now,
    ),
  );
}

/**
 * Roll-forward (SPEC §4.8): open picks from before today go back to the backlog and their
 * `rolled_count` goes up by one. Idempotent, so it runs every scheduler tick. A server that was
 * off for days counts it once.
 */
export function rollForward(db: Db, now: Date): number {
  const today = currentLogicalDate(getSettings(db), now);
  const result = db
    .update(tasks)
    .set({ pickDate: null, pickOrder: null, rolledCount: sql`${tasks.rolledCount} + 1` })
    .where(and(eq(tasks.status, "open"), isNotNull(tasks.pickDate), lt(tasks.pickDate, today)))
    .run();
  return result.changes;
}

/**
 * The start of a logical day, once per day (the marker), so what's moved back to the backlog
 * afterwards stays there. An unfinished repeating task whose next day has come moves to it, and
 * every task planned for a day since the last start becomes one of today's picks. Days from
 * before the first run are never picked up. Returns how many were picked.
 */
export function startDay(db: Db, now: Date): number {
  const today = currentLogicalDate(getSettings(db), now);
  return db.transaction((tx) => {
    const last = getDayStarted(tx) ?? addDays(today, -1);
    if (today <= last) return 0;

    const overdue = tx
      .select()
      .from(tasks)
      .where(
        and(eq(tasks.status, "open"), isNotNull(tasks.repeatJson), lt(tasks.scheduledDate, today)),
      )
      .all();
    for (const row of overdue) {
      const rule = ruleOf(row);
      if (!rule || rule.after_done || row.scheduledDate === null) continue;
      let day = row.scheduledDate;
      for (let next = nextRepeat(rule, day); next <= today; next = nextRepeat(rule, day)) {
        day = next;
      }
      tx.update(tasks).set({ scheduledDate: day }).where(eq(tasks.id, row.id)).run();
    }

    const due = tx
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.status, "open"),
          isNull(tasks.parentId),
          isNull(tasks.pickDate),
          gt(tasks.scheduledDate, last),
          lte(tasks.scheduledDate, today),
        ),
      )
      .all()
      .map((row) => toTask(tx, row))
      .toSorted(compareBacklog);
    const picked = picksFor(tx, today);
    const first = Math.max(-1, ...picked.map((t) => t.pick_order ?? -1)) + 1;
    due.forEach((task, i) => {
      tx.update(tasks)
        .set({ pickDate: today, pickOrder: first + i })
        .where(eq(tasks.id, task.id))
        .run();
    });
    setDayStarted(tx, today);
    return due.length;
  });
}

/** Events that overlap `[from, to)` logical days, all-day ones first, then by start. */
export function eventsBetween(db: Db, firstDate: string, lastDate: string, from: Date, to: Date) {
  // `start`/`end` mix dates and instants; a day of slack either side makes the string compare
  // safe, and the exact check happens below.
  const rows = db
    .select()
    .from(calendarCache)
    .where(
      and(
        lte(calendarCache.start, addDays(lastDate, 2)),
        gte(calendarCache.end, addDays(firstDate, -1)),
      ),
    )
    .all();
  const marks = getWorkMarks(db);
  return rows
    .map((row) => toEvent(row, marks))
    .filter((e) => eventOverlaps(e, firstDate, lastDate, from, to));
}

function eventOverlaps(
  e: CalendarEvent,
  firstDate: string,
  lastDate: string,
  from: Date,
  to: Date,
): boolean {
  if (e.all_day) return e.start <= lastDate && e.end > firstDate;
  return Date.parse(e.start) < to.getTime() && Date.parse(e.end) > from.getTime();
}

function sortEvents(events: CalendarEvent[]): CalendarEvent[] {
  return events.toSorted((a, b) => {
    if (a.all_day !== b.all_day) return a.all_day ? -1 : 1;
    const byStart = a.all_day
      ? a.start.localeCompare(b.start)
      : Date.parse(a.start) - Date.parse(b.start);
    return byStart || a.title.localeCompare(b.title);
  });
}

/** Nulls last. */
function byDate(x: string | null, y: string | null): number {
  return x === y ? 0 : x === null ? 1 : y === null ? -1 : x.localeCompare(y);
}

/**
 * Backlog order (SPEC §4.2a): open before done, then starred, due date, scheduled date, oldest.
 */
export function compareBacklog(a: Task, b: Task): number {
  if ((a.status === "done") !== (b.status === "done")) return a.status === "done" ? 1 : -1;
  if (a.starred !== b.starred) return a.starred ? -1 : 1;
  return (
    byDate(a.due_date, b.due_date) ||
    byDate(a.scheduled_date, b.scheduled_date) ||
    a.created_at.localeCompare(b.created_at) ||
    a.id.localeCompare(b.id)
  );
}

/** The deepest first open subtask, so "What's next?" shows the smallest step. */
function smallestStep(task: Task, subtasks: Task[]): Task {
  let current = task;
  for (let depth = 0; depth < 50; depth++) {
    const child = subtasks.find((t) => t.parent_id === current.id);
    if (!child) break;
    current = child;
  }
  return current;
}

export function nextAction(
  now: Date,
  today: string,
  events: CalendarEvent[],
  picks: Task[],
  subtasks: Task[],
  scheduled: Task[],
): NextAction | null {
  const soon = events
    .filter((e) => !e.all_day)
    .filter((e) => {
      const start = Date.parse(e.start);
      return start >= now.getTime() && start - now.getTime() <= EVENT_SOON_MS;
    })
    .toSorted((a, b) => Date.parse(a.start) - Date.parse(b.start))[0];
  if (soon) return { kind: "event", event: soon };

  const pick = picks.find((t) => t.status === "open");
  if (pick) return { kind: "task", task: smallestStep(pick, subtasks), reason: "pick" };

  const oldest = scheduled
    .filter((t) => t.status === "open" && t.scheduled_date !== null && t.scheduled_date <= today)
    .toSorted((a, b) => a.created_at.localeCompare(b.created_at))[0];
  if (oldest) return { kind: "task", task: oldest, reason: "scheduled" };
  return null;
}

export function buildToday(db: Db, now: Date, date?: string): TodayResponse {
  const settings = getSettings(db);
  const today = currentLogicalDate(settings, now);
  const day = date ?? today;
  const { start, end } = logicalDayBounds(day, settings.timezone, settings.day_boundary_hour);

  const events = sortEvents(eventsBetween(db, day, day, start, end));
  const picks = picksFor(db, day);
  // Tasks finished today stay listed (struck through) and settle out at the day boundary.
  const todayStart = logicalDayBounds(today, settings.timezone, settings.day_boundary_hour).start;
  const listed = db
    .select()
    .from(tasks)
    .where(
      or(
        eq(tasks.status, "open"),
        and(eq(tasks.status, "done"), gte(tasks.completedAt, todayStart.toISOString())),
      ),
    )
    .orderBy(asc(tasks.createdAt), asc(tasks.id))
    .all()
    .map((row) => toTask(db, row));
  const open = listed.filter((t) => t.status === "open");
  const unpicked = listed.filter((t) => t.parent_id === null && t.pick_date === null);
  const waits = (t: Task) =>
    t.status === "open" && !!t.repeat && t.scheduled_date !== null && t.scheduled_date > today;
  const backlog = unpicked.filter((t) => !waits(t)).toSorted(compareBacklog);
  const repeating = unpicked
    .filter(waits)
    .toSorted(
      (a, b) => byDate(a.scheduled_date, b.scheduled_date) || a.title.localeCompare(b.title),
    );
  const subtasks = listed.filter((t) => t.parent_id !== null);
  const goals = db
    .select()
    .from(tasks)
    .where(and(eq(tasks.status, "someday"), isNull(tasks.parentId)))
    .orderBy(asc(tasks.createdAt), asc(tasks.id))
    .all()
    .map((row) => toTask(db, row))
    .toSorted(compareBacklog);

  return {
    logical_date: day,
    is_today: day === today,
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    events,
    picks,
    backlog,
    repeating,
    goals,
    phone_screen_time: getPhoneScreenTime(db, day),
    subtasks,
    basics: listBasics(db, { activeOnly: true }),
    done_basic_ids: doneBasicIds(db, day),
    next:
      day === today
        ? nextAction(
            now,
            today,
            events,
            picks,
            open.filter((t) => t.parent_id !== null),
            open,
          )
        : null,
    unanswered_checkin: day === today ? unansweredCheckin(db, settings, today) : null,
  };
}

export function buildDays(
  db: Db,
  now: Date,
  startDate?: string,
  count = DEFAULT_RANGE_DAYS,
): DaysResponse {
  const settings = getSettings(db);
  const today = currentLogicalDate(settings, now);
  const first = startDate ?? today;
  const last = addDays(first, count - 1);
  const bounds = (d: string) => logicalDayBounds(d, settings.timezone, settings.day_boundary_hour);

  const events = eventsBetween(db, first, last, bounds(first).start, bounds(last).end);
  const scheduled = db
    .select()
    .from(tasks)
    .where(
      and(
        isNull(tasks.parentId),
        inArray(tasks.status, ["open", "done"]),
        gte(tasks.scheduledDate, first),
        lte(tasks.scheduledDate, last),
      ),
    )
    .all()
    .map((row) => toTask(db, row));

  const days = [];
  for (let i = 0; i < count; i++) {
    const date = addDays(first, i);
    const { start, end } = bounds(date);
    days.push({
      logical_date: date,
      events: sortEvents(events.filter((e) => eventOverlaps(e, date, date, start, end))),
      tasks: scheduled.filter((t) => t.scheduled_date === date).toSorted(compareBacklog),
    });
  }
  return { today, days };
}
