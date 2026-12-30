// History (SPEC 4.12): mood against the rest of the day, each day as it was recorded, the
// journal. Only what happened is shown; nothing counts what didn't.
import type {
  AudioClip,
  Basic,
  CheckinNote,
  HistoryCheckin,
  HistoryDay,
  HistoryGame,
  HistoryResponse,
  ImportedEntry,
  ImportSource,
  JournalEntry,
} from "@cairn/shared";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { getHistory, listBasics, listCheckinNotes, listJournal, putCheckinMood } from "./api.ts";
import { ClipItem } from "./ClipItem.tsx";
import { dayList } from "./day-list.ts";
import { logBasic, onDataChanged, openJournal } from "./desktop.ts";
import { JournalItem } from "./JournalItem.tsx";
import {
  basicsText,
  basicsTotal,
  chartPoints,
  dayMoods,
  HistoryChart,
  MAX_DAILY,
  MEASURES,
  SOURCE_NAMES,
  weekPoints,
  type Measure,
} from "./HistoryChart.tsx";
import { Collapse, useLeaving } from "./motion.tsx";
import { NoteItem } from "./NoteItem.tsx";
import type { Pairing } from "./pairing.ts";
import { useCanDownload, useExtras } from "./server-info.ts";
import { SettingsButton } from "./SettingsLink.tsx";
import { SLOT_LABELS } from "./slots.ts";
import { GameTotals } from "./GameTotals.tsx";
import { MoodFactors } from "./MoodFactors.tsx";
import { lastWeekOf } from "./week-review.ts";
import { addDays, dayName, eventTime, shortDate, weekOf, weekRange } from "./tasks.ts";
import {
  BackButton,
  Button,
  Chip,
  ChevronIcon,
  ENERGY_WORDS,
  levelWord,
  IconMenu,
  minutesText,
  MOOD_WORDS,
  MoodFace,
  ScreenByDevice,
  screenTotal,
  SectionTitle,
  TextInput,
} from "./ui.tsx";
import { clock } from "./time-text.ts";

const TABS = [
  ["days", "Days"],
  ["journal", "Journal"],
] as const;
type Tab = (typeof TABS)[number][0];

/** The basics with these ids, in their set order. */
const inOrder = (all: Basic[], ids: string[]) =>
  all.filter((b) => ids.includes(b.id)).toSorted((a, b) => a.sort - b.sort);

/** Days whose basics can still be ticked here: today and the 6 before (a day can end unticked). */
const BASICS_EDITABLE_DAYS = 7;

const RANGES = [30, 90, "all"] as const;
type Range = (typeof RANGES)[number];
const rangeLabel = (r: Range) => (r === "all" ? "All" : `${r} days`);

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "This week", "Last week", or the week's days: "Dec 7 – 13", "Nov 30 – Dec 6". */
function weekTitle(monday: string, today: string): string {
  if (monday === weekOf(today)) return "This week";
  if (monday === lastWeekOf(today)) return "Last week";
  return weekRange(monday);
}

/**
 * A day as History shows it while work is hidden: work calendars' events left out of its list and
 * its counts. Days from before events were kept have no split, so they keep their total.
 */
export function withoutWork(d: HistoryDay): HistoryDay {
  return {
    ...d,
    events: d.events?.without_busy ? { ...d.events, ...d.events.without_busy } : d.events,
    event_list: d.event_list?.filter((e) => !e.work) ?? null,
  };
}

/** A day without a calendar set up: no events, whatever was recorded while it was. */
const withoutEvents = (d: HistoryDay): HistoryDay => ({ ...d, events: null, event_list: null });

const SHOW_WORK_KEY = "cairn.history.work";

/** The muted line under a day's date: what it held, in a few words. */
function summary(d: HistoryDay): string[] {
  const parts: string[] = [];
  // Imported goals (Finch) count as basics.
  const basics = d.basics_done.length + d.imported_done.length;
  if (basics) parts.push(basicsText(basics, basicsTotal(d)));
  if (d.tasks_done.length) parts.push(plural(d.tasks_done.length, "task") + " done");
  if (d.events?.count) parts.push(plural(d.events.count, "event"));
  // PC and phone together.
  if (d.screen_time || d.phone_screen_time) {
    parts.push(minutesText(screenTotal(d.screen_time, d.phone_screen_time)));
  }
  return parts;
}

