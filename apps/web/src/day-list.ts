// History's day list (SPEC 4.12): days by week, newest first, with what's empty folded away.
import type { HistoryDay } from "@cairn/shared";
import { addDays, weekOf } from "./tasks.ts";

type Empty = { kind: "empty"; first: string; last: string };
type Row = { kind: "day"; day: HistoryDay } | Empty;

/** A week's days, or a long stretch with nothing recorded between two of them. */
export type Block =
  | { kind: "week"; monday: string; rows: Row[] }
  | { kind: "gap"; first: string; last: string };

function isEmpty(d: HistoryDay): boolean {
  return (
    d.checkins.length === 0 &&
    d.basics_done.length === 0 &&
    d.tasks_done.length === 0 &&
    d.screen_time === null &&
    d.phone_screen_time === null &&
    d.games.length === 0 &&
    d.notes.length === 0 &&
    d.imported.length === 0 &&
    d.imported_done.length === 0 &&
    d.journal.length === 0
  );
}

/** Whether the days hold a whole week, Monday to Sunday. */
function holdsWeek(first: string, last: string): boolean {
  const monday = weekOf(addDays(first, 6));
  return addDays(monday, 6) <= last;
}

/** Days as rows, newest first: each run of days with nothing recorded is one. Today always shows. */
function runs(days: HistoryDay[], today: string): Row[] {
  const out: Row[] = [];
  for (const day of days.toReversed()) {
    const date = day.logical_date;
    const prev = out.at(-1);
    if (!isEmpty(day) || date === today) out.push({ kind: "day", day });
    else if (prev?.kind === "empty") prev.first = date;
    else out.push({ kind: "empty", first: date, last: date });
  }
  return out;
}

/** A run split where weeks start, newest first, so each week holds its own empty days. */
function splitByWeek(run: Empty): Empty[] {
  const out: Empty[] = [];
  for (let last = run.last; last >= run.first; last = addDays(weekOf(last), -1)) {
    const monday = weekOf(last);
    out.push({ kind: "empty", first: monday < run.first ? run.first : monday, last });
  }
  return out;
}

/**
 * Weeks, newest first. An empty stretch with a whole week in it is one gap, the days at its ends
 * included, instead of a block per week; a shorter one is a row in its week. With nothing recorded
 * before today it's only today: Cairn may be new, and the days before it say nothing.
 */
export function dayList(days: HistoryDay[], today: string): Block[] {
  const isNew = days.every((d) => isEmpty(d) || d.logical_date === today);
  const blocks: Block[] = [];
  const add = (row: Row) => {
    const monday = weekOf(row.kind === "day" ? row.day.logical_date : row.last);
    const block = blocks.at(-1);
    if (block?.kind === "week" && block.monday === monday) block.rows.push(row);
    else blocks.push({ kind: "week", monday, rows: [row] });
  };
  for (const run of runs(isNew ? days.slice(-1) : days, today)) {
    if (run.kind === "day") add(run);
    else if (holdsWeek(run.first, run.last)) blocks.push({ ...run, kind: "gap" });
    else splitByWeek(run).forEach(add);
  }
  return blocks;
}
