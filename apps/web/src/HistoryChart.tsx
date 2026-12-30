// History's chart (SPEC 4.12): mood as a line, and one other measure as bars under it, on the same
// days, so the two can be read against each other. A long range has a point per week instead of per
// day. Drawn with Recharts, styled by tokens.
import type { HistoryDay, ImportSource } from "@cairn/shared";
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  type MouseHandlerDataParam,
} from "recharts";
import { durationMs } from "./motion.tsx";
import { shortDate, weekday, weekOf, weekRange } from "./tasks.ts";
import { FaceShape, MOOD_WORDS, levelWord, minutesText, screenTotal } from "./ui.tsx";

export type Measure = "screen" | "basics" | "tasks" | "events";

export const MEASURES: [Measure, string][] = [
  ["screen", "Screen time"],
  ["basics", "Basics"],
  ["tasks", "Tasks done"],
  ["events", "Events"],
];

/** One day, or one week (`weekPoints`), where every number is the average of its days. */
export type ChartPoint = {
  /** The day, or the week's Monday. */
  date: string;
  /** Average of the day's answered moods; null with none. */
  mood: number | null;
  /** The day's lowest and highest mood (a week's lowest and highest day); null with none. */
  moodMin: number | null;
  moodMax: number | null;
  answers: number;
  /** The app the day's moods were imported from ("Daylio"); null for Cairn's own. */
  moodFrom: string | null;
  /** Null where nothing was recorded (no desktop, no calendar snapshot). */
  screen: number | null;
  basics: number;
  /** The basics there were that day (imported goals added); null before basics existed. */
  basicsTotal: number | null;
  /** The app the day's imported goals came from ("Finch"); they count as basics. */
  basicsFrom: string | null;
  tasks: number;
  events: number | null;
};

export const SOURCE_NAMES: Record<ImportSource, string> = { daylio: "Daylio", finch: "Finch" };

/** The names of the apps a day's imports came from, or null with none. */
const fromText = (sources: ImportSource[]) =>
  sources.length ? [...new Set(sources)].map((s) => SOURCE_NAMES[s]).join(", ") : null;

/**
 * Every mood a day holds: answered check-ins, then imported entries. The one place both are read,
 * so no view leaves the imports out.
 */
export function dayMoods(d: HistoryDay): number[] {
  return [...d.checkins, ...d.imported].flatMap((c) => (c.mood === null ? [] : [c.mood]));
}

/**
 * The day's basics, imported goals done included (they were done, so they count in both); null on
 * days before Cairn had basics, where only what was done is known.
 */
export function basicsTotal(d: HistoryDay): number | null {
  return d.basics_total === 0 ? null : d.basics_total + d.imported_done.length;
}

/** "5 of 8 basics", or "4 basics" where the day's total isn't known. */
export function basicsText(done: number, total: number | null): string {
  if (total === null) return `${done} ${done === 1 ? "basic" : "basics"}`;
  return `${done} of ${total} ${total === 1 ? "basic" : "basics"}`;
}

export function chartPoints(days: HistoryDay[]): ChartPoint[] {
  return days.map((d) => {
    const moods = dayMoods(d);
    const none = d.screen_time === null && d.phone_screen_time === null;
    return {
      date: d.logical_date,
      mood: moods.length ? moods.reduce((a, b) => a + b, 0) / moods.length : null,
      moodMin: moods.length ? Math.min(...moods) : null,
      moodMax: moods.length ? Math.max(...moods) : null,
      answers: moods.length,
      moodFrom: fromText(d.imported.flatMap((e) => (e.mood === null ? [] : [e.source]))),
      // PC and phone together.
      screen: none ? null : Math.round(screenTotal(d.screen_time, d.phone_screen_time)),
      basics: d.basics_done.length + d.imported_done.length,
      basicsTotal: basicsTotal(d),
      basicsFrom: fromText(d.imported_done.map((g) => g.source)),
      tasks: d.tasks_done.length,
      events: d.events?.count ?? null,
    };
  });
}

/** More days than this and the chart is by week: a point per day is mostly noise by then. */
export const MAX_DAILY = 45;

const average = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const known = (xs: (number | null)[]) => xs.filter((x) => x !== null);
const oneDecimal = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);

/** Each app once, from the days' own lists. */
const appNames = (names: (string | null)[]) =>
  [...new Set(names.flatMap((n) => n?.split(", ") ?? []))].join(", ") || null;

/**
 * Days as weeks, Monday to Sunday: averages over the days there's something for, so a week that
 * isn't over, or was only partly recorded, still compares with the others.
 */