const worthText = { yes: "Yes", meh: "Meh", no: "No" } as const;

type GameDay = { name: string; minutes: number; sessions: HistoryGame[] };

/** A day's sessions grouped by game, in the order first played. */
function gamesByName(sessions: HistoryGame[]): GameDay[] {
  const byName = new Map<string, GameDay>();
  for (const s of sessions) {
    const g = byName.get(s.name) ?? { name: s.name, minutes: 0, sessions: [] };
    g.minutes += s.minutes;
    g.sessions.push(s);
    byName.set(s.name, g);
  }
  return [...byName.values()];
}

/** One game's total for the day. More than one session folds open to list them. */
function GameRow({ game }: { game: GameDay }) {
  const [open, setOpen] = useState(false);
  const only = game.sessions.length === 1 ? game.sessions[0] : undefined;
  if (only) {
    return (
      <li>
        {game.name} {minutesText(game.minutes)}
        {only.worth_it && <span className="hint"> · Worth it: {worthText[only.worth_it]}</span>}
      </li>
    );
  }
  return (
    <li className="game-day">
      <button
        type="button"
        className="game-day-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span>
          {game.name} {minutesText(game.minutes)}
          <span className="hint"> · {game.sessions.length} sessions</span>
        </span>
        <ChevronIcon />
      </button>
      <Collapse open={open}>
        <ul className="plain-list game-sessions">
          {game.sessions.map((s) => (
            <li key={s.started_at}>
              <span className="hint">{clock(s.started_at)}</span> {minutesText(s.minutes)}
              {s.worth_it && <span className="hint"> · Worth it: {worthText[s.worth_it]}</span>}
            </li>
          ))}
        </ul>
      </Collapse>
    </li>
  );
}

const lateNightText = { intentional: "Up on purpose", autopilot: "On autopilot" } as const;

/** The moods as a menu, for correcting a wrong tap. Only the one it is now has its color. */
const moodOptions = (now: number) =>
  MOOD_WORDS.map((label, i) => ({
    value: String(i + 1),
    label,
    icon: <MoodFace mood={i + 1} gray={i + 1 !== now} />,
  }));

function CheckinEntry({
  pairing,
  checkin,
  now,
  onClip,
  onMood,
}: {
  pairing: Pairing;
  checkin: HistoryCheckin;
  now: Date;
  onClip: (id: string, clip: AudioClip | null) => void;
  onMood: (id: string, mood: number) => void;
}) {
  const details = [
    checkin.energy !== null && `Energy: ${levelWord(ENERGY_WORDS, checkin.energy)}`,
    checkin.late_night && lateNightText[checkin.late_night],
    checkin.tags.length > 0 && checkin.tags.join(", "),
  ].filter(Boolean);
  return (
    <li className="history-checkin">
      <div className="history-checkin-head">
        {checkin.mood !== null && (
          <IconMenu
            className="history-mood"
            label="Change mood"
            value={String(checkin.mood)}
            options={moodOptions(checkin.mood)}
            onChange={(mood) => onMood(checkin.id, Number(mood))}
          />
        )}
        <span className="history-checkin-slot">{SLOT_LABELS[checkin.slot]}</span>
        {checkin.responded_at && <span className="hint">{clock(checkin.responded_at)}</span>}
      </div>
      {details.length > 0 && <p className="hint">{details.join(" · ")}</p>}
      {checkin.note && <p className="history-note">{checkin.note}</p>}
      {checkin.clips.map((clip) => (
        <ClipItem
          key={clip.id}
          pairing={pairing}
          clip={clip}
          now={now}
          onChange={(next) => onClip(clip.id, next)}
        />
      ))}
    </li>
  );
}

/** An entry from another app, shown like a check-in and labeled with the app. */
function ImportedItem({ entry }: { entry: ImportedEntry }) {
  return (
    <li className="history-checkin">
      <div className="history-checkin-head">
        {entry.mood !== null && <MoodFace mood={entry.mood} />}
        <span className="history-checkin-slot">{SOURCE_NAMES[entry.source]}</span>
        <span className="hint">{clock(entry.at)}</span>
      </div>
      {entry.tags.length > 0 && <p className="hint">{entry.tags.join(", ")}</p>}
      {entry.note && <p className="history-note">{entry.note}</p>}
    </li>
  );
}

