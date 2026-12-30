// A day's events in the week column and the day's Schedule (SPEC 4.3), and the editor that makes
// and changes them. Timed events stand in order with a quiet divider where there's free time;
// clicking a gap makes an event there, clicking an event opens it. Nothing reaches Google until
// Save: Esc or a click outside leaves it as it was.
import type { CalendarEvent, CalendarSource, EventInput } from "@cairn/shared";
import { createContext, useContext, useState, type CSSProperties, type ReactNode } from "react";
import { ApiError } from "./api.ts";
import { dayLabel, joinInstant } from "./capture.ts";
import { openCalendarLink } from "./desktop.ts";
import { newEventTimes, timedEntries, type Gap } from "./event-layout.ts";
import { DatePicker, TimeFields } from "./pickers.tsx";
import { ProblemLine, type Problem, SIGN_IN_EXPIRED } from "./SettingsLink.tsx";
import { addDays, eventTime, eventTiming, localDate } from "./tasks.ts";
import {
  Button,
  ExternalLinkIcon,
  IconButton,
  Select,
  TextInput,
  usePopover,
  ValueButton,
} from "./ui.tsx";
import { useUnsaved } from "./unsaved.ts";
import { clock, clockRange, showTime, showTimes } from "./time-text.ts";

/** What the editor needs from the screen it's on. Without it, events are only shown. */
export type EventEditing = {
  /** The logical date, for the date picker's quick picks. */
  today: string;
  /** Selected calendars Cairn can add to; empty: none, so no new events. */
  writable: CalendarSource[];
  /** Every calendar's name, by id (a view-only event says where it's from). */
  names: ReadonlyMap<string, string>;
  /** Writes to Google, then shows the result; throws if it couldn't. `newId` is a new event's. */
  save: (existing: CalendarEvent | null, input: EventInput, newId: string) => Promise<void>;
  remove: (event: CalendarEvent) => Promise<void>;
};

export const EventEditingContext = createContext<EventEditing | null>(null);

const eventKey = (e: CalendarEvent) => `${e.calendar_id}/${e.id}`;
const pad = (n: number) => String(n).padStart(2, "0");
/** An instant's time on this PC: `HH:MM`. */
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

type Variant = "card" | "row";

/** Past this a week card stops growing, so one long event doesn't stretch the column. */
const MAX_SCALED_HOURS = 6;

/**
 * A timed week card's height follows its length (`--week-hour` per hour, up to 6 hours); short
 * ones stay as tall as their text. Still a stacked list, not an hour grid (SPEC 4.3).
 */
function lengthStyle(start: string, end: string): CSSProperties {
  const hours = Math.min(
    Math.max(Date.parse(end) - Date.parse(start), 0) / 3_600_000,
    MAX_SCALED_HOURS,
  );
  return { minHeight: `calc(var(--week-hour) * ${hours.toFixed(3)})` };
}

/** A day's all-day events, on top of the day (card: week column blocks; row: the Schedule). */
export function AllDayEvents({
  events,
  variant = "card",
}: {
  events: CalendarEvent[];
  variant?: Variant;
}) {
  const allDay = events.filter((e) => e.all_day);
  if (allDay.length === 0) return null;
  return (
    <ul className="plain-list stack-sm">
      {allDay.map((e) => (
        <EventItem key={eventKey(e)} event={e} time="All day" variant={variant} />
      ))}
    </ul>
  );
}

/**
 * A day's timed events with their gaps. card: stacked blocks (week columns), where the list
 * grows to fill the column. row: time and title on one line (the day's Schedule). Today, past
 * events fade, the current or next shows its timing, and the now line marks now.
 */
export function TimedEvents({
  date,
  events,
  isToday,
  now,
  variant = "card",
  empty,
}: {
  /** The logical date the events are on: a new event's day when it has no time yet. */
  date: string;
  events: CalendarEvent[];
  isToday: boolean;
  now: Date;
  variant?: Variant;
  /** Shown where the timed list would be on a day with no events (the Schedule's "No events"). */
  empty?: string;
}) {
  const entries = timedEntries(events, isToday ? now : null);
  const timed = entries.flatMap((x) => (x.kind === "event" ? [x.event] : []));
  const current = isToday ? timed.find((e) => Date.parse(e.end) > now.getTime()) : undefined;
  return (
    <ul className={`plain-list timed-list timed-${variant}`}>
      {entries.map((x) =>
        x.kind === "event" ? (
          <EventItem
            key={eventKey(x.event)}
            event={x.event}
            time={eventTime(x.event, date)}
            variant={variant}
            past={x.past}
            timing={x.event === current ? eventTiming(x.event, date, now) : null}
          />
        ) : x.kind === "now" ? (
          // The now line is for the week column; the Schedule just fades what has passed.
          variant === "card" && (
            <li key="now" className="now-line" aria-label={`Now, ${clock(now.toISOString())}`}>
              <span>now</span>
              <span className="rule" />
            </li>
          )
        ) : (
          <GapItem
            key={x.key}
            gap={variant === "card" || !x.now ? x : { ...x, now: false }}
            date={date}
            variant={variant}
            now={now}
            idle={timed.length === 0 ? empty : undefined}
          />
        ),
      )}
    </ul>
  );
}

