// The main window (SPEC 4.2, 4.3): the selected day across the top, Week or Month under it.
import {
  MAX_PICKS,
  type CalendarEvent,
  type CalendarStatus,
  type DaysResponse,
  type HistoryDay,
  type HistoryResponse,
  type Task,
  type TaskInput,
  type TodayResponse,
} from "@cairn/shared";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  createEvent,
  deleteEvent,
  getCalendar,
  getDays,
  getHistory,
  getToday,
  keepTask,
  putPicks,
  putTask,
  updateEvent,
} from "./api.ts";
import { MonthGrid, monthGridStart, WeekGrid } from "./Calendar.tsx";
import { Backlog, Basics, Picks, Schedule, type Actions } from "./DayPanel.tsx";
import { announceDataChanged, logBasic } from "./desktop.ts";
import { EventEditingContext, type EventEditing } from "./Events.tsx";
import { chartPoints, dayMoods, HistoryChart } from "./HistoryChart.tsx";
import { isAway, useHideWork, useRefresh, useRetry } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { useExtras } from "./server-info.ts";
import {
  addDays,
  dateOf,
  longDate,
  newTask,
  picksChange,
  ROLLED_ASK_AT,
  shortDate,
  toInput,
} from "./tasks.ts";
import { useLeaving } from "./motion.tsx";
import { saveRepeat, skipOnce } from "./repeat-save.ts";
import { AwayNotice, Button, IconButton, SectionTitle, useToast } from "./ui.tsx";

type Mode = "week" | "month";

/** Something for the last 7 days' chart. */
const hasRecord = (d: HistoryDay) =>
  dayMoods(d).length > 0 || d.basics_done.length > 0 || d.imported_done.length > 0;

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const monthName = (month: string) =>
  dateOf(`${month}-01`).toLocaleDateString("en-US", { month: "long", year: "numeric" });