/** Imports grouped by the app they came from, in a fixed order. */
function bySource<T extends { source: ImportSource }>(items: T[]): [ImportSource, T[]][] {
  return (Object.keys(SOURCE_NAMES) as ImportSource[]).flatMap((source) => {
    const list = items.filter((i) => i.source === source);
    return list.length ? [[source, list] as [ImportSource, T[]]] : [];
  });
}

function DayDetails({
  pairing,
  day,
  now,
  onClip,
  onMood,
  onEntry,
  basics,
  onBasic,
}: {
  pairing: Pairing;
  day: HistoryDay;
  now: Date;
  onClip: (id: string, clip: AudioClip | null) => void;
  onMood: (id: string, mood: number) => void;
  onEntry: (id: string, entry: JournalEntry | null) => void;
  /** Every basic, to tick on a recent day; null for a day that's read-only. */
  basics: Basic[] | null;
  onBasic: (basic: Basic, done: boolean) => void;
}) {
  const screen = day.screen_time;
  const phone = day.phone_screen_time;
  // Active ones, and any since retired that were ticked that day.
  const tickable = basics?.filter((b) => b.active || day.basic_ids_done.includes(b.id));
  return (
    <div className="history-day-body">
      {/* The journal first: your own words lead the day (SPEC 4.12). */}
      {day.journal.length > 0 && (
        <section className="history-journal" aria-label="Journal">
          <SectionTitle>Journal</SectionTitle>
          <ul className="plain-list history-journal-list">
            {day.journal.map((e) => (
              <li key={e.id}>
                <JournalItem
                  pairing={pairing}
                  entry={e}
                  context={clock(e.recorded_at)}
                  onChange={(next) => onEntry(e.id, next)}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="history-day-grid">
        <section className="history-col history-col-checkins" aria-label="Check-ins">
          {/* A day only imports cover doesn't list "None answered" above them. */}
          {(day.checkins.length > 0 || day.imported.length === 0) && (
            <SectionTitle>Check-ins</SectionTitle>
          )}
          {day.checkins.length === 0 ? (
            day.imported.length === 0 && <p className="hint">None answered</p>
          ) : (
            <ul className="plain-list history-checkins">
              {day.checkins.map((c) => (
                <CheckinEntry
                  key={c.id}
                  pairing={pairing}
                  checkin={c}
                  now={now}
                  onClip={onClip}
                  onMood={onMood}
                />
              ))}
            </ul>
          )}
          {bySource(day.imported).map(([source, entries]) => (
            <div key={source} className="history-group">
              <SectionTitle>From {SOURCE_NAMES[source]}</SectionTitle>
              <ul className="plain-list history-checkins">
                {entries.map((e) => (
                  <ImportedItem key={e.at} entry={e} />
                ))}
              </ul>
            </div>
          ))}
          {day.notes.length > 0 && (
            <>
              <SectionTitle>Notes</SectionTitle>
              {day.notes.map((n, i) => (
                // oxlint-disable-next-line react/no-array-index-key -- notes have no id here
                <p key={i} className="history-note">
                  {n}
                </p>
              ))}
            </>
          )}
        </section>
        <section className="history-col history-col-basics" aria-label="Basics">
          {tickable
            ? tickable.length > 0 && (
                <div className="history-group">
                  <SectionTitle>Basics</SectionTitle>
                  <div className="chips">
                    {tickable.map((b) => (
                      <Chip
                        key={b.id}
                        label={b.label}
                        on={day.basic_ids_done.includes(b.id)}
                        onToggle={(on) => onBasic(b, on)}
                      />
                    ))}
                  </div>
                </div>
              )
            : day.basics_done.length > 0 && (
                <div className="history-group">
                  <SectionTitle>Basics</SectionTitle>
                  <p className="history-line">{day.basics_done.join(" · ")}</p>
                </div>
              )}
          {bySource(day.imported_done).map(([source, goals]) => (
            <div key={source} className="history-group">
              <SectionTitle>From {SOURCE_NAMES[source]}</SectionTitle>
              <p className="history-line">{goals.map((g) => g.label).join(" · ")}</p>
            </div>
          ))}
        </section>
        <section className="history-col history-col-done" aria-label="Done">
          {day.tasks_done.length > 0 && (
            <div className="history-group">
              <SectionTitle>Done</SectionTitle>
              <ul className="plain-list history-list">
                {day.tasks_done.map((t, i) => (
                  // oxlint-disable-next-line react/no-array-index-key -- titles can repeat
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </div>
          )}
        </section>
        {/* The calendar, and games under it: what the day held besides tasks. */}
        <div className="history-col-later">
          <section className="history-col" aria-label="Calendar">
            {day.events !== null && day.events.count > 0 && (
              <div className="history-group">
                <SectionTitle>
                  Calendar
                  {day.events.minutes > 0 && ` · ${minutesText(day.events.minutes)}`}
                </SectionTitle>
                {day.event_list && day.event_list.length > 0 ? (
                  <ul className="plain-list history-list">
                    {day.event_list.map((e) => (
                      <li key={`${e.calendar_id}/${e.id}`} className="history-event">
                        <span className="history-event-time">{eventTime(e, day.logical_date)}</span>
                        <span>{e.title}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  // Days from before events were kept: only the count is known.
                  <p className="history-line">{plural(day.events.count, "event")}</p>
                )}
              </div>
            )}
          </section>
          <section className="history-col" aria-label="Games">
            {day.games.length > 0 && (
              <div className="history-group">
                <SectionTitle>Games</SectionTitle>
                <ul className="plain-list history-list">
                  {gamesByName(day.games).map((g) => (
                    <GameRow key={g.name} game={g} />
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
        <section className="history-col history-col-screen" aria-label="Screen time">
          {(screen || phone) && (
            <div className="history-group">
              <SectionTitle>Screen time · {minutesText(screenTotal(screen, phone))}</SectionTitle>
              <ScreenByDevice pc={screen} phone={phone} />
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

const scrollTo = (id: string) =>
  requestAnimationFrame(() =>
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }),
  );

function Days({
  pairing,
  range,
  showWork,
  now,
  openDay,
}: {
  pairing: Pairing;
  range: Range;
  /** Work (free/busy-only) events count and show; off by default. */
  showWork: boolean;
  now: Date;
  openDay?: string;
}) {
  const [data, setData] = useState<HistoryResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Measure>("screen");
  const extras = useExtras();
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const [basics, setBasics] = useState<Basic[] | null>(null);

  useEffect(() => {
    listBasics(pairing).then(
      (res) => setBasics(res.basics),
      () => undefined,
    );
  }, [pairing]);

  useEffect(() => {
    let live = true;
    getHistory(pairing, range).then(
      (res) => {
        if (!live) return;
        setData(res);
        setError(null);
        // Today starts open, or the day asked for, scrolled to.
        setOpen((prev) => (prev.size ? prev : new Set([openDay ?? res.today])));
      },
      (err: unknown) => live && setError(`Couldn't load: ${describe(err)}`),
    );
    return () => {
      live = false;
    };
  }, [pairing, range, openDay]);

  // Once the asked-for day is on the page, bring it into view.
  const loaded = data !== null;
  useEffect(() => {
    if (loaded && openDay) {
      document.getElementById(`day-${openDay}`)?.scrollIntoView({ block: "start" });
    }
  }, [loaded, openDay]);

  if (!data) return error ? <p className="error">{error}</p> : null;

  const toggle = (date: string, on: boolean) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (on) next.add(date);
      else next.delete(date);
      return next;
    });

  /** Clicked in the chart: a day opens in the list, a week scrolls to its days. */
  const pick = (date: string) => {
    if (weekly) {
      // A week with nothing recorded can be part of a gap.
      const gap = list.some((b) => b.kind === "week" && b.monday === date)
        ? undefined
        : list.find((b) => b.kind === "gap" && b.first <= addDays(date, 6) && b.last >= date);
      return scrollTo(gap?.kind === "gap" ? `gap-${gap.last}` : `week-${date}`);
    }
    toggle(date, true);
    return scrollTo(`day-${date}`);
  };

  const onClip = (id: string, clip: AudioClip | null) =>
    setData(
      (d) =>
        d && {
          ...d,
          days: d.days.map((day) => ({
            ...day,
            checkins: day.checkins.map((c) => ({
              ...c,
              clips: c.clips.flatMap((x) => (x.id !== id ? [x] : clip ? [clip] : [])),
            })),
          })),
        },
    );

  /** Corrects a check-in's mood; the chart and the day's faces follow once it's saved. */
  const onMood = (id: string, mood: number) => {
    putCheckinMood(pairing, id, mood).then(
      () => {
        setError(null);
        setData(
          (d) =>
            d && {
              ...d,
              days: d.days.map((day) => ({
                ...day,
                checkins: day.checkins.map((c) => (c.id === id ? { ...c, mood } : c)),
              })),
            },
        );
      },
      (err: unknown) => setError(`Couldn't save: ${describe(err)}`),
    );
  };

  const onEntry = (id: string, entry: JournalEntry | null) =>
    setData(
      (d) =>
        d && {
          ...d,
          days: d.days.map((day) => ({
            ...day,
            journal: day.journal.flatMap((x) => (x.id !== id ? [x] : entry ? [entry] : [])),
          })),
        },
    );

  /** Ticks or unticks a basic on a past day; the shell sends it, queued like any tick. */
  const onBasic = (date: string, basic: Basic, done: boolean) => {
    void logBasic(basic.id, { logical_date: date, done, at: new Date().toISOString() });
    setData(
      (d) =>
        d && {
          ...d,
          days: d.days.map((day) => {
            if (day.logical_date !== date) return day;
            const ids = done
              ? [...day.basic_ids_done, basic.id]
              : day.basic_ids_done.filter((id) => id !== basic.id);
            const ticked = inOrder(basics ?? [], ids);
            return {
              ...day,
              basic_ids_done: ticked.map((b) => b.id),
              basics_done: ticked.map((b) => b.label),
            };
          }),
        },
    );
  };
  const editableFrom = addDays(data.today, 1 - BASICS_EDITABLE_DAYS);

  const recorded = extras.calendar ? data.days : data.days.map(withoutEvents);
  const days = showWork ? recorded : recorded.map(withoutWork);
  const list = dayList(days, data.today);
  const points = chartPoints(days);
  const weekly = points.length > MAX_DAILY;
  const answered = points.filter((p) => p.mood !== null).length;
  // Only what there can be, or is, something to compare with.
  const measures = MEASURES.filter(([id]) =>
    id === "events" ? extras.calendar : id !== "screen" || points.some((p) => p.screen),
  );
  const measure = measures.some(([id]) => id === picked) ? picked : (measures[0]?.[0] ?? "basics");

  return (
    <>
      {error && <p className="error">{error}</p>}
      <section className="card history-chart-card" aria-label="Mood over time">
        <div className="history-chart-head">
          <SectionTitle>{weekly ? "Mood · weekly average" : "Mood"}</SectionTitle>
          {answered > 0 && (
            <span className="segmented" role="group" aria-label="Shown under mood">
              {measures.map(([id, label]) => (
                <Button
                  key={id}
                  kind="secondary"
                  size="sm"
                  aria-pressed={id === measure}
                  onClick={() => setPicked(id)}
                >
                  {label}
                </Button>
              ))}
            </span>
          )}
        </div>
        {answered === 0 ? (
          <p className="hint">No check-ins in these days yet</p>
        ) : (
          <HistoryChart
            points={weekly ? weekPoints(points) : points}
            weekly={weekly}
            measure={measure}
            onPick={pick}
          />
        )}
      </section>

      {/* Every day as recorded, work events included: they're one of the things compared. */}
      {basics && <MoodFactors days={recorded} basics={basics} today={data.today} />}
      <GameTotals days={days} />

      <div className="history-days">
        {list.map((week) => {
          if (week.kind === "gap") {
            return (
              <p key={`gap-${week.last}`} id={`gap-${week.last}`} className="history-gap">
                {shortDate(week.first)} – {shortDate(week.last)} · Nothing recorded
              </p>
            );
          }
          const title = weekTitle(week.monday, data.today);
          return (
            <section
              key={week.monday}
              id={`week-${week.monday}`}
              className="history-week"
              aria-label={title}
            >
              <SectionTitle>{title}</SectionTitle>
              <ol className="plain-list history-week-days">
                {week.rows.map((row) =>
                  row.kind === "empty" ? (
                    <li key={row.last} className="history-empty">
                      {row.first === row.last
                        ? dayName(row.first)
                        : `${dayName(row.first)} – ${dayName(row.last)}`}
                      <span className="hint"> · Nothing recorded</span>
                    </li>
                  ) : (
                    <li
                      key={row.day.logical_date}
                      id={`day-${row.day.logical_date}`}
                      className="history-day"
                    >
                      <button
                        type="button"
                        className="history-day-head"
                        aria-expanded={open.has(row.day.logical_date)}
                        onClick={() =>
                          toggle(row.day.logical_date, !open.has(row.day.logical_date))
                        }
                      >
                        <span className="history-day-date">
                          {row.day.logical_date === data.today
                            ? "Today"
                            : dayName(row.day.logical_date)}
                        </span>
                        <span className="history-day-faces">
                          {dayMoods(row.day).map((mood, i) => (
                            // oxlint-disable-next-line react/no-array-index-key -- moods have no id here
                            <MoodFace key={i} mood={mood} />
                          ))}
                        </span>
                        <span className="history-day-summary">{summary(row.day).join(" · ")}</span>
                        <ChevronIcon />
                      </button>
                      <Collapse open={open.has(row.day.logical_date)}>
                        <DayDetails
                          pairing={pairing}
                          day={row.day}
                          now={now}
                          onClip={onClip}
                          onMood={onMood}
                          onEntry={onEntry}
                          basics={row.day.logical_date >= editableFrom ? basics : null}
                          onBasic={(b, done) => onBasic(row.day.logical_date, b, done)}
                        />
                      </Collapse>
                    </li>
                  ),
                )}
              </ol>
            </section>
          );
        })}
      </div>
    </>
  );
}

/** Whether every word of a search is somewhere in what was said, any case. */
export function finds(query: string, said: string[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const all = said.join("\n").toLowerCase();
  return words.every((w) => all.includes(w));
}

/**
 * Every entry, newest first. A search over their words finds the notes from check-ins too. An entry
 * saved while the list is open joins it with the appear motion.
 */
function Journal({ pairing, now }: { pairing: Pairing; now: Date }) {
  const [entries, setEntries] = useState<JournalEntry[] | null>(null);
  /** Null when they couldn't be loaded. The entries are there without them. */
  const [notes, setNotes] = useState<CheckinNote[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const leaving = useLeaving();
  const { voice } = useExtras();
  const canTurnOn = useCanDownload().voice && !voice;
  /** Ids shown at first: entries that arrive later are the ones that appear. */
  const [seen, setSeen] = useState<ReadonlySet<string> | null>(null);

  const load = useCallback(
    () =>
      Promise.all([
        listJournal(pairing),
        listCheckinNotes(pairing).then(
          (res) => res.notes,
          () => null,
        ),
      ]).then(
        ([res, said]) => {
          setSeen((prev) => prev ?? new Set(res.entries.map((e) => e.id)));
          setEntries(res.entries);
          // The ones from before stay when they can't be asked again.
          setNotes((prev) => said ?? prev);
        },
        (err: unknown) => setError(`Couldn't load: ${describe(err)}`),
      ),
    [pairing],
  );

  useEffect(() => {
    void load();
    return onDataChanged(() => void load());
  }, [load]);

  if (!entries) return error ? <p className="error">{error}</p> : null;

  const onEntry = (id: string, next: JournalEntry | null) => {
    if (next) setEntries((list) => list?.map((e) => (e.id === id ? next : e)) ?? null);
    else leaving.leave(id, () => setEntries((list) => list?.filter((e) => e.id !== id) ?? null));
  };
  const onClip = (note: CheckinNote, id: string, next: AudioClip | null) => {
    // A recording that was never saved to a check-in has nothing left without itself.
    if (!next && note.slot === null) {
      leaving.leave(note.id, () => setNotes((l) => l?.filter((n) => n.id !== note.id) ?? null));
      return;
    }
    // From the note as it is by now: another of its recordings may have changed meanwhile.
    const changed = (n: CheckinNote) => ({
      ...n,
      clips: n.clips.flatMap((c) => (c.id !== id ? [c] : next ? [next] : [])),
    });
    setNotes((l) => l?.map((n) => (n.id === note.id ? changed(n) : n)) ?? null);
  };

  const searching = query.trim() !== "";
  const shown = [
    ...entries
      .filter((e) => finds(query, [...(e.key_points ?? []), e.text]))
      .map((entry) => ({
        id: entry.id,
        at: entry.recorded_at,
        isNew: !seen?.has(entry.id),
        item: (
          <JournalItem
            pairing={pairing}
            entry={entry}
            context={`${dayName(entry.logical_date)} · ${clock(entry.recorded_at)}`}
            onChange={(next) => onEntry(entry.id, next)}
          />
        ),
      })),
    ...(searching ? (notes ?? []) : [])
      .filter((n) => finds(query, [n.text]))
      .map((note) => ({
        id: note.id,
        at: note.at,
        isNew: false,
        item: (
          <NoteItem
            pairing={pairing}
            note={note}
            now={now}
            onClip={(id, next) => onClip(note, id, next)}
          />
        ),
      })),
  ].toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));

  return (
    <>
      {(entries.length > 0 || (notes ?? []).length > 0 || searching) && (
        <TextInput
          className="journal-search"
          aria-label="Search the journal"
          placeholder="Search entries and check-in notes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {searching && notes === null && <p className="error">Couldn't load check-in notes</p>}
      {shown.length === 0 && (
        <div className="message-line">
          <p className="hint">{searching ? "No matches" : "No entries"}</p>
          {canTurnOn && !searching && (
            <SettingsButton to={{ page: "journal", label: "Turn on voice" }} kind="secondary" />
          )}
        </div>
      )}
      <ul className="plain-list journal-list">
        {shown.map(({ id, isNew, item }) => (
          <li
            key={id}
            className={["card", isNew ? "appear" : "", leaving.leavingClass(id)]
              .filter(Boolean)
              .join(" ")}
          >
            {item}
          </li>
        ))}
      </ul>
    </>
  );
}

export function History({
  pairing,
  onBack,
  nav,
  openDay,
}: {
  pairing: Pairing;
  onBack: () => void;
  /** The page icons at the right of the header (PageNav). */
  nav: ReactNode;
  /** A day to open and scroll to (a day clicked in the Plan view's past week); else today. */
  openDay?: string;
}) {
  const { calendar } = useExtras();
  const [tab, setTab] = useState<Tab>("days");
  const [range, setRange] = useState<Range>(30);
  const [showWork, setShowWork] = useState(() => localStorage.getItem(SHOW_WORK_KEY) === "shown");
  const toggleWork = () => {
    localStorage.setItem(SHOW_WORK_KEY, showWork ? "hidden" : "shown");
    setShowWork(!showWork);
  };
  const [now] = useState(() => new Date());

  return (
    <div className="history-page">
      <header className="page-header">
        <span className="row page-heading">
          <BackButton onClick={onBack} />
          <h1 className="page-title">History</h1>
        </span>
        {nav}
      </header>
      <div className="history-column">
        <div className="history-toolbar">
          <span className="segmented" role="group" aria-label="History">
            {TABS.map(([id, label]) => (
              <Button
                key={id}
                kind="secondary"
                size="sm"
                aria-pressed={tab === id}
                onClick={() => setTab(id)}
              >
                {label}
              </Button>
            ))}
          </span>
          {tab === "journal" && (
            <Button kind="secondary" size="sm" onClick={() => void openJournal(true)}>
              Write
            </Button>
          )}
          {tab === "days" && (
            <span className="row history-toolbar-end">
              {calendar && (
                <Button kind="quiet" size="sm" aria-pressed={!showWork} onClick={toggleWork}>
                  {showWork ? "Hide work" : "Show work"}
                </Button>
              )}
              <span className="segmented" role="group" aria-label="Range">
                {RANGES.map((n) => (
                  <Button
                    key={n}
                    kind="secondary"
                    size="sm"
                    aria-pressed={range === n}
                    onClick={() => setRange(n)}
                  >
                    {rangeLabel(n)}
                  </Button>
                ))}
              </span>
            </span>
          )}
        </div>
        <div key={tab} className="history-panel appear">
          {tab === "days" ? (
            <Days pairing={pairing} range={range} showWork={showWork} now={now} openDay={openDay} />
          ) : (
            <Journal pairing={pairing} now={now} />
          )}
        </div>
      </div>
    </div>
  );
}