/** The event's when, as the editor shows a view-only one: "Mon, Jan 11 · 1:00 – 2:00 PM". */
function whenText(e: CalendarEvent): string {
  if (e.all_day) {
    const last = addDays(e.end, -1);
    return last > e.start ? `${dayLabel(e.start)} – ${dayLabel(last)}` : dayLabel(e.start);
  }
  return `${dayLabel(localDate(new Date(e.start)))} · ${clockRange(e.start, e.end)}`;
}

function EventItem({
  event: e,
  time,
  variant,
  past = false,
  timing = null,
}: {
  event: CalendarEvent;
  /** When it is on the day it's listed on. */
  time: string;
  variant: Variant;
  past?: boolean;
  timing?: string | null;
}) {
  const editing = useContext(EventEditingContext);
  const pop = usePopover({
    beside: true,
    // The title; a view-only event has none, so its first button.
    onOpen: (panel) =>
      (
        panel.querySelector("input") ?? panel.querySelector<HTMLElement>(".event-footer button")
      )?.focus(),
  });
  const className = `${variant === "card" ? "week-event" : "event"}${past ? " past" : ""}${
    timing ? " current" : ""
  }`;
  const style = variant === "card" && !e.all_day ? lengthStyle(e.start, e.end) : undefined;
  const content = (
    <>
      <span className={variant === "card" ? "event-timing" : "event-time"}>{time}</span>
      {variant === "card" ? (
        <span>{e.title}</span>
      ) : (
        <span className="event-text">
          <span>{e.title}</span>
          {timing && <span className="event-timing">{timing}</span>}
        </span>
      )}
      {variant === "card" && timing && <span className="event-timing">{timing}</span>}
    </>
  );
  // Busy blocks have nothing more to show, and nothing to open.
  if (!editing || (e.busy_only && !e.html_link)) {
    return (
      <li>
        <div className={className} style={style}>
          {content}
        </div>
      </li>
    );
  }
  return (
    <li>
      <button
        {...pop.anchorProps}
        className={`${className} event-open`}
        style={style}
        aria-haspopup="dialog"
        onClick={pop.toggle}
      >
        {content}
      </button>
      <div {...pop.panelProps} role="dialog" aria-label={e.title} className="menu event-editor">
        {pop.open &&
          (e.editable ? (
            <EventForm editing={editing} event={e} draft={null} onDone={() => pop.close()} />
          ) : (
            <EventDetails editing={editing} event={e} onDone={() => pop.close()} />
          ))}
      </div>
    </li>
  );
}

/**
 * Free time: between events a short, faint divider; today, the now line. Hovering shows where a
 * new event would start, and clicking makes one there. While its editor is open, a faint
 * placeholder holds the event's place.
 */
