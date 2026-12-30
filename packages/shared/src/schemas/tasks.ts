import { z } from "zod";
import { PhoneScreenTimeDay } from "./activity.ts";
import { ClientId, LogicalDate } from "./checkins.ts";
import { Timestamp } from "./common.ts";
import { Basic, ScheduleSlot } from "./schedule.ts";

/**
 * No limit on a day's picks (SPEC 4.2; the old cap of 3 discouraged small tasks, owner's call
 * 2026-12-14). This only bounds a request; no one picks this many.
 */
export const MAX_PICKS = 100;

export const TaskStatus = z.enum(["open", "done", "dropped", "someday"]).meta({ id: "TaskStatus" });
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TaskSource = z.enum(["manual", "capture", "make_smaller"]).meta({ id: "TaskSource" });

export const RepeatUnit = z.enum(["day", "week", "month"]).meta({ id: "RepeatUnit" });

/**
 * How a task repeats. One flat object, because the Android client is generated from it.
 * - `after_done`: `every` days, weeks or months after it's ticked.
 * - Otherwise on certain days: every `every` weeks on `weekdays`, or every `every` months on
 *   `month_day`, counted from the week or month of `from`.
 * The date rules are in `repeat.ts`.
 */
export const TaskRepeat = z
  .object({
    after_done: z.boolean(),
    every: z.int().min(1).max(99),
    unit: RepeatUnit,
    /** 0 is Sunday, 6 is Saturday. */
    weekdays: z.array(z.int().min(0).max(6)).max(7),
    /** A month without it uses its last day. */
    month_day: z.int().min(1).max(31).nullable(),
    /** The day the rhythm counts from. */
    from: LogicalDate.nullable(),
  })
  .superRefine((r, ctx) => {
    const bad = (message: string) => ctx.addIssue({ code: "custom", message });
    if (new Set(r.weekdays).size !== r.weekdays.length) bad("A weekday is in there twice");
    if (r.after_done) {
      if (r.weekdays.length > 0 || r.month_day !== null || r.from !== null) {
        bad("After it's done takes only a number and a unit");
      }
      return;
    }
    if (r.every > 12) bad("Every 1 to 12 weeks or months");
    if (r.from === null) bad("Needs the day it counts from");
    if (r.unit === "day") bad("Certain days are by week or month");
    if (r.unit === "week" && (r.weekdays.length === 0 || r.month_day !== null)) {
      bad("By week takes weekdays");
    }
    if (r.unit === "month" && (r.month_day === null || r.weekdays.length > 0)) {
      bad("By month takes a day of the month");
    }
  })
  .meta({ id: "TaskRepeat" });
export type TaskRepeat = z.infer<typeof TaskRepeat>;

/**
 * The fields a client sets. Picks are set with PUT /api/days/{date}/picks, and the server keeps
 * `rolled_count`, `created_at` and `completed_at`.
 */
export const TaskInput = z
  .object({
    title: z.string().trim().min(1).max(200),
    /** The user's own note. */
    description: z.string().max(4000).nullable(),
    status: TaskStatus,
    parent_id: ClientId.nullable(),
    /** The logical day it's planned for (Week view). */
    scheduled_date: LogicalDate.nullable(),
    due_date: LogicalDate.nullable(),
    starred: z.boolean(),
    /**
     * Null: it doesn't repeat. Left out: stays as it is, so an app that doesn't know about
     * repeating can't erase it by saving a task.
     */
    repeat: TaskRepeat.nullable().optional(),
  })
  .meta({ id: "TaskInput" });
export type TaskInput = z.infer<typeof TaskInput>;

export const Task = TaskInput.extend({
  id: z.string(),
  /** The logical day it's one of the picks for. */
  pick_date: LogicalDate.nullable(),
  pick_order: z.int().nullable(),
  /** How many times it went back to the backlog unfinished. */
  rolled_count: z.int(),
  source: TaskSource,
  created_at: Timestamp,
  completed_at: Timestamp.nullable(),
  /** On a finished repeating task, the day of the next one while that one is open. */
  next_date: LogicalDate.nullable().optional(),
}).meta({ id: "Task" });
export type Task = z.infer<typeof Task>;

/**
 * Only a task's status, so a tick sent late (the phone was offline) can't undo an edit made
 * meanwhile on another device.
 */
export const TaskStatusInput = z
  .object({
    status: TaskStatus,
    /**
     * The logical day it was ticked, for a tick sent later. A repeating task's next day counts
     * from it. Ignored if it's after today.
     */
    done_on: LogicalDate.optional(),
    /**
     * The `scheduled_date` it had when it was ticked. The server may have moved a repeating task to
     * a later day since, and that one is still to do.
     */
    seen_date: LogicalDate.optional(),
  })
  .meta({ id: "TaskStatusInput" });
