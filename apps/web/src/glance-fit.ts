// How the Glance window shares its height (SPEC 4.9). The backlog is the one list that keeps growing,
// so it gives way: it shows the tasks that fit, and the agenda always has room for the next events.
import { useLayoutEffect, useState, type RefObject } from "react";

/** Shown even in a window too short for them, which then scrolls. */
const MIN_TASKS = 3;
const MIN_EVENTS = 3;

export interface Fit {
  /** The first this many tasks of the backlog fit. */
  tasks: number;
  /** Tasks left out. One that was just put there or is being changed stays, wherever it is. */
  hidden: number;
  /** Days of the agenda shown, the first of them with only `events` of its events. */
  days: number;
  events: number;
}

const ALL: Fit = { tasks: Infinity, hidden: 0, days: Infinity, events: Infinity };

/** The height of these one under the other. */
const stacked = (sizes: number[], gap: number) =>
  sizes.reduce((sum, size) => sum + size, 0) + gap * Math.max(0, sizes.length - 1);

/** The rows that fit, with a line under them ("Show 10 more") when it isn't all of them. */
export function fitTasks(
  rows: { height: number; kept: boolean }[],
  gap: number,
  room: number,
  line: number,
): { tasks: number; hidden: number; height: number } {
  const heights = rows.map((r) => r.height);
  const all = stacked(heights, gap);
  if (all <= room) return { tasks: rows.length, hidden: 0, height: all };
  const first = (n: number) => rows.filter((r, i) => i < n || r.kept);
  const height = (n: number) =>
    stacked(
      first(n).map((r) => r.height),
      gap,
    ) + line;
  let tasks = Math.min(MIN_TASKS, rows.length);
  while (tasks < rows.length && height(tasks + 1) <= room) tasks += 1;
  const hidden = rows.length - first(tasks).length;
  return { tasks, hidden, height: hidden > 0 ? height(tasks) : all };
}

/**
 * The days that fit whole. If even the first doesn't, as many of its events as do, with a line under
 * them ("3 more today").
 */
export function fitAgenda(
  days: { date: number; events: number[] }[],
  gap: { day: number; event: number },
  room: number,
  line: number,
): { days: number; events: number; height: number } {
  const [first] = days;
  if (!first) return { days: 0, events: 0, height: 0 };
  const size = (day: { date: number; events: number[] }) =>
    Math.max(day.date, stacked(day.events, gap.event));
  let height = size(first);
  if (height > room) {
    const part = (n: number) => size({ ...first, events: [...first.events.slice(0, n), line] });
    let events = Math.min(MIN_EVENTS, first.events.length);
    while (events < first.events.length && part(events + 1) <= room) events += 1;
    const whole = events === first.events.length;
    return { days: 1, events, height: whole ? height : part(events) };
  }
  let shown = 1;
  for (const day of days.slice(1)) {
    const next = height + gap.day + size(day);
    if (next > room) break;
    height = next;
    shown += 1;
  }
  return { days: shown, events: first.events.length, height };
}

const heightOf = (el: Element) => el.getBoundingClientRect().height;
const px = (el: Element, name: string) =>
  Number.parseFloat(getComputedStyle(el).getPropertyValue(name)) || 0;

/**
 * Every row and event stays laid out, those left out too (.is-left-out in styles.css), so what this
 * measures doesn't change with what it decides.
 */
function measure(body: HTMLElement, expanded: boolean): Fit {
  const line = px(body, "--size-control-sm");
  const sections = [...body.children];
  const agenda = body.querySelector(".glance-agenda");
  const list = body.querySelector(".collapse:not([aria-hidden]) .backlog-list");
  const fold = body.querySelector(".glance-backlog > .collapse");

  // What's left for the backlog's rows and the agenda, once everything else has its height.
  let room =
    body.clientHeight -
    px(body, "padding-top") -
    px(body, "padding-bottom") -
    px(body, "row-gap") * (sections.length - 1);
  for (const section of sections) if (section !== agenda) room -= heightOf(section);
  if (fold) room += heightOf(fold);

  const events = agenda?.querySelector(".agenda");
  const days = [...(events?.children ?? [])].map((day) => ({
    date: heightOf(day.querySelector(".agenda-date") ?? day),
    events: [...day.querySelectorAll(".agenda-event")].map(heightOf),
  }));
  const gap = {
    day: events ? px(events, "row-gap") : 0,
    event: px(events?.querySelector(".agenda-events") ?? body, "row-gap"),
  };
  if (agenda && events) {
    room -= events.getBoundingClientRect().top - agenda.getBoundingClientRect().top;
  }

  let tasks = { tasks: Infinity, hidden: 0, height: 0 };
  if (list) {
    const rows = [...list.children].map((row) => ({
      height: heightOf(row),
      kept: row.matches(".is-kept, .is-editing, :has(:popover-open)"),
    }));
    const least = fitAgenda(days, gap, 0, line).height;
    tasks = fitTasks(rows, px(list, "row-gap"), room - least, line);
    room -= expanded && tasks.hidden > 0 ? heightOf(list) + line : tasks.height;
  }
  const { days: shown, events: ofFirst } = fitAgenda(days, gap, room, line);
  return { tasks: tasks.tasks, hidden: tasks.hidden, days: shown, events: ofFirst };
}

/** What fits in the window now. `expanded`: the whole backlog was asked for. */
export function useGlanceFit(body: RefObject<HTMLElement | null>, expanded: boolean): Fit {
  const [fit, setFit] = useState(ALL);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const update = () =>
      setFit((old) => {
        const now = measure(el, expanded);
        const same = (Object.keys(now) as (keyof Fit)[]).every((key) => now[key] === old[key]);
        return same ? old : now;
      });
    const resize = new ResizeObserver(update);
    const watch = () => {
      resize.disconnect();
      for (const watched of [el, ...el.children]) resize.observe(watched);
    };
    const content = new MutationObserver(() => {
      watch();
      update();
    });
    content.observe(el, { childList: true, subtree: true, characterData: true });
    watch();
    update();
    return () => {
      resize.disconnect();
      content.disconnect();
    };
  }, [body, expanded]);
  return fit;
}