export function weekPoints(days: ChartPoint[]): ChartPoint[] {
  return [...Map.groupBy(days, (d) => weekOf(d.date))].map(([date, week]) => {
    const moods = known(week.map((d) => d.mood));
    // Days before there were basics have none to average, unless something was imported.
    const withBasics = week.filter((d) => d.basicsTotal !== null || d.basics > 0);
    const screen = average(known(week.map((d) => d.screen)));
    return {
      date,
      mood: average(moods),
      moodMin: moods.length ? Math.min(...moods) : null,
      moodMax: moods.length ? Math.max(...moods) : null,
      answers: week.reduce((sum, d) => sum + d.answers, 0),
      moodFrom: appNames(week.map((d) => d.moodFrom)),
      screen: screen === null ? null : Math.round(screen),
      basics: oneDecimal(average(withBasics.map((d) => d.basics))) ?? 0,
      basicsTotal: oneDecimal(average(known(week.map((d) => d.basicsTotal)))),
      basicsFrom: appNames(week.map((d) => d.basicsFrom)),
      tasks: oneDecimal(average(week.map((d) => d.tasks))) ?? 0,
      events: oneDecimal(average(known(week.map((d) => d.events)))),
    };
  });
}

function measureText(measure: Measure, value: number): string {
  switch (measure) {
    case "screen":
      return minutesText(value);
    case "basics":
      return `${value} ${value === 1 ? "basic" : "basics"}`;
    case "tasks":
      return `${value} ${value === 1 ? "task" : "tasks"}`;
    case "events":
      return `${value} ${value === 1 ? "event" : "events"}`;
  }
}

/**
 * The measure's line in the tip, or null with nothing recorded (no desktop or calendar yet, or
 * before there were basics): the tip leaves it out.
 */
export function measureValue(point: ChartPoint, measure: Measure): string | null {
  if (measure === "basics") {
    const { basics, basicsTotal: total } = point;
    return total === null && basics === 0 ? null : basicsText(basics, total);
  }
  const value = point[measure];
  return value === null ? null : measureText(measure, value);
}

/** Token values for SVG attributes, which can't read CSS variables. */
const token = (name: string) =>
  getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim();

/** A small face on the mood axis instead of a number, in its mood's color: the line's key. */
function FaceTick({
  x = 0,
  y = 0,
  payload,
}: {
  x?: number;
  y?: number;
  payload?: { value: number };
}) {
  const mood = payload?.value ?? 3;
  return (
    <g
      transform={`translate(${x - 16},${y - 8}) scale(0.5)`}
      className="chart-face"
      data-mood={mood}
    >
      <FaceShape mood={mood} small />
    </g>
  );
}

/** Recharts gives the element it's handed the hovered day's `activeIndex`. */
function ChartTip({
  points,
  measure,
  weekly,
  activeIndex,
}: {
  points: ChartPoint[];
  measure: Measure;
  weekly: boolean;
  activeIndex?: number | string;
}) {
  const point = points[Number(activeIndex)];
  if (!point) return null;
  const value = measureValue(point, measure);
  return (
    <div className="chart-tip">
      <span className="chart-tip-date">
        {weekly ? weekRange(point.date) : `${weekday(point.date)} ${shortDate(point.date)}`}
      </span>
      <span>{moodText(point, weekly)}</span>
      {value !== null && (
        <span>
          {[
            weekly ? `${value} a day` : value,
            measure === "basics" && point.basics > 0 && point.basicsFrom,
          ]
            .filter(Boolean)
            .join(" · ")}
        </span>
      )}
    </div>
  );
}

/**
 * "Good · Bad to Great · 3 check-ins": the average's nearest word, then the range if it varied,
 * and the app it was imported from ("Good · Daylio"). A week's range is its days' averages, and
 * says so ("Good · days from Meh to Great · 14 check-ins").
 */
export function moodText(
  p: Pick<ChartPoint, "mood" | "moodMin" | "moodMax" | "answers"> & { moodFrom?: string | null },
  weekly = false,
): string {
  if (p.mood === null) return "No check-ins";
  const parts = [levelWord(MOOD_WORDS, p.mood)];
  if (p.moodMin !== null && p.moodMax !== null) {
    const [low, high] = [levelWord(MOOD_WORDS, p.moodMin), levelWord(MOOD_WORDS, p.moodMax)];
    if (low !== high) parts.push(`${weekly ? "days from " : ""}${low} to ${high}`);
  }
  if (p.answers > 1) parts.push(`${p.answers} check-ins`);
  if (p.moodFrom) parts.push(p.moodFrom);
  return parts.join(" · ");
}

