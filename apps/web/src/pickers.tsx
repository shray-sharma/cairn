// Date and time pickers drawn by Cairn (docs/design-system/components/DatePicker), for popovers.
// Shared components like ui.tsx: screens use them with props. Dates are `YYYY-MM-DD` strings;
// "today" is the logical date, which the caller gets from the server (never computed here).
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { addDays, dateOf } from "./tasks.ts";
import { Button, TimeInput } from "./ui.tsx";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

/** `2026-12-01`, +1 → `2027-01-01`. */
function addMonths(first: string, months: number): string {
  const d = dateOf(first);
  return ymd(new Date(d.getFullYear(), d.getMonth() + months, 1));
}

/** The 42 days (6 weeks, Sunday first) that show a month. */
function monthGrid(first: string): string[] {
  const start = addDays(first, -dateOf(first).getDay());
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

type Quick = { label: string; start: string; end: string | null };

/** Today, Tomorrow, This weekend (Sat, or Sat–Sun for a range), Next week (Monday). */
export function quickPicks(today: string, range: boolean): Quick[] {
  const dow = dateOf(today).getDay();
  // On a Sunday the weekend is today; otherwise the coming Saturday.
  const saturday = dow === 0 ? null : addDays(today, 6 - dow);
  const weekend: Quick = saturday
    ? { label: "This weekend", start: saturday, end: range ? addDays(saturday, 1) : null }
    : { label: "This weekend", start: today, end: null };
  return [
    { label: "Today", start: today, end: null },
    { label: "Tomorrow", start: addDays(today, 1), end: null },
    weekend,
    // The next Monday after today.
    { label: "Next week", start: addDays(today, (8 - dow) % 7 || 7), end: null },
  ];
}

/**
 * Quick picks and a month calendar. `range`: the first click picks the first day and the second
 * the last (an all-day event); otherwise one click picks. `onNone`: a "No date" choice (tasks).
 * Arrow keys move by day and week, Page Up/Down by month, Enter picks. `allowed`: only those days
 * can be picked (a repeating task's), and there are no quick picks.
 */
export function DatePicker({
  value,
  end = null,
  today,
  range = false,
  onPick,
  onNone,
  allowed,
}: {
  value: string | null;
  end?: string | null;
  today: string;
  range?: boolean;
  /** The picked day, and the last day for a range (null for one day). */
  onPick: (start: string, end: string | null) => void;
  onNone?: () => void;
  allowed?: (date: string) => boolean;
}) {
  const [month, setMonth] = useState(monthStart(value ?? today));
  const [focus, setFocus] = useState(value ?? today);
  /** A range's first day, picked and waiting for its last. */
  const [first, setFirst] = useState<string | null>(null);
  const grid = useRef<HTMLDivElement>(null);

  /** A keyboard move: render the day (maybe in another month), then focus it. */
  const moveTo = (date: string) => {
    flushSync(() => {
      setFocus(date);
      if (monthStart(date) !== month) setMonth(monthStart(date));
    });
    grid.current?.querySelector<HTMLButtonElement>(`[data-date="${date}"]`)?.focus();
  };

  const pick = (date: string) => {
    if (allowed && !allowed(date)) return;
    if (!range) return onPick(date, null);
    if (first === null || date < first) {
      setFirst(date);
      setFocus(date);
      return;
    }
    setFirst(null);
    onPick(first, date === first ? null : date);
  };

  const shownStart = first ?? value;
  const shownEnd = first ? null : end;
  const inRange = (d: string) =>
    shownStart !== null && shownEnd !== null && d > shownStart && d < shownEnd;
  const title = dateOf(month).toLocaleDateString("en-US", { month: "long", year: "numeric" });

  return (
    <div className="date-picker">
      {!allowed && (
        <div className="date-quick">
          {quickPicks(today, range).map((q) => (
            <Button key={q.label} kind="quiet" size="sm" onClick={() => onPick(q.start, q.end)}>
              {q.label}
            </Button>
          ))}
          {onNone && (
            <Button kind="quiet" size="sm" onClick={onNone}>
              No date
            </Button>
          )}
        </div>
      )}

      <div className="date-month">
        <span className="date-month-title">{title}</span>
        <button
          type="button"
          className="date-nav"
          aria-label="Previous month"
          onClick={() => setMonth(addMonths(month, -1))}
        >
          ‹
        </button>
        <button
          type="button"
          className="date-nav"
          aria-label="Next month"
          onClick={() => setMonth(addMonths(month, 1))}
        >
          ›
        </button>
      </div>

      {range && <p className="date-hint">{first ? "Pick the last day." : "Pick the first day."}</p>}

      <div
        ref={grid}
        className="date-grid"
        role="grid"
        aria-label={title}
        onKeyDown={(e) => {
          const step: Record<string, number> = {
            ArrowLeft: -1,
            ArrowRight: 1,
            ArrowUp: -7,
            ArrowDown: 7,
          };
          if (e.key in step) {
            e.preventDefault();
            moveTo(addDays(focus, step[e.key] ?? 0));
          } else if (e.key === "PageUp" || e.key === "PageDown") {
            e.preventDefault();
            // The same day of the month, or the month's last day if it's shorter.
            const target = addMonths(monthStart(focus), e.key === "PageUp" ? -1 : 1);
            const last = addDays(addMonths(target, 1), -1);
            const same = `${target.slice(0, 8)}${focus.slice(8)}`;
            moveTo(same > last ? last : same);
          }
        }}
      >
        {WEEKDAYS.map((w) => (
          <span key={w} className="date-weekday" aria-hidden="true">
            {w}
          </span>
        ))}
        {monthGrid(month).map((d) => {
          const selected = d === shownStart || d === shownEnd;
          return (
            <button
              key={d}
              type="button"
              data-date={d}
              tabIndex={d === focus ? 0 : -1}
              aria-label={dateOf(d).toLocaleDateString("en-US", {
                weekday: "long",
                month: "long",
                day: "numeric",
              })}
              aria-pressed={selected}
              aria-disabled={allowed && !allowed(d) ? true : undefined}
              className={[
                "date-day",
                d.slice(0, 7) !== month.slice(0, 7) && "is-outside",
                d === today && "is-today",
                inRange(d) && "is-between",
              ]
                .filter(Boolean)
                .join(" ")}
              onClick={() => pick(d)}
              onFocus={() => setFocus(d)}
            >
              {Number(d.slice(8))}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Start and end times, and a way back to all day. Times are `HH:MM`; end may be empty. */
export function TimeFields({
  start,
  end,
  onChange,
  onAllDay,
}: {
  start: string;
  end: string;
  onChange: (start: string, end: string) => void;
  onAllDay: () => void;
}) {
  return (
    <div className="time-fields">
      <div className="row">
        <TimeInput chip aria-label="Start" value={start} onChange={(v) => onChange(v, end)} />
        <span className="hint">–</span>
        <TimeInput
          chip
          optional
          aria-label="End"
          value={end}
          onChange={(v) => onChange(start, v)}
        />
      </div>
      <div className="row">
        <Button kind="quiet" size="sm" onClick={onAllDay}>
          All day
        </Button>
      </div>
    </div>
  );
}