function GapItem({
  gap,
  date,
  variant,
  now,
  idle,
}: {
  gap: Gap;
  date: string;
  variant: Variant;
  now: Date;
  idle?: string;
}) {
  const editing = useContext(EventEditingContext);
  const pop = usePopover({
    beside: true,
    onOpen: (panel) => panel.querySelector<HTMLElement>("input")?.focus(),
  });
  const time = gap.start ? clock(gap.start.toISOString()) : null;
  const className = `gap gap-${gap.place}${gap.now ? " is-now" : ""}`;
  const mark = gap.now ? (
    <>
      <span>now</span>
      <span className="rule" />
    </>
  ) : gap.place === "between" ? (
    <span className="gap-rule" />
  ) : null;

  if (!editing || editing.writable.length === 0) {
    if (!mark && !idle) return <li className={className} aria-hidden="true" />;
    return (
      <li
        className={className}
        aria-label={gap.now ? `Now, ${clock(now.toISOString())}` : undefined}
        aria-hidden={gap.now ? undefined : true}
      >
        <span className="gap-mark">
          {mark}
          {idle && <span className="hint">{idle}</span>}
        </span>
      </li>
    );
  }

  const times = newEventTimes(gap);
  return (
    <li className={className}>
      <button
        {...pop.anchorProps}
        className="gap-open"
        aria-haspopup="dialog"
        aria-label={time ? `New event at ${time}` : "New event"}
        onClick={pop.toggle}
      >
        {pop.open ? (
          <span
            className={`${variant === "card" ? "week-event" : "event"} is-draft`}
            style={
              variant === "card" && times
                ? lengthStyle(times.start.toISOString(), times.end.toISOString())
                : undefined
            }
          >
            <span className={variant === "card" ? "event-timing" : "event-time"}>
              {time ?? "No time"}
            </span>
            <span>New event</span>
          </span>
        ) : (
          <span className="gap-mark">
            {mark}
            {idle && <span className="hint gap-idle">{idle}</span>}
            <span className="gap-add">+ {time ?? "New event"}</span>
          </span>
        )}
      </button>
      <div {...pop.panelProps} role="dialog" aria-label="New event" className="menu event-editor">
        {pop.open && (
          <EventForm
            editing={editing}
            event={null}
            draft={{ date: times ? localDate(times.start) : date, ...times }}
            onDone={() => pop.close()}
          />
        )}
      </div>
    </li>
  );
}

type Form = {
  title: string;
  /** The first day, `YYYY-MM-DD`. */
  date: string;
  /** An all-day event's last day (inclusive). */
  lastDate: string;
  allDay: boolean;
  /** `HH:MM`; empty when not picked yet. */
  startTime: string;
  endTime: string;
  /**
   * How many days after `date` a timed event over 24 hours ends. Null for the rest, whose end is the
   * first `endTime` after the start.
   */
  endDays: number | null;
  calendarId: string;
};

function formFor(
  event: CalendarEvent | null,
  draft: { date: string; start?: Date; end?: Date } | null,
  writable: CalendarSource[],
): Form {
  const calendarId =
    event?.calendar_id ?? (writable.find((c) => c.primary) ?? writable[0])?.id ?? "";
  if (event?.all_day) {
    return {
      title: event.title,
      date: event.start,
      lastDate: addDays(event.end, -1),
      allDay: true,
      startTime: "",
      endTime: "",
      endDays: null,
      calendarId,
    };
  }
  const start = event ? new Date(event.start) : (draft?.start ?? null);
  const end = event ? new Date(event.end) : (draft?.end ?? null);
  const date = start ? localDate(start) : (draft?.date ?? "");
  const startTime = start ? localTime(start) : "";
  const endTime = end ? localTime(end) : "";
  const endDays = end ? daysBetween(date, localDate(end)) : 0;
  return {
    title: event?.title ?? "",
    date,
    lastDate: date,
    allDay: false,
    startTime,
    endTime,
    endDays: endDays > 1 || (endDays === 1 && endTime > startTime) ? endDays : null,
    calendarId,
  };
}

const daysBetween = (from: string, to: string) => (Date.parse(to) - Date.parse(from)) / 86_400_000;

/** `HH:MM` → minutes, and back (wrapping past midnight). */
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const hhmm = (m: number) => `${pad(Math.floor(((m + 1440) % 1440) / 60))}:${pad((m + 1440) % 60)}`;

/** A new start, with the end moved along so the event stays as long as it was. */
function startingAt(form: Form, startTime: string): Partial<Form> {
  if (!form.startTime || !form.endTime) return { startTime };
  const length = minutes(form.endTime) - minutes(form.startTime) + (form.endDays ?? 0) * 1440;
  const end = minutes(startTime) + length;
  return {
    startTime,
    endTime: hhmm(end),
    endDays: form.endDays === null ? null : Math.floor(end / 1440),
  };
}

/** The form as the API takes it, or what's missing. */
function toInput(form: Form): EventInput | { missing: string } {
  const title = form.title.trim();
  if (!title) return { missing: "Add a title" };
  if (form.allDay) {
    const last = form.lastDate > form.date ? form.lastDate : form.date;
    return {
      calendar_id: form.calendarId,
      title,
      all_day: true,
      start: form.date,
      end: addDays(last, 1),
    };
  }
  if (!form.startTime) return { missing: "Pick a time" };
  const start = joinInstant(form.date, form.startTime);
  // No end: an hour. An end at or before the start is the next day.
  const endTime = form.endTime || hhmm(minutes(form.startTime) + 60);
  const endDays = form.endDays ?? (endTime <= form.startTime ? 1 : 0);
  return {
    calendar_id: form.calendarId,
    title,
    all_day: false,
    start,
    end: joinInstant(addDays(form.date, endDays), endTime),
  };
}

