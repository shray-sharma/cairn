// The Glance window (SPEC 4.9): a narrow window for the second
// monitor with what's waiting, today's picks, the backlog, goals, the basics left, the agenda,
// the scratch note and screen time.
import { TaskTools, type TaskToolActions } from "./TaskTools.tsx";
import { Collapse } from "./motion.tsx";
import {
  MAX_PICKS,
  NOTE_MAX,
  type CalendarDay,
  type PhoneScreenTimeDay,
  type Task,
  type TodayResponse,
} from "@cairn/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { keysFor, useShortcuts } from "./Shortcuts.tsx";
import { ActivityCard } from "./ActivityCards.tsx";
import { Alerts } from "./Alerts.tsx";
import {
  getGlancePrefs,
  hideGlance,
  onDataChanged,
  openJournal,
  pauseReminders,
  setGlancePrefs,
  trayAction,
  type GlancePrefs,
  type GlanceState,
} from "./desktop.ts";
import { getNote, putNote } from "./api.ts";
import { useGlanceFit, type Fit } from "./glance-fit.ts";
import { agenda, dayLabel, duration, moreEvents } from "./glance-text.ts";
import { useGlance } from "./glance-data.ts";
import { eventTime, placeAt } from "./tasks.ts";
import { startDrag, useDropZone, useFold, useHideWork, usePairing } from "./hooks.ts";
import { InlineCheckin } from "./InlineCheckin.tsx";
import { useBackground } from "./browser/background.ts";
import type { Pairing } from "./pairing.ts";
import { Panels } from "./Panels.tsx";
import { NotPaired } from "./SettingsLink.tsx";
import { useExtras } from "./server-info.ts";
import { inBrowser } from "./shell.ts";
import {
  AddIcon,
  Button,
  Chip,
  Chips,
  FoldTitle,
  IconButton,
  AppWindowIcon,
  MicIcon,
  PenIcon,
  PinIcon,
  SectionTitle,
  ScreenByDevice,
  screenTotal,
  TaskRow,
  TextArea,
  TextInput,
  AwayNotice,
  useToast,
  XIcon,
} from "./ui.tsx";
import { useUnsaved } from "./unsaved.ts";
import { UNSENT_NOTE } from "./unsent.ts";
import { clock } from "./time-text.ts";

const headerDate = (d: Date) =>
  `${d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} · ${clock(
    d.toISOString(),
  )}`;

/** A break that's due, answered right here (the popup stays closed while this window is up). */
export function BreakInline({ state }: { state: GlanceState | null }) {
  if (!state?.break) return null;
  return (
    <section className="inline-checkin glance-break" aria-label="Break">
      <ActivityCard popup={{ kind: "break", minutes: state.break.minutes }} />
    </section>
  );
}

/** "Reminders paused until 9:40 PM" with Resume. */
export function PausedLine({ state }: { state: GlanceState | null }) {
  if (!state?.paused_until) return null;
  return (
    <div className="glance-note">
      <span>Reminders paused until {clock(state.paused_until)}</span>
      <Button kind="quiet" size="sm" onClick={() => void pauseReminders(null)}>
        Resume
      </Button>
    </div>
  );
}

/** Today's picks, ticked off in place, each with its note. The next one (the first open pick, in
 * drag order) is outlined in the accent. Drag to reorder, or drop a backlog task here to pick it. */