const tick = { fontSize: 12, fill: "currentColor" };

export function HistoryChart({
  points,
  measure,
  onPick,
  compact = false,
  weekly = false,
}: {
  points: ChartPoint[];
  measure: Measure;
  /** A day (or a week, by its Monday) clicked in either chart. */
  onPick: (date: string) => void;
  /** The points are weeks (`weekPoints`). */
  weekly?: boolean;
  /** The Plan view's past week: shorter, each day labeled by its weekday. */
  compact?: boolean;
}) {
  const accent = token("accent");
  const grid = token("divider");
  const bar = token("border-strong");
  const barActive = token("text-subtle");
  const animation = durationMs("slow");
  const every = compact ? 1 : Math.max(1, Math.round(points.length / 8));
  const syncId = compact ? "week" : "history";
  const click = (state: MouseHandlerDataParam) => {
    const point = points[Number(state.activeIndex)];
    if (point) onPick(point.date);
  };
  // The two charts are synced, so hovering either shows the day in both. The tip itself is drawn
  // by the mood chart only; the bars get the cursor and highlight, or the tip shows twice.
  const tooltip = (tip: boolean) => (
    <Tooltip
      cursor={{ stroke: grid, strokeWidth: 1, fill: "transparent" }}
      isAnimationActive={false}
      content={tip ? <ChartTip points={points} measure={measure} weekly={weekly} /> : () => null}
    />
  );
  const xAxis = (hide: boolean) => (
    <XAxis
      dataKey="date"
      // Each day gets a slot in both charts, so its dot sits over its bar and label. By default the
      // line would run edge to edge instead.
      scale="band"
      hide={hide}
      tick={tick}
      tickLine={false}
      axisLine={false}
      interval={every - 1}
      tickFormatter={(d: string) => (compact ? weekday(d) : shortDate(d))}
    />
  );

  return (
    <div className="history-chart">
      <ResponsiveContainer width="100%" height={compact ? 96 : 168}>
        <ComposedChart
          data={points.map((p, i) => {
            // The band: the day's lowest to highest mood, faint behind the line. A day with none
            // either side has no neighbor to draw it to, so its range is a short bar instead.
            const range = p.moodMin === null || p.moodMax === null ? null : [p.moodMin, p.moodMax];
            const alone = !points[i - 1]?.answers && !points[i + 1]?.answers;
            return { ...p, band: range, alone: alone ? range : null };
          })}
          syncId={syncId}
          margin={{ top: 10, right: 8, bottom: 10, left: 0 }}
          onClick={click}
        >
          <CartesianGrid vertical={false} stroke={grid} />
          {xAxis(true)}
          <YAxis
            domain={[1, 5]}
            ticks={[1, 3, 5]}
            interval={0}
            width={28}
            tickLine={false}
            axisLine={false}
            tick={<FaceTick />}
          />
          {tooltip(true)}
          <Area
            type="monotone"
            dataKey="band"
            stroke="none"
            fill={accent}
            fillOpacity={0.14}
            activeDot={false}
            isAnimationActive={false}
          />
          <Bar
            dataKey="alone"
            fill={accent}
            fillOpacity={0.14}
            radius={3}
            maxBarSize={14}
            activeBar={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="mood"
            stroke={accent}
            strokeWidth={2}
            dot={{ r: 2.5, fill: accent, strokeWidth: 0 }}
            activeDot={{ r: 4, fill: accent, strokeWidth: 0 }}
            animationDuration={animation}
            animationEasing="ease-out"
            isAnimationActive={animation > 0}
          />
        </ComposedChart>
      </ResponsiveContainer>
      <ResponsiveContainer width="100%" height={compact ? 48 : 88}>
        <BarChart
          data={points}
          syncId={syncId}
          margin={{ top: 4, right: 8, bottom: 0, left: 0 }}
          onClick={click}
        >
          {xAxis(false)}
          {/* Same width as the mood axis, so the days line up. */}
          <YAxis width={28} tick={false} tickLine={false} axisLine={false} />
          {tooltip(false)}
          <Bar
            dataKey={measure}
            fill={bar}
            radius={[3, 3, 0, 0]}
            maxBarSize={14}
            activeBar={{ fill: barActive }}
            animationDuration={animation}
            animationEasing="ease-out"
            isAnimationActive={animation > 0}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