function shiftMonth(month: string, by: number): string {
  const d = dateOf(`${month}-01`);
  d.setMonth(d.getMonth() + by);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

export function Plan({
  pairing,
  nav,
  onHistory,
}: {
  pairing: Pairing;
  /** The page icons at the right of the header (PageNav). */
  nav: ReactNode;
  /** Opens History on a day clicked in the last 7 days. */
  onHistory: (date: string) => void;
}) {
  /** The day in the left column; undefined means today. */
  const [selected, setSelected] = useState<string | undefined>(undefined);
  const [mode, setMode] = useState<Mode>("week");
  /** Week: the first day shown (undefined: today). Month: `YYYY-MM`. */
  const [weekStart, setWeekStart] = useState<string | undefined>(undefined);
  const [month, setMonth] = useState<string | undefined>(undefined);

  const [day, setDay] = useState<TodayResponse | null>(null);
  /** Which calendars events can be made on; null until read (or if Calendar can't be reached). */
  const [calendar, setCalendar] = useState<CalendarStatus | null>(null);
  const [range, setRange] = useState<DaysResponse | null>(null);
  /** The last 7 days for the mood chart; null until read (the Plan view works without it). */
  const [week, setWeek] = useState<HistoryResponse | null>(null);
  const { calendar: hasEvents } = useExtras();
  const [workHidden, toggleWork] = useHideWork();
  const hideWork = hasEvents && workHidden;
  /** When the data was loaded: the "now" line and past events follow it (every minute). */
  const [now, setNow] = useState(() => new Date());
  const [error, setError] = useState<string | null>(null);
  /** The server can't be reached. */
  const [away, setAway] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [doneBasics, setDoneBasics] = useState<Set<string>>(new Set());
  const leaving = useLeaving();
  const toasts = useToast();

  const load = useCallback(() => {
    const rangeRequest =
      mode === "month" && month
        ? getDays(pairing, monthGridStart(month), 42)
        : getDays(pairing, weekStart, 7);
    if (hasEvents) getCalendar(pairing).then(setCalendar, () => {});
    getHistory(pairing, 7).then(setWeek, () => {});
    return Promise.all([getToday(pairing, selected), rangeRequest]).then(
      ([d, r]) => {
        setDay(d);
        setRange(r);
        setNow(new Date());
        setDoneBasics(new Set(d.done_basic_ids));
        setError(null);
        setAway(false);
      },
      (err: unknown) => {
        setAway(isAway(err));
        setError(isAway(err) ? null : `Couldn't load: ${describe(err)}`);
      },
    );
  }, [pairing, selected, mode, weekStart, month, hasEvents]);
  const refresh = useCallback(() => void load(), [load]);
  useRefresh(refresh);
  useRetry(away, refresh);

  /**
   * Saves a change, reloads, and tells the other windows (Glance shows the same tasks). Whether it
   * was saved. If it wasn't, `what` was changed is named.
   */
  const act = async (what: string, work: () => Promise<unknown>): Promise<boolean> => {
    let ok = true;
    try {
      await work();
      toasts.saved(what);
    } catch {
      ok = false;
      toasts.notSaved(what);
    }
    await load();
    if (ok) void announceDataChanged();
    return ok;
  };

  // Events are written to Google first; the editor closes once the new state has loaded, so the
  // event appears in place.
  const editing = useMemo<EventEditing | null>(() => {
    if (!hasEvents || !calendar?.connected || !range) return null;
    return {
      today: range.today,
      writable: calendar.calendars.filter((c) => c.selected && c.writable),
      names: new Map(calendar.calendars.map((c) => [c.id, c.name])),
      save: async (existing, input, newId) => {
        if (existing) await updateEvent(pairing, existing, input);
        else await createEvent(pairing, { ...input, id: newId });
        await load();
        void announceDataChanged();
      },
      remove: async (event) => {
        await deleteEvent(pairing, event);
        await load();
        void announceDataChanged();
      },
    };
  }, [hasEvents, calendar, range, pairing, load]);

  if (!day || !range) {
    if (away) return <AwayNotice tasks={false} />;
    return error ? <p className="error">{error}</p> : null;
  }

  const today = range.today;
  const tasks = new Map<string, Task>(
    [
      ...day.picks,
      ...day.backlog,
      ...(day.repeating ?? []),
      ...day.subtasks,
      ...range.days.flatMap((d) => d.tasks),
    ].map((t) => [t.id, t]),
  );
  const ids = day.picks.map((t) => t.id);
  const setPicks = (next: string[]) =>
    void act(picksChange([...tasks.values()], ids, next), () =>
      putPicks(pairing, day.logical_date, next),
    );
  // A past day's picks are history: they can be ticked but not changed.
  const past = Date.parse(day.ends_at) <= now.getTime();

  const change = (t: Task, changes: Partial<TaskInput>) =>
    act(t.title, () => putTask(pairing, t.id, toInput(t, changes)));

  const schedule = (id: string, date: string | null) => {
    const task = tasks.get(id);
    if (task && task.scheduled_date !== date) {
      void change(task, { scheduled_date: date });
    }
  };

  const actions: Actions = {
    done: (t, done) => void change(t, { status: done ? "done" : "open" }),
    star: (t, starred) => void change(t, { starred }),
    edit: (t, title, description) => void change(t, { title, description }),
    setPicks,
    today,
    repeat: (t, rule, date) => void act(t.title, () => saveRepeat(pairing, t, rule, date)),
    skip: (t) => {
      setAsking(null);
      void act(t.title, async () => {
        const undo = await skipOnce(pairing, t);
        toasts.show("Skipped", "Undo", () => void act(t.title, undo));
      });
    },
    pick: (t) => {
      if (t.rolled_count >= ROLLED_ASK_AT) setAsking(t.id);
      else setPicks([...ids, t.id]);
    },
    rolled: (t, choice) => {
      setAsking(null);
      void act(t.title, async () => {
        if (choice === "keep") {
          await keepTask(pairing, t.id);
          await putPicks(pairing, day.logical_date, [...ids, t.id].slice(0, MAX_PICKS));
        } else {
          const status = choice === "drop" ? "dropped" : "someday";
          // "goals" is status someday: Goals is its name in the UI.
          await putTask(pairing, t.id, toInput(t, { status }));
        }
      });
    },
    remove: (t) => {
      const wasPick = ids.includes(t.id) && !past;
      leaving.leave(t.id, () => {
        void change(t, { status: "dropped" }).then((ok) => {
          // Still there, so its row comes back.
          if (!ok) leaving.restore(t.id);
        });
        toasts.show("Deleted", "Undo", () => {
          leaving.restore(t.id);
          void act(t.title, async () => {
            await putTask(pairing, t.id, toInput(t, { status: t.status }));
            if (wasPick) await putPicks(pairing, day.logical_date, ids.slice(0, MAX_PICKS));
          });
        });
      });
    },
    toGoals: (t) => void change(t, { status: "someday" }),
    fromGoals: (t) => void change(t, { status: "open" }),
    rowClass: leaving.leavingClass,
    toBacklog: (id) => {
      const task = tasks.get(id);
      void act(task?.title ?? "Order of picks", async () => {
        if (ids.includes(id) && !past) {
          await putPicks(
            pairing,
            day.logical_date,
            ids.filter((x) => x !== id),
          );
        }
        // A repeating task keeps its day, or it would never be due again.
        if (task?.scheduled_date && !task.repeat) {
          await putTask(pairing, id, toInput(task, { scheduled_date: null }));
        }
      });
    },
  };

  const toggleBasic = (basicId: string, on: boolean) => {
    const show = (isDone: boolean) =>
      setDoneBasics((prev) => {
        const next = new Set(prev);
        if (isDone) next.add(basicId);
        else next.delete(basicId);
        return next;
      });
    show(on);
    logBasic(basicId, {
      logical_date: day.logical_date,
      done: on,
      at: new Date().toISOString(),
    }).catch(() => {
      show(!on);
      toasts.notSaved(day.basics.find((b) => b.id === basicId)?.label ?? "Basics");
    });
  };

  const select = (date: string) => setSelected(date === today ? undefined : date);
  // Hide work leaves out work calendars' events everywhere here, as in Glance.
  // Without a calendar set up there are none to show, whatever an old one left on the server.
  const shown = (events: CalendarEvent[]) =>
    events.filter((e) => hasEvents && !(hideWork && e.work));
  const anyWork =
    hasEvents &&
    [day.events, ...range.days.map((d) => d.events)].some((list) => list.some((e) => e.work));
  const events = shown(day.events);
  const days = range.days.map((d) => ({ ...d, events: shown(d.events) }));
  // The Schedule repeats the day's column in Week, so it's only listed when that column isn't
  // there to read: in Month (its cells cut off) or with the day outside the week shown.
  const showSchedule =
    hasEvents && (mode === "month" || !range.days.some((d) => d.logical_date === day.logical_date));
  const picksDone = day.picks.filter((t) => t.status === "done").length;

  const first = range.days[0]?.logical_date ?? today;
  const last = range.days.at(-1)?.logical_date ?? today;
  const shownMonth = month ?? today.slice(0, 7);
  const rangeLabel =
    mode === "week" ? `${shortDate(first)} – ${shortDate(last)}` : monthName(shownMonth);
  const atCurrent = mode === "week" ? weekStart === undefined : shownMonth === today.slice(0, 7);
  const step = (by: number) => {
    if (mode === "week") setWeekStart(addDays(first, 7 * by));
    else setMonth(shiftMonth(shownMonth, by));
  };

  const calendarProps = {
    days,
    today,
    selected: day.logical_date,
    now,
    onSelect: select,
    onMove: schedule,
    onDone: actions.done,
  };

  return (
    <EventEditingContext value={editing}>
      <div className="plan">
        <header className="page-header">
          <div className="plan-heading">
            <h1 className="page-title">{longDate(day.logical_date)}</h1>
            {(hasEvents || day.picks.length > 0) && (
              <span className="hint">
                {hasEvents && plural(events.length, "event")}
                {day.picks.length > 0 &&
                  `${hasEvents ? " · " : ""}${picksDone} of ${day.picks.length} picks done`}
              </span>
            )}
          </div>
          <span className="row">
            {!day.is_today && (
              <Button kind="secondary" onClick={() => setSelected(undefined)}>
                Today
              </Button>
            )}
            {nav}
          </span>
        </header>

        {away && <AwayNotice tasks />}
        {error && <p className="error">{error}</p>}

        <div className="plan-body">
          <aside className="day-band" aria-label={longDate(day.logical_date)}>
            <Picks day={day} actions={actions} editable={!past} />
            <div className="day-middle">
              <Basics day={day} done={doneBasics} onToggle={toggleBasic} />
              {showSchedule && (
                <Schedule
                  date={day.logical_date}
                  events={events}
                  isToday={day.is_today}
                  now={now}
                />
              )}
              {week && week.days.some(hasRecord) && <LastWeek history={week} onPick={onHistory} />}
            </div>
            <Backlog
              day={day}
              actions={actions}
              asking={asking}
              editable={!past}
              onAdd={(title) =>
                act(title.trim(), () => putTask(pairing, crypto.randomUUID(), newTask(title)))
              }
            />
          </aside>

          <section className="calendar" aria-label="Calendar">
            <div className="calendar-bar">
              <span className="segmented" role="group" aria-label="Calendar view">
                <Button
                  kind="secondary"
                  size="sm"
                  aria-pressed={mode === "week"}
                  onClick={() => setMode("week")}
                >
                  Week
                </Button>
                <Button
                  kind="secondary"
                  size="sm"
                  aria-pressed={mode === "month"}
                  onClick={() => {
                    setMonth((m) => m ?? day.logical_date.slice(0, 7));
                    setMode("month");
                  }}
                >
                  Month
                </Button>
              </span>
              <span className="calendar-range">{rangeLabel}</span>
              <span className="row">
                {(anyWork || hideWork) && (
                  <Button kind="quiet" size="sm" aria-pressed={hideWork} onClick={toggleWork}>
                    {hideWork ? "Show work" : "Hide work"}
                  </Button>
                )}
                <IconButton
                  label={mode === "week" ? "Previous week" : "Previous month"}
                  onClick={() => step(-1)}
                >
                  ‹
                </IconButton>
                <Button
                  kind="secondary"
                  size="sm"
                  disabled={atCurrent}
                  onClick={() =>
                    mode === "week" ? setWeekStart(undefined) : setMonth(today.slice(0, 7))
                  }
                >
                  {mode === "week" ? "This week" : "This month"}
                </Button>
                <IconButton
                  label={mode === "week" ? "Next week" : "Next month"}
                  onClick={() => step(1)}
                >
                  ›
                </IconButton>
              </span>
            </div>
            {mode === "week" ? (
              <WeekGrid {...calendarProps} />
            ) : (
              <MonthGrid {...calendarProps} month={shownMonth} />
            )}
          </section>
        </div>
        {toasts.toast}
      </div>
    </EventEditingContext>
  );
}

/**
 * The last 7 days' mood (the line, its daily range behind it) with basics as bars, History's chart
 * made small (SPEC 4.2). Clicking a day opens it in History.
 */
function LastWeek({
  history,
  onPick,
}: {
  history: HistoryResponse;
  onPick: (date: string) => void;
}) {
  return (
    <section className="day-section day-week" aria-label="Last 7 days">
      <SectionTitle>Last 7 days</SectionTitle>
      <HistoryChart compact points={chartPoints(history.days)} measure="basics" onPick={onPick} />
    </section>
  );
}