export function PickList({
  today,
  onDone,
  onEdit,
  onPicks,
  tools,
}: {
  today: TodayResponse;
  onDone: (t: Task, done: boolean) => void;
  onEdit: (t: Task, title: string, description: string | null) => void;
  onPicks: (ids: string[]) => void;
  tools: TaskToolActions;
}) {
  const ids = today.picks.map((t) => t.id);
  const zone = useDropZone((id, e) => {
    // Dropped on a pick: take its place. Dropped elsewhere in the list: go last.
    const target = (e.target as HTMLElement).closest<HTMLElement>("[data-index]");
    const index = target ? Number(target.dataset.index) : ids.length;
    onPicks(placeAt(ids, id, index, MAX_PICKS));
  });
  const next = today.picks.find((t) => t.status === "open");
  return (
    <section
      className={zone.over ? "glance-section drop-over" : "glance-section"}
      aria-label="Today's picks"
      {...zone.props}
    >
      <SectionTitle>Today's picks</SectionTitle>
      {today.picks.length === 0 && <p className="hint">No picks</p>}
      <ul className="plain-list stack">
        {today.picks.map((t, i) => (
          <TaskRow
            key={t.id}
            task={t}
            variant="row"
            emphasis={t === next}
            onDone={onDone}
            onEdit={onEdit}
            dataIndex={i}
            draggable
            onDragStart={(e) => startDrag(e, t.id)}
            tools={<TaskTools task={t} place="pick" actions={tools} />}
          />
        ))}
      </ul>
    </section>
  );
}

/** Today's basics as chips; a done one stays, ticked, and a click undoes it. */
export function BasicChips({
  today,
  done,
  onToggle,
}: {
  today: TodayResponse;
  done: Set<string>;
  onToggle: (id: string, on: boolean) => void;
}) {
  return (
    <Chips>
      {today.basics.map((b) => (
        <Chip
          key={b.id}
          label={b.label}
          on={done.has(b.id)}
          onToggle={(on) => onToggle(b.id, on)}
        />
      ))}
    </Chips>
  );
}

const BACKLOG_KEY = "cairn.glance.backlog";
/** This many of the tasks last put in the backlog, checked off or unpinned here stay in view. */
const KEPT = 3;

/**
 * The backlog as a section that folds (open until folded; remembered), with how many tasks are
 * open. The + beside its title
 * opens a field to add a task. Drag a task up to pick it, or drop a pick here to unpick it.
 */
function Backlog({
  tasks,
  picks,
  onDone,
  onEdit,
  onAdd,
  onPicks,
  tools,
  fit,
  kept,
  expanded,
  onExpand,
}: {
  tasks: Task[];
  picks: string[];
  onDone: (t: Task, done: boolean) => void;
  onEdit: (t: Task, title: string, description: string | null) => void;
  onAdd: (title: string) => Promise<boolean>;
  onPicks: (ids: string[]) => void;
  tools: TaskToolActions;
  fit: Fit;
  /** Tasks that show wherever they are in the list. */
  kept: string[];
  /** All of it was asked for, also what doesn't fit. */
  expanded: boolean;
  onExpand: (all: boolean) => void;
}) {
  const [open, setOpen] = useFold(BACKLOG_KEY, true);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState("");
  useUnsaved(title.trim() !== "");
  // As in Plan: tasks done today can stay listed, but don't count.
  const left = tasks.filter((t) => t.status === "open").length;
  const zone = useDropZone((id) => {
    if (picks.includes(id)) onPicks(picks.filter((x) => x !== id));
  });
  const close = () => {
    setAdding(false);
    setTitle("");
  };
  return (
    <section
      className={`glance-section glance-backlog${zone.over ? " drop-over" : ""}`}
      aria-label="Backlog"
      {...zone.props}
    >
      <div className="glance-section-head">
        <FoldTitle open={open} onToggle={setOpen}>
          Backlog · {left}
        </FoldTitle>
        <IconButton
          label="Add a task"
          onClick={() => {
            setOpen(true);
            setAdding(true);
          }}
        >
          <AddIcon />
        </IconButton>
      </div>
      {adding && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            void onAdd(title.trim()).then((ok) => ok && setTitle(""));
          }}
        >
          <TextInput
            aria-label="New task"
            placeholder="Add a task"
            value={title}
            maxLength={200}
            // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the + button
            autoFocus
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation();
                close();
              }
            }}
            onBlur={() => {
              if (!title.trim()) close();
            }}
          />
        </form>
      )}
      <Collapse open={open}>
        <ul className="plain-list stack backlog-list">
          {tasks.map((t, i) => (
            <TaskRow
              key={t.id}
              task={t}
              className={
                kept.includes(t.id)
                  ? "is-kept"
                  : i >= fit.tasks && !expanded
                    ? "is-left-out"
                    : undefined
              }
              variant="row"
              onDone={onDone}
              onEdit={onEdit}
              pinned
              draggable
              onDragStart={(e) => startDrag(e, t.id)}
              tools={<TaskTools task={t} place="backlog" actions={tools} />}
            />
          ))}
        </ul>
        {fit.hidden > 0 && (
          <Button
            kind="quiet"
            size="sm"
            className="backlog-more"
            aria-expanded={expanded}
            onClick={() => onExpand(!expanded)}
          >
            {expanded ? "Show less" : `Show ${fit.hidden} more`}
          </Button>
        )}
      </Collapse>
    </section>
  );
}