export type TaskStatusInput = z.infer<typeof TaskStatusInput>;

/**
 * Only the fields that changed, so an edit sent late (the phone was offline) can't undo one made
 * meanwhile on another device.
 */
export const TaskChanges = TaskInput.omit({ parent_id: true })
  .partial()
  /** As in TaskStatusInput. */
  .extend({ done_on: LogicalDate.optional() })
  .refine((changes) => Object.keys(changes).some((key) => key !== "done_on"), {
    message: "Nothing to change",
  })
  .meta({ id: "TaskChanges" });
export type TaskChanges = z.infer<typeof TaskChanges>;

/**
 * Skip this time: `date` is the `scheduled_date` the client saw. If the task is at another one by
 * now, nothing changes, so it's safe to replay. `on` is the logical day it was skipped, for a skip
 * sent later; ignored if it's after today.
 */
export const SkipRequest = z
  .object({ date: LogicalDate.nullable(), on: LogicalDate.optional() })
  .meta({ id: "SkipRequest" });
export type SkipRequest = z.infer<typeof SkipRequest>;

export const TaskIdParams = z.object({ id: ClientId });

export const DateParams = z.object({ date: LogicalDate });

/** Replaces a day's picks, in order. Tasks left out go back to the backlog. Safe to replay. */
export const PicksRequest = z
  .object({ task_ids: z.array(ClientId).max(MAX_PICKS) })
  .meta({ id: "PicksRequest" });
export type PicksRequest = z.infer<typeof PicksRequest>;

/**
 * One pick's place: before another of that day's picks, or last (null, or when that one is gone).
 * It leaves the other picks alone, so it can be sent late too.
 */
export const PickInput = z.object({ before: ClientId.nullable() }).meta({ id: "PickInput" });
export type PickInput = z.infer<typeof PickInput>;

export const PickParams = z.object({ date: LogicalDate, id: ClientId });

export const PicksResponse = z
  .object({ logical_date: LogicalDate, picks: z.array(Task) })
  .meta({ id: "PicksResponse" });

/** A Google Calendar event from the cache. */
export const CalendarEvent = z
  .object({
    id: z.string(),
    calendar_id: z.string(),
    title: z.string(),
    all_day: z.boolean(),
    /** From a calendar shared as free/busy only: `title` is "Busy" and there are no details. */
    busy_only: z.boolean(),
    /** On a calendar for work, which Hide work hides. */
    work: z.boolean(),
    /** For an all-day event, the first day (`YYYY-MM-DD`); otherwise an instant. */
    start: z.string(),
    /** For an all-day event, the day after the last one; otherwise an instant. */
    end: z.string(),
    /** The event in Google Calendar (Open in Google Calendar); null where Google gave none. */
    html_link: z.string().nullable(),
    /**
     * Cairn may change or delete it (SPEC 4.3): on a calendar you can write to, organized by you,
     * with no other guests. Others are view only, with Open in Google Calendar.
     */
    editable: z.boolean(),
    /** One occurrence of a repeating event: changes apply to this occurrence only. */
    recurring: z.boolean(),
  })
  .meta({ id: "CalendarEvent" });
export type CalendarEvent = z.infer<typeof CalendarEvent>;

const CalendarId = z.string().min(1).max(256);
const EventTitle = z.string().trim().min(1).max(500);

/** Same shapes as CalendarEvent: an all-day event's `end` is the day after its last; else both are instants. */
const eventTime = {
  all_day: z.boolean(),
  start: z.string().min(1).max(40),
  end: z.string().min(1).max(40),
};
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isValidTime = (t: { all_day: boolean; start: string; end: string }) =>
  t.all_day
    ? isDate(t.start) && isDate(t.end) && t.end > t.start
    : !Number.isNaN(Date.parse(t.start)) &&
      !Number.isNaN(Date.parse(t.end)) &&
      Date.parse(t.end) > Date.parse(t.start);
const TIME_RULE = {
  message: "start and end must be dates (all day) or instants, end after start",
};

/** When an event is. */
export const EventTime = z
  .object(eventTime)
  .refine(isValidTime, TIME_RULE)
  .meta({ id: "EventTime" });
export type EventTime = z.infer<typeof EventTime>;

/** An event as the editor fills it in (SPEC 4.3). */
export const EventInput = z
  .object({ calendar_id: CalendarId, title: EventTitle, ...eventTime })
  .refine(isValidTime, TIME_RULE)
  .meta({ id: "EventInput" });
export type EventInput = z.infer<typeof EventInput>;

