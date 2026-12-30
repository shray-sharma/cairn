// How a task repeats (SPEC 4.2b), picked in a popover: a ⋯ menu's Repeat and capture's value line.
// A shared component like pickers.tsx; the date rules are the shared ones.
import { firstRepeat, type TaskRepeat } from "@cairn/shared";
import { useState } from "react";
import { dayLabel } from "./capture.ts";
import { DatePicker } from "./pickers.tsx";
import { dateOf, ordinal } from "./tasks.ts";
import { Button, Select, usePopover, ValueButton } from "./ui.tsx";

type Unit = TaskRepeat["unit"];

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const UNIT_NAMES: Record<Unit, string> = { day: "Day", week: "Week", month: "Month" };
const MONTH_DAYS = Array.from(
  { length: 31 },
  (_, i) => [i + 1, i === 30 ? "The last day" : `The ${ordinal(i + 1)}`] as const,
);

type Draft = {
  afterDone: boolean;
  every: number;
  unit: Unit;
  weekdays: number[];
  monthDay: number;
};

function draftOf(repeat: TaskRepeat | null, day: string): Draft {
  return {
    afterDone: repeat?.after_done ?? false,
    every: repeat?.every ?? 1,
    unit: repeat?.unit ?? "week",
    weekdays: repeat?.weekdays.length ? repeat.weekdays : [dateOf(day).getDay()],
    monthDay: repeat?.month_day ?? dateOf(day).getDate(),
  };
}

function ruleOf(d: Draft, from: string): TaskRepeat {
  const certain = !d.afterDone;
  return {
    after_done: d.afterDone,
    every: d.every,
    unit: d.unit,
    weekdays: certain && d.unit === "week" ? d.weekdays.toSorted((a, b) => a - b) : [],
    month_day: certain && d.unit === "month" ? d.monthDay : null,
    from: certain ? from : null,
  };
}

/** Whether two rules fall on the same days, however often. */
const sameDays = (a: TaskRepeat, b: TaskRepeat) =>
  a.after_done === b.after_done &&
  a.unit === b.unit &&
  a.weekdays.join() === b.weekdays.join() &&
  a.month_day === b.month_day;

/** The next day of a rule that hasn't been given one by hand. */
function nextTime(d: Draft, repeat: TaskRepeat | null, date: string | null, today: string): string {
  const own = date !== null && date >= today ? date : null;
  const rule = ruleOf(d, today);
  if (d.afterDone) return own ?? today;
  // The same days as before: from the task's own day, in the rhythm it has.
  if (repeat?.from && sameDays(rule, repeat)) {
    return firstRepeat({ ...rule, from: repeat.from }, own ?? today);
  }
  // New days: the first of them, from today (a planned task that didn't repeat: from its day).
  const base = repeat ? today : (own ?? today);
  return firstRepeat({ ...rule, every: 1, from: base }, base);
}

/** − n + */
function Stepper({
  value,
  max,
  onChange,
}: {
  value: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <span className="stepper">
      <button
        type="button"
        aria-label="Less"
        aria-disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
      >
        −
      </button>
      <output aria-label="Number">{value}</output>
      <button
        type="button"
        aria-label="More"
        aria-disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
      >
        +
      </button>
    </span>
  );
}

export function RepeatPicker({
  repeat,
  date,
  today,
  onSet,
}: {
  /** How it repeats now; null: it doesn't. */
  repeat: TaskRepeat | null;
  /** The task's day. */
  date: string | null;
  today: string;
  /** Set (the rule and its next day), or Don't repeat (both null). */
  onSet: (repeat: TaskRepeat | null, date: string | null) => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(repeat, date && date > today ? date : today));
  /** A next day picked in the calendar; a change of days drops it. */
  const [chosen, setChosen] = useState<string | null>(null);
  const next = chosen ?? nextTime(draft, repeat, date, today);
  const { afterDone, every, unit, weekdays, monthDay } = draft;

  const change = (changes: Partial<Draft>) => {
    setDraft({ ...draft, ...changes });
    if (Object.keys(changes).some((key) => key !== "every")) setChosen(null);
  };
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('.date-day[tabindex="0"]')?.focus(),
  });
  const allowed = (day: string) =>
    day >= today && (afterDone || firstRepeat({ ...ruleOf(draft, day), every: 1 }, day) === day);
  const units: Unit[] = afterDone ? ["day", "week", "month"] : ["week", "month"];

  return (
    <div className="repeat">
      <span className="segmented repeat-modes" role="group" aria-label="Repeat">
        <Button
          kind="secondary"
          size="sm"
          aria-pressed={!afterDone}
          onClick={() =>
            afterDone &&
            change({
              afterDone: false,
              every: Math.min(every, 12),
              unit: unit === "day" ? "week" : unit,
            })
          }
        >
          On certain days
        </Button>
        <Button
          kind="secondary"
          size="sm"
          aria-pressed={afterDone}
          onClick={() => !afterDone && change({ afterDone: true })}
        >
          After it's done
        </Button>
      </span>

      <span className="overline">{afterDone ? "Again after" : "Every"}</span>
      <div className="repeat-every">
        <Stepper value={every} max={afterDone ? 99 : 12} onChange={(n) => change({ every: n })} />
        <span className="segmented" role="group" aria-label="Unit">
          {units.map((u) => (
            <Button
              key={u}
              kind="secondary"
              size="sm"
              aria-pressed={unit === u}
              onClick={() => unit !== u && change({ unit: u })}
            >
              {every === 1 ? UNIT_NAMES[u] : `${UNIT_NAMES[u]}s`}
            </Button>
          ))}
        </span>
      </div>

      {!afterDone && (
        <>
          <span className="overline">On</span>
          {unit === "week" ? (
            <div className="weekdays" role="group" aria-label="On">
              {DAYS.map((name, i) => {
                const on = weekdays.includes(i);
                return (
                  <button
                    key={name}
                    type="button"
                    aria-label={name}
                    aria-pressed={on}
                    onClick={() => {
                      // At least one day stays chosen.
                      if (on && weekdays.length === 1) return;
                      change({
                        weekdays: on ? weekdays.filter((d) => d !== i) : [...weekdays, i],
                      });
                    }}
                  >
                    {name[0]}
                  </button>
                );
              })}
            </div>
          ) : (
            <Select
              aria-label="On"
              value={monthDay}
              options={MONTH_DAYS}
              onChange={(d) => change({ monthDay: d })}
            />
          )}
        </>
      )}

      <div className="repeat-next">
        <span className="hint">Next time</span>
        <ValueButton
          {...pop.anchorProps}
          aria-haspopup="dialog"
          label={dayLabel(next)}
          onClick={pop.toggle}
        />
        <div {...pop.panelProps} role="dialog" aria-label="Next time" className="menu picker">
          {pop.open && (
            <DatePicker
              value={next}
              today={today}
              allowed={allowed}
              onPick={(day) => {
                setChosen(day);
                pop.close();
              }}
            />
          )}
        </div>
      </div>

      <div className="row row-end">
        {repeat && (
          <Button kind="quiet" size="sm" onClick={() => onSet(null, null)}>
            Don't repeat
          </Button>
        )}
        <Button size="sm" onClick={() => onSet(ruleOf(draft, next), next)}>
          Set
        </Button>
      </div>
    </div>
  );
}