function failure(err: unknown, verb: "save" | "delete"): Problem {
  if (err instanceof ApiError && err.code === "calendar_reauth") return SIGN_IN_EXPIRED;
  return { text: verb === "save" ? "Couldn't save" : "Couldn't delete" };
}

/** The editor's header, as Capture's: what it is, muted, and × to close (as Esc: nothing saved). */
function EditorHead({ heading, onClose }: { heading: string; onClose: () => void }) {
  return (
    <header className="event-head">
      <h2 className="event-heading">{heading}</h2>
      <IconButton label="Close" className="event-close" onClick={onClose}>
        ×
      </IconButton>
    </header>
  );
}

/** The parts of a value line, with "·" between them. */
function ValueLine({ parts }: { parts: ReactNode[] }) {
  return (
    <div className="event-values">
      {parts.flatMap((part, i) =>
        i === 0
          ? [part]
          : [
              <span key={`sep${i}`} className="capture-meta-sep" aria-hidden="true">
                ·
              </span>,
              part,
            ],
      )}
    </div>
  );
}

/**
 * Makes or changes an event, laid out like a capture row: the title, then the day, time and
 * calendar as a value line whose parts open their pickers. Save, Delete, Open in Google Calendar.
 */
function EventForm({
  editing,
  event,
  draft,
  onDone,
}: {
  editing: EventEditing;
  event: CalendarEvent | null;
  draft: { date: string; start?: Date; end?: Date } | null;
  onDone: () => void;
}) {
  const [form, setForm] = useState(() => formFor(event, draft, editing.writable));
  /** One id however often Save is tried, so a save that only looked failed isn't made twice. */
  const [newId] = useState(() => crypto.randomUUID());
  /** A timed event's day or times changed: until then, Save keeps its exact start and end. */
  const [moved, setMoved] = useState(false);
  const [changed, setChanged] = useState(false);
  useUnsaved(changed);
  const [error, setError] = useState<Problem | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const set = (next: Partial<Form>, when = false) => {
    setForm((f) => ({ ...f, ...next }));
    setChanged(true);
    if (when) setMoved(true);
    setError(null);
  };

  const save = async () => {
    if (busy) return;
    const input = toInput(form);
    if ("missing" in input) {
      setError({ text: input.missing });
      return;
    }
    const kept =
      event && !event.all_day && !form.allDay && !moved
        ? { ...input, start: event.start, end: event.end }
        : input;
    setBusy(true);
    try {
      await editing.save(event, kept, newId);
      onDone();
    } catch (err) {
      setError(failure(err, "save"));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!event || busy) return;
    setBusy(true);
    try {
      await editing.remove(event);
      onDone();
    } catch (err) {
      setConfirming(false);
      setError(failure(err, "delete"));
    } finally {
      setBusy(false);
    }
  };

  const calendars = editing.writable.map((c) => [c.id, c.name] as const);
  const parts: ReactNode[] = [
    <DayValue key="day" form={form} today={editing.today} onChange={(next) => set(next, true)} />,
    <TimeValue key="time" form={form} onChange={(next) => set(next, true)} />,
  ];
  // A repeating event's calendar can't change; with one calendar there's nothing to choose.
  if (event?.recurring) {
    parts.push(
      <span key="calendar" className="event-value-text">
        {editing.names.get(form.calendarId)}
      </span>,
    );
  } else if (calendars.length > 1) {
    parts.push(
      <Select
        key="calendar"
        asValue
        aria-label="Calendar"
        value={form.calendarId}
        options={calendars}
        onChange={(calendarId) => set({ calendarId })}
      />,
    );
  }

  return (
    <div className="event-form">
      <EditorHead heading={event ? "Edit event" : "New event"} onClose={onDone} />
      <TextInput
        bare
        className="event-title-input"
        aria-label="Title"
        placeholder="Title"
        value={form.title}
        maxLength={500}
        onChange={(e) => set({ title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void save();
          }
        }}
      />
      <ValueLine parts={parts} />
      {event?.recurring && <p className="hint">Changes this event only.</p>}
      {error && <ProblemLine problem={error} />}
      <div className="event-footer">
        {event?.html_link && !confirming && <OpenInGoogle link={event.html_link} />}
        {confirming ? (
          <div className="event-footer-actions appear">
            <span className="event-ask">Delete the event?</span>
            <Button kind="secondary" size="sm" onClick={() => void remove()}>
              Yes
            </Button>
            <Button kind="quiet" size="sm" onClick={() => setConfirming(false)}>
              No
            </Button>
          </div>
        ) : (
          <div className="event-footer-actions">
            {event && (
              <Button kind="quiet" size="sm" onClick={() => setConfirming(true)}>
                Delete
              </Button>
            )}
            <Button size="sm" onClick={() => void save()}>
              Save
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

/** The event in Google Calendar, in the browser: the arrow icon and "Google", named in full. */
function OpenInGoogle({ link }: { link: string }) {
  return (
    <Button
      kind="quiet"
      size="sm"
      className="btn-external"
      aria-label="Open in Google Calendar"
      data-tip="Open in Google Calendar"
      onClick={() => void openCalendarLink(link)}
    >
      <ExternalLinkIcon />
      Google
    </Button>
  );
}

/** An event Cairn doesn't change (a meeting with guests, a calendar you can only read). */
function EventDetails({
  editing,
  event,
  onDone,
}: {
  editing: EventEditing;
  event: CalendarEvent;
  onDone: () => void;
}) {
  const calendar = editing.names.get(event.calendar_id);
  return (
    <div className="event-form">
      <EditorHead heading="Event" onClose={onDone} />
      <p className="event-title">{event.title}</p>
      <p className="event-value-text">{[whenText(event), calendar].filter(Boolean).join(" · ")}</p>
      {event.html_link && (
        <div className="event-footer">
          <OpenInGoogle link={event.html_link} />
        </div>
      )}
    </div>
  );
}

/** The event's day as text; clicking opens the date picker (first and last day when all day). */
function DayValue({
  form,
  today,
  onChange,
}: {
  form: Form;
  today: string;
  onChange: (next: Partial<Form>) => void;
}) {
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('.date-day[tabindex="0"]')?.focus(),
  });
  const label =
    form.allDay && form.lastDate > form.date
      ? `${dayLabel(form.date)} – ${dayLabel(form.lastDate)}`
      : dayLabel(form.date);
  return (
    <>
      <ValueButton
        {...pop.anchorProps}
        aria-haspopup="dialog"
        aria-label={`Day, ${label}`}
        label={label}
        onClick={pop.toggle}
      />
      <div {...pop.panelProps} role="dialog" aria-label="Date" className="menu picker">
        {pop.open && (
          <DatePicker
            value={form.date}
            end={form.allDay ? form.lastDate : null}
            today={today}
            range={form.allDay}
            onPick={(start, end) => {
              onChange({ date: start, lastDate: end ?? start });
              pop.close();
            }}
          />
        )}
      </div>
    </>
  );
}

/**
 * The event's time as text, as in capture: clicking opens start and end fields with All day. An
 * all-day event, or a new one with no time yet, shows "Add time", which opens the fields.
 */
function TimeValue({ form, onChange }: { form: Form; onChange: (next: Partial<Form>) => void }) {
  const pop = usePopover({
    closeOnEnter: true,
    onOpen: (panel) => panel.querySelector("input")?.focus(),
  });
  const unset = form.allDay || !form.startTime;
  return (
    <>
      <ValueButton
        {...pop.anchorProps}
        aria-haspopup="dialog"
        label={
          unset
            ? "Add time"
            : form.endTime
              ? showTimes(form.startTime, form.endTime)
              : showTime(form.startTime)
        }
        muted={unset}
        onClick={() => {
          if (form.allDay) {
            onChange({ allDay: false, lastDate: form.date });
            // Open once the fields are there to show.
            requestAnimationFrame(pop.show);
          } else pop.toggle();
        }}
      />
      <div {...pop.panelProps} role="dialog" aria-label="Time" className="menu picker">
        {pop.open && !form.allDay && (
          <TimeFields
            start={form.startTime}
            end={form.endTime}
            onChange={(start, end) =>
              onChange(
                start !== form.startTime && end === form.endTime
                  ? startingAt(form, start)
                  : { startTime: start, endTime: end, endDays: end ? form.endDays : null },
              )
            }
            onAllDay={() => {
              onChange({ allDay: true, lastDate: form.date });
              pop.close();
            }}
          />
        )}
      </div>
    </>
  );
}
