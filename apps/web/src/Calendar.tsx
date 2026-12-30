// The Plan view's calendar: Week (7 columns) or Month (6-week grid). In a week column, events
// open their editor and gaps make new ones (Events.tsx); tasks drag between days, and clicking a
// day selects it in the left column.
import type { CalendarDay, CalendarEvent, Task } from "@cairn/shared";
import { AllDayEvents, TimedEvents } from "./Events.tsx";
import { startDrag, useDropZone } from "./hooks.ts";
import { useExtras } from "./server-info.ts";
import { addDays, dateOf, eventTime, shortDate, weekday } from "./tasks.ts";
import { Button, TaskRow } from "./ui.tsx";

/** Items a month cell shows before "+N more". */
const MONTH_CELL_ITEMS = 3;

export type CalendarProps = {
  days: CalendarDay[];
  today: string;
  selected: string;
  now: Date;
  onSelect: (date: string) => void;
  /** Schedule a task on a day, or unschedule it (null). */
  onMove: (id: string, date: string | null) => void;
  onDone: (t: Task, done: boolean) => void;
};

const eventKey = (e: CalendarEvent) => `${e.calendar_id}/${e.id}`;

/** A task in a day: tick it or drag it; changes beyond that happen in the day column. */
function DayTask({ task, onDone }: { task: Task; onDone: CalendarProps["onDone"] }) {
  return (
    <TaskRow
      task={task}
      variant="compact"
      onDone={onDone}
      draggable
      onDragStart={(e) => startDrag(e, task.id)}
    />
  );
}

function WeekColumn({ day, props }: { day: CalendarDay; props: CalendarProps }) {
  const date = day.logical_date;
  const zone = useDropZone((id) => props.onMove(id, date));
  const isToday = date === props.today;
  const { calendar } = useExtras();
  return (
    <section
      className={`week-day${isToday ? " is-today" : ""}${
        date === props.selected ? " is-selected" : ""
      }${zone.over ? " drop-over" : ""}`}
      aria-label={`${weekday(date)} ${shortDate(date)}`}
      {...zone.props}
    >
      <Button
        kind="quiet"
        className="day-head"
        aria-pressed={date === props.selected}
        onClick={() => props.onSelect(date)}
      >
        <span className="day-name">{weekday(date)}</span>
        <span className="hint">{shortDate(date)}</span>
      </Button>
      {/* All-day events and the day's tasks on top; below the rule, the timed events. */}
      {(day.tasks.length > 0 || day.events.some((e) => e.all_day)) && (
        <>
          <AllDayEvents events={day.events} />
          {day.tasks.length > 0 && (
            <ul className="plain-list stack-sm">
              {day.tasks.map((t) => (
                <DayTask key={t.id} task={t} onDone={props.onDone} />
              ))}
            </ul>
          )}
          {calendar && <hr className="week-rule" />}
        </>
      )}
      {calendar && (
        <TimedEvents date={date} events={day.events} isToday={isToday} now={props.now} />
      )}
    </section>
  );
}

export function WeekGrid(props: CalendarProps) {
  return (
    <div className="week-scroll">
      <div className="week-grid">
        {props.days.map((d) => (
          <WeekColumn key={d.logical_date} day={d} props={props} />
        ))}
      </div>
    </div>
  );
}

function MonthCell({
  day,
  month,
  props,
}: {
  day: CalendarDay;
  month: number;
  props: CalendarProps;
}) {
  const date = day.logical_date;
  const zone = useDropZone((id) => props.onMove(id, date));
  const d = dateOf(date);
  const items = [
    ...day.events.map((e) => (
      <li key={eventKey(e)} className="month-event">
        {e.all_day ? e.title : `${eventTime(e, date)} ${e.title}`}
      </li>
    )),
    ...day.tasks.map((t) => <DayTask key={t.id} task={t} onDone={props.onDone} />),
  ];
  const hidden = items.length - MONTH_CELL_ITEMS;
  return (
    <div
      role="gridcell"
      className={`month-cell${d.getMonth() === month ? "" : " other-month"}${
        date === props.today ? " is-today" : ""
      }${date === props.selected ? " is-selected" : ""}${zone.over ? " drop-over" : ""}`}
      {...zone.props}
    >
      <Button
        kind="quiet"
        size="sm"
        className="day-head"
        aria-label={`${weekday(date)} ${shortDate(date)}`}
        aria-pressed={date === props.selected}
        onClick={() => props.onSelect(date)}
      >
        <span className="day-name">{d.getDate()}</span>
      </Button>
      <ul className="plain-list stack-xs">
        {hidden > 0 ? items.slice(0, MONTH_CELL_ITEMS - 1) : items}
      </ul>
      {hidden > 0 && (
        <Button kind="quiet" size="sm" onClick={() => props.onSelect(date)}>
          +{hidden + 1} more
        </Button>
      )}
    </div>
  );
}

/** The first day (a Sunday) of the 6-week grid for the month containing `anchor`. */
export function monthGridStart(anchor: string): string {
  const first = `${anchor.slice(0, 7)}-01`;
  return addDays(first, -dateOf(first).getDay());
}

export function MonthGrid({ month, ...props }: CalendarProps & { month: string }) {
  const monthIndex = dateOf(`${month.slice(0, 7)}-01`).getMonth();
  const names = props.days.slice(0, 7).map((d) => weekday(d.logical_date));
  return (
    <div className="month" role="grid" aria-label="Month">
      <div className="month-names" role="row">
        {names.map((n) => (
          <span key={n} role="columnheader" className="overline">
            {n}
          </span>
        ))}
      </div>
      <div className="month-grid">
        {props.days.map((d) => (
          <MonthCell key={d.logical_date} day={d} month={monthIndex} props={props} />
        ))}
      </div>
    </div>
  );
}