/** A new event. */
export const NewEventInput = z
  .object({
    title: EventTitle,
    ...eventTime,
    /** Left out: the main calendar, or the first other one Cairn can add to. */
    calendar_id: CalendarId.optional(),
    /**
     * Made by the client, and the same over retries, so an event whose answer was lost isn't made
     * twice. The event's own id is this one's SHA-256 in hex, so a client knows it before the answer.
     */
    id: ClientId.optional(),
    /**
     * Sent again, the event is left as it is by now: the phone sends later changes on their own.
     * Without this it takes what's sent.
     */
    once: z.boolean().optional(),
  })
  .refine(isValidTime, TIME_RULE)
  .meta({ id: "NewEventInput" });
export type NewEventInput = z.infer<typeof NewEventInput>;

/**
 * Only what changes about an event, so an edit sent late (the phone was offline) can't undo one made
 * meanwhile elsewhere. The time goes whole: `all_day`, `start` and `end`.
 */
export const EventChanges = z
  .object({ calendar_id: CalendarId, title: EventTitle, ...eventTime })
  .partial()
  .extend({
    /**
     * The time this change was made from. If the event is at another one by now, nothing changes and
     * the answer is `time_changed`.
     */
    seen: EventTime.optional(),
  })
  .refine((e) => [e.calendar_id, e.title, e.all_day, e.start, e.end].some((v) => v !== undefined), {
    message: "Nothing to change",
  })
  .refine(
    ({ all_day, start, end }) =>
      all_day === undefined || start === undefined || end === undefined
        ? all_day === undefined && start === undefined && end === undefined
        : isValidTime({ all_day, start, end }),
    TIME_RULE,
  )
  .meta({ id: "EventChanges" });
export type EventChanges = z.infer<typeof EventChanges>;

/** An event Cairn changes or deletes: its calendar and Google's id. */
export const EventParams = z.object({
  calendar_id: z.string().min(1).max(256),
  event_id: z.string().min(1).max(1024),
});

/** What "What's next?" suggests (SPEC §4.2): an event soon, a pick, or a scheduled task. */
export const NextAction = z
  .discriminatedUnion("kind", [
    z.object({ kind: z.literal("event"), event: CalendarEvent }),
    z.object({
      kind: z.literal("task"),
      task: Task,
      /** Why this task: the first open pick, or the oldest task scheduled up to today. */
      reason: z.enum(["pick", "scheduled"]),
    }),
  ])
  .meta({ id: "NextAction" });
export type NextAction = z.infer<typeof NextAction>;

export const DayQuery = z.object({ date: LogicalDate.optional() });
/** Most days one request returns: a 6-week month grid. */
export const MAX_RANGE_DAYS = 42;

export const DaysQuery = z.object({
  /** Default: today. */
  start: LogicalDate.optional(),
  /** Default: 7. */
  count: z.coerce.number().int().min(1).max(MAX_RANGE_DAYS).optional(),
});

export const TodayResponse = z
  .object({
    logical_date: LogicalDate,
    /** True when `logical_date` is the current logical day. */
    is_today: z.boolean(),
    starts_at: Timestamp,
    ends_at: Timestamp,
    events: z.array(CalendarEvent),
    /** Including done ones, in drag order. */
    picks: z.array(Task),
    /** Open top-level tasks that aren't picked: starred, due, scheduled, oldest. */
    backlog: z.array(Task),
    /**
     * Open repeating tasks whose day is still to come and that aren't picked, by date. They aren't
     * in the backlog. Optional: copies saved before it existed don't have it.
     */
    repeating: z.array(Task).optional(),
    /** Goals (SPEC 4.2): long-term tasks moved there on purpose (`status = 'someday'`). */
    goals: z.array(Task),
    /** The phone's screen time for this day so far (4.6c), for Glance; null where none came. */
    phone_screen_time: PhoneScreenTimeDay.nullable(),
    /** Open subtasks of the picks and the backlog, in creation order. */
    subtasks: z.array(Task),
    basics: z.array(Basic),
    done_basic_ids: z.array(z.string()),
    /** Null when there's nothing to suggest, or the day isn't today. */
    next: NextAction.nullable(),
    /**
     * Today's latest check-in while nobody has answered it, expired or not, so Glance can still
     * offer it. Never the 2am one: it asks about that moment. Optional: copies saved before it
     * existed don't have it.
     */
    unanswered_checkin: ScheduleSlot.nullable().optional(),
  })
  .meta({ id: "TodayResponse" });
export type TodayResponse = z.infer<typeof TodayResponse>;

export const CalendarDay = z
  .object({
    logical_date: LogicalDate,
    events: z.array(CalendarEvent),
    /** Top-level tasks scheduled that day that aren't dropped or someday. */
    tasks: z.array(Task),
  })
  .meta({ id: "CalendarDay" });
export type CalendarDay = z.infer<typeof CalendarDay>;

export const DaysResponse = z
  .object({
    /** The current logical day, so clients can mark it without their own date math. */
    today: LogicalDate,
    days: z.array(CalendarDay),
  })
  .meta({ id: "DaysResponse" });
export type DaysResponse = z.infer<typeof DaysResponse>;