const GOALS_KEY = "cairn.glance.goals";

/**
 * Goals under the backlog, in view but quieter than the day's tasks: smaller, muted rows. Folds
 * (open until folded; remembered). Shown only once there's a goal.
 */
function Goals({
  goals,
  onDone,
  onEdit,
  tools,
}: {
  goals: Task[];
  onDone: (t: Task, done: boolean) => void;
  onEdit: (t: Task, title: string, description: string | null) => void;
  tools: TaskToolActions;
}) {
  const [open, setOpen] = useFold(GOALS_KEY, true);
  if (goals.length === 0) return null;
  return (
    <section className="glance-section glance-goals" aria-label="Goals">
      <FoldTitle open={open} onToggle={setOpen}>
        Goals
      </FoldTitle>
      <Collapse open={open}>
        <ul className="plain-list">
          {goals.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              variant="row"
              onDone={onDone}
              onEdit={onEdit}
              pinned
              tools={<TaskTools task={t} place="goal" narrow actions={tools} />}
            />
          ))}
        </ul>
      </Collapse>
    </section>
  );
}

/**
 * The coming events by day, as on the phone's Agenda widget: the date on the left, events as pills.
 * It takes the room left over, and always has some: the next events show however long the backlog is
 * (glance-fit.ts).
 */
function Agenda({
  days,
  today,
  now,
  fit,
}: {
  days: CalendarDay[];
  today: string;
  now: Date;
  fit: Fit;
}) {
  const [hideWork, toggleWork] = useHideWork();
  const list = agenda(days, today, now, hideWork);
  const anyWork = days.some((d) => d.events.some((e) => e.work));
  const t = now.getTime();
  // The first day can be cut short, the others are shown whole.
  const more = (list[0]?.events.length ?? 0) - fit.events;
  return (
    <section className="glance-agenda" aria-label="Agenda">
      <div className="glance-section-head">
        <SectionTitle>Agenda</SectionTitle>
        {(anyWork || hideWork) && (
          <Button kind="quiet" size="sm" aria-pressed={hideWork} onClick={toggleWork}>
            {hideWork ? "Show work" : "Hide work"}
          </Button>
        )}
      </div>
      {list.length === 0 && <p className="hint">Nothing scheduled</p>}
      <ul className="plain-list agenda">
        {list.map((d, i) => {
          const { weekday, day } = dayLabel(d.date);
          const cls = [
            "agenda-day",
            d.date === today && "is-today",
            i >= fit.days && "is-left-out",
          ];
          return (
            <li key={d.date} className={cls.filter(Boolean).join(" ")}>
              <span className="agenda-date">
                <span className="agenda-weekday">{weekday}</span>
                <span className="agenda-num">{day}</span>
              </span>
              <ul className="plain-list agenda-events">
                {d.events.map((e, n) => {
                  const on = !e.all_day && Date.parse(e.start) <= t && Date.parse(e.end) > t;
                  const out = i === 0 && n >= fit.events;
                  return (
                    <li
                      key={e.id}
                      className={["agenda-event", on && "current", out && "is-left-out"]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <span className="agenda-title">{e.busy_only ? "Busy" : e.title}</span>
                      {!e.all_day && (
                        <span className="event-timing">{eventTime(e, d.date, true)}</span>
                      )}
                    </li>
                  );
                })}
                {i === 0 && more > 0 && (
                  <li>
                    <Button
                      kind="quiet"
                      size="sm"
                      className="agenda-more"
                      data-tip="Open Cairn"
                      onClick={() => void trayAction("open")}
                    >
                      {moreEvents(more, d.date, today)}
                    </Button>
                  </li>
                )}
              </ul>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const NOTE_SAVE_MS = 800;
const NOTE_POLL_MS = 30_000;

interface NoteEdit {
  text: string;
  /** The server's text this was typed over. */
  base?: string;
  /**
   * What was last sent, while it isn't known to have arrived. It's sent again as it was, before
   * anything typed since: otherwise a save whose answer got lost would look like another device's.
   */
  trying?: string;
}

function readNoteEdit(): NoteEdit | null {
  const stored = localStorage.getItem(UNSENT_NOTE);
  if (stored === null) return null;
  try {
    const edit = JSON.parse(stored) as NoteEdit | null;
    if (typeof edit?.text === "string") return edit;
  } catch {
    // Kept by an older version, as the text alone.
  }
  return { text: stored };
}

/**
 * The scratch note: free text, saved as you type and kept until cleared. Text that couldn't be
 * saved stays and is sent again every NOTE_POLL_MS. A change made on another device meanwhile is
 * kept too: the server puts both together.
 */
function ScratchNote({ pairing }: { pairing: Pairing }) {
  /** What isn't on the server yet; null once it's all saved. */
  const [kept] = useState(readNoteEdit);
  const unsaved = useRef(kept);
  const [text, setText] = useState<string | null>(kept?.text ?? null);
  const [error, setError] = useState<string | null>(null);
  /** The server's text that the shown one came from. */
  const base = useRef(kept?.base);
  const editing = useRef(false);
  const sending = useRef(false);
  /** Counts changes, so a load that started before one doesn't bring the old text back. */
  const changes = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const keep = useCallback((edit: NoteEdit | null) => {
    unsaved.current = edit;
    if (edit) localStorage.setItem(UNSENT_NOTE, JSON.stringify(edit));
    else localStorage.removeItem(UNSENT_NOTE);
  }, []);

  const change = (value: string) => {
    changes.current += 1;
    keep({ base: base.current, ...unsaved.current, text: value });
    setText(value);
  };

  /** Shows the server's text, unless something is being typed. */
  const show = useCallback((value: string, before: number) => {
    if (editing.current || changes.current !== before) return;
    base.current = value;
    setText(value);
  }, []);

  /** Sends the unsaved text, one request at a time, until the server has the latest. */
  const save = useCallback(async () => {
    clearTimeout(timer.current);
    if (sending.current) return;
    sending.current = true;
    try {
      while (unsaved.current !== null) {
        const { text: latest, base: from, trying = latest } = unsaved.current;
        keep({ ...unsaved.current, trying });
        const before = changes.current;
        // oxlint-disable-next-line no-await-in-loop -- in order: the last one sent must win
        const saved = await putNote(pairing, { text: trying, base: from });
        base.current = trying;
        const now = unsaved.current.text;
        if (now === trying) {
          keep(null);
          show(saved.text, before);
        } else {
          keep({ text: now, base: trying });
        }
      }
      setError(null);
    } catch {
      setError("Not saved yet. Trying again.");
    } finally {
      sending.current = false;
    }
  }, [pairing, keep, show]);

  /** Another device's change shows up, but never over what's being typed or isn't saved yet. */
  const load = useCallback(() => {
    if (unsaved.current !== null) {
      void save();
      return;
    }
    if (editing.current) return;
    const before = changes.current;
    getNote(pairing).then(
      (n) => show(n.text, before),
      () => undefined,
    );
  }, [pairing, save, show]);

  useEffect(() => {
    load();
    const poll = setInterval(load, NOTE_POLL_MS);
    const offData = onDataChanged(load);
    window.addEventListener("focus", load);
    return () => {
      clearInterval(poll);
      offData();
      window.removeEventListener("focus", load);
    };
  }, [load]);

  if (text === null) return null;

  return (
    <section className="glance-section" aria-label="Note">
      <div className="glance-section-head">
        <SectionTitle>Note</SectionTitle>
        {text && (
          <Button
            kind="quiet"
            size="sm"
            onClick={() => {
              change("");
              void save();
            }}
          >
            Clear
          </Button>
        )}
      </div>
      <TextArea
        className="glance-note-text"
        aria-label="Note"
        placeholder="Anything to keep in mind"
        value={text}
        maxLength={NOTE_MAX}
        onFocus={() => {
          editing.current = true;
        }}
        onBlur={() => {
          editing.current = false;
          load();
        }}
        onChange={(e) => {
          change(e.target.value);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => void save(), NOTE_SAVE_MS);
        }}
      />
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/**
 * Screen time today (SPEC 4.6b) and the current session toward the next break. Not there until
 * the first minute is counted.
 */
function ScreenTime({
  state,
  phone,
}: {
  state: GlanceState;
  /** From the server (the phone reports there); null until it has sent today. */
  phone: PhoneScreenTimeDay | null;
}) {
  // The shell sends whole minutes; the server (and ScreenByDevice) use seconds.
  const minutes = state.screen ?? { games: 0, youtube: 0, reddit: 0, other: 0 };
  // A browser can't tell.
  const pc = inBrowser
    ? null
    : {
        games: minutes.games * 60,
        youtube: minutes.youtube * 60,
        reddit: minutes.reddit * 60,
        other: minutes.other * 60,
      };
  if (screenTotal(pc, phone) < 1 && state.stretch_minutes < 1) return null;
  return (
    <section className="glance-screen" aria-label="Screen time">
      <div className="glance-screen-head">
        <SectionTitle>Screen time today</SectionTitle>
        <span className="glance-total">{duration(screenTotal(pc, phone))}</span>
      </div>
      <ScreenByDevice pc={pc} phone={phone} />
      {state.break_minutes !== null && (
        <div className="stretch">
          <div className="stretch-line">
            <span>Current session {duration(state.stretch_minutes)}</span>
            <span>break at {state.break_minutes}</span>
          </div>
          <div className="stretch-bar">
            <span
              style={{
                width: `${Math.min(100, (100 * state.stretch_minutes) / state.break_minutes)}%`,
              }}
            />
          </div>
        </div>
      )}
    </section>
  );
}

/** The window with these picks, for setup: only to look at. */
export function GlancePicture({ tasks }: { tasks: Task[] }) {
  const [now] = useState(() => new Date());
  return (
    <>
      <div className="glance-header">
        <span className="glance-date">{headerDate(now)}</span>
      </div>
      <div className="glance-body">
        <section className="glance-section">
          <SectionTitle>Today's picks</SectionTitle>
          <ul className="plain-list stack">
            {tasks.map((t, i) => (
              <TaskRow key={t.id} task={t} emphasis={i === 0} onDone={() => undefined} />
            ))}
          </ul>
        </section>
      </div>
    </>
  );
}

export function Glance() {
  const { pairing } = usePairing();
  useBackground(pairing ?? null);
  if (pairing === undefined) return null;
  // Anew for each pairing, so nothing stays from the last one.
  return <GlanceWindow key={pairing?.device_id} pairing={pairing} />;
}

function GlanceWindow({ pairing }: { pairing: Pairing | null }) {
  const toasts = useToast();
  const glance = useGlance(pairing, toasts);
  const { today, days, state, doneBasics, error, away } = glance;
  const { done, edit, toggleBasic } = glance;
  const extras = useExtras();
  // New and finished tasks come last in the backlog, so in a long one they'd be out of sight at once.
  const [kept, setKept] = useState<string[]>([]);
  const keep = (id: string) => setKept((ids) => [...ids.filter((x) => x !== id), id].slice(-KEPT));
  const setPicks = (ids: string[]) => {
    for (const pick of today?.picks ?? []) if (!ids.includes(pick.id)) keep(pick.id);
    glance.setPicks(ids);
  };
  const hideKeys = keysFor(useShortcuts(), "glance");
  const tools: TaskToolActions = {
    star: glance.star,
    pick: glance.pick,
    toBacklog: (t) => {
      keep(t.id);
      glance.unpick(t);
    },
    toGoals: glance.toGoals,
    today: today?.logical_date ?? "",
    repeat: glance.repeat,
    skip: (t) => glance.skip(t, (undo) => toasts.show("Skipped", "Undo", undo)),
    remove: (t) => {
      const undo = glance.remove(t);
      toasts.show("Deleted", "Undo", undo);
    },
  };
  const [prefs, setPrefs] = useState<GlancePrefs | null>(null);
  const [clockNow, setClockNow] = useState(() => new Date());
  const body = useRef<HTMLDivElement>(null);
  const [wholeBacklog, setWholeBacklog] = useState(false);
  const fit = useGlanceFit(body, wholeBacklog);

  useEffect(() => {
    void getGlancePrefs().then(setPrefs);
    const timer = setInterval(() => setClockNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const pin = () => {
    if (!prefs) return;
    const next = { ...prefs, on_top: !prefs.on_top };
    setPrefs(next);
    void setGlancePrefs(next);
  };

  return (
    <div className="glance">
      <header className="glance-header" data-tauri-drag-region>
        <span className="glance-date" data-tauri-drag-region>
          {headerDate(clockNow)}
        </span>
        <span className="glance-tools">
          <IconButton label="Journal" onClick={() => void openJournal()}>
            {extras.voice ? <MicIcon /> : <PenIcon />}
          </IconButton>
          <IconButton label="Open Cairn" onClick={() => void trayAction("open")}>
            <AppWindowIcon />
          </IconButton>
          {/* A browser's window has its own ×, and can't stay on top. */}
          {!inBrowser && (
            <>
              <IconButton
                label={prefs?.on_top ? "Don't keep on top" : "Keep on top"}
                pressed={prefs?.on_top ?? false}
                onClick={pin}
              >
                <PinIcon />
              </IconButton>
              <IconButton
                label={hideKeys ? `Hide (${hideKeys})` : "Hide"}
                onClick={() => void hideGlance()}
              >
                <XIcon />
              </IconButton>
            </>
          )}
        </span>
      </header>

      {away && <AwayNotice tasks={today !== null} />}
      <div className="glance-body" ref={body}>
        {pairing === null && <NotPaired />}
        {error && <p className="error">{error}</p>}
        {pairing && <Alerts pairing={pairing} />}
        <PausedLine state={state} />
        <InlineCheckin unanswered={today?.unanswered_checkin ?? null} />
        <BreakInline state={state} />

        {today && (
          <PickList today={today} onDone={done} onEdit={edit} onPicks={setPicks} tools={tools} />
        )}

        {today && (
          <Backlog
            tasks={today.backlog}
            picks={today.picks.map((t) => t.id)}
            onDone={(t, isDone) => {
              keep(t.id);
              done(t, isDone);
            }}
            onEdit={edit}
            onAdd={(title) => {
              const id = crypto.randomUUID();
              keep(id);
              return glance.add(title, id);
            }}
            onPicks={setPicks}
            tools={{
              ...tools,
              star: (t, starred) => {
                keep(t.id);
                glance.star(t, starred);
              },
            }}
            fit={fit}
            kept={kept}
            expanded={wholeBacklog}
            onExpand={setWholeBacklog}
          />
        )}

        {today && (
          <Goals
            goals={today.goals}
            onDone={done}
            onEdit={edit}
            tools={{
              ...tools,
              toBacklog: (t) => {
                keep(t.id);
                glance.fromGoals(t);
              },
            }}
          />
        )}

        {today && today.basics.length > 0 && (
          <section className="glance-section" aria-label="Basics">
            <SectionTitle>Basics</SectionTitle>
            <BasicChips today={today} done={doneBasics} onToggle={toggleBasic} />
          </section>
        )}

        {extras.calendar && today && days && (
          <Agenda days={days} today={today.logical_date} now={clockNow} fit={fit} />
        )}

        {pairing && <ScratchNote pairing={pairing} />}

        {state && <ScreenTime state={state} phone={today?.phone_screen_time ?? null} />}
      </div>
      {toasts.toast}
      {inBrowser && <Panels />}
    </div>
  );
}
