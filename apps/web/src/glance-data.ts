// Data for the Glance window and the tray panel: today from the server, and what only the desktop
// knows (a break, screen time, a pause), refreshed whenever another window or device changes
// something, and every 30 s.
import type { CalendarDay, Task, TaskRepeat, TodayResponse } from "@cairn/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { getDays, getToday, putPicks, putTask } from "./api.ts";
import {
  announceDataChanged,
  glanceState,
  logBasic,
  onCheckinChanged,
  onDataChanged,
  scheduleChanged,
  type GlanceState,
} from "./desktop.ts";
import { isAway, useRetry } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { saveRepeat, skipOnce } from "./repeat-save.ts";
import { newTask, picksChange, toInput } from "./tasks.ts";

const POLL_MS = 30_000;
/** The Agenda's events: two weeks, as on the phone widget; Glance shows the days that fit. */
const AGENDA_DAYS = 14;
const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Told what a change was to, once it's saved or has failed. */
type Saves = { saved: (what: string) => void; notSaved: (what: string) => void };

export function useGlance(pairing: Pairing | null, { saved, notSaved }: Saves) {
  const [today, setToday] = useState<TodayResponse | null>(null);
  const [days, setDays] = useState<CalendarDay[] | null>(null);
  const [state, setState] = useState<GlanceState | null>(null);
  const [doneBasics, setDoneBasics] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  /** The server can't be reached. */
  const [away, setAway] = useState(false);
  /** Once there's a copy it stays up, whatever a later load says. */
  const loaded = useRef(false);

  const load = useCallback(() => {
    void glanceState().then(setState, () => undefined);
    if (!pairing) return;
    getToday(pairing).then(
      (d) => {
        loaded.current = true;
        setToday(d);
        setDoneBasics(new Set(d.done_basic_ids));
        setError(null);
        setAway(false);
      },
      (err: unknown) => {
        setAway(isAway(err));
        setError(loaded.current || isAway(err) ? null : `Couldn't load: ${describe(err)}`);
      },
    );
    getDays(pairing, undefined, AGENDA_DAYS).then(
      (d) => setDays(d.days),
      () => undefined,
    );
  }, [pairing]);

  useRetry(away, load);

  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    window.addEventListener("focus", load);
    const offData = onDataChanged(load);
    const offCheckin = onCheckinChanged(load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
      offData();
      offCheckin();
    };
  }, [load]);

  const pickIds = today?.picks.map((t) => t.id) ?? [];

  const changed = () => {
    load();
    void announceDataChanged();
    // The tray's tooltip counts open picks.
    void scheduleChanged();
  };

  /** Whether it was saved. If it wasn't, `what` was changed is named. */
  const save = (what: string, work: Promise<unknown>): Promise<boolean> =>
    work.then(
      () => {
        saved(what);
        changed();
        return true;
      },
      (err: unknown) => {
        notSaved(what);
        if (isAway(err)) setAway(true);
        // The server said no: what's shown may be out of date.
        else load();
        return false;
      },
    );

  const change = (t: Task, changes: Parameters<typeof toInput>[1]) => {
    if (pairing) void save(t.title, putTask(pairing, t.id, toInput(t, changes)));
  };

  const done = (t: Task, isDone: boolean) => change(t, { status: isDone ? "done" : "open" });
  const edit = (t: Task, title: string, description: string | null) =>
    change(t, { title, description });

  /** Today's picks, in order (a drag in Glance: reorder, pick, or back to the backlog). */
  const setPicks = (ids: string[]) => {
    if (!pairing || !today) return;
    const what = picksChange([...today.picks, ...today.backlog], pickIds, ids);
    void save(what, putPicks(pairing, today.logical_date, ids));
  };

  const star = (t: Task, starred: boolean) => change(t, { starred });
  /** Move to Goals (status someday). */
  const toGoals = (t: Task) => change(t, { status: "someday" });
  /** A goal back to the backlog. */
  const fromGoals = (t: Task) => change(t, { status: "open" });

  const repeat = (t: Task, rule: TaskRepeat | null, date: string | null) => {
    if (pairing) void save(t.title, saveRepeat(pairing, t, rule, date));
  };
  /** Skip this time. `skipped` gets the Undo once it's done. */
  const skip = (t: Task, skipped: (undo: () => void) => void) => {
    if (!pairing) return;
    void save(
      t.title,
      skipOnce(pairing, t).then((undo) => {
        skipped(() => void save(t.title, undo()));
      }),
    );
  };

  const pick = (t: Task) => setPicks([...pickIds, t.id]);
  const unpick = (t: Task) => setPicks(pickIds.filter((id) => id !== t.id));

  /**
   * Delete: the task leaves every list (status dropped). Returns its Undo, which brings it back
   * where it was, a pick included.
   */
  const remove = (t: Task): (() => void) => {
    if (!pairing || !today) return () => undefined;
    const date = today.logical_date;
    const picks = pickIds;
    change(t, { status: "dropped" });
    return () =>
      void save(
        t.title,
        putTask(pairing, t.id, toInput(t, { status: t.status })).then(() =>
          picks.includes(t.id) ? putPicks(pairing, date, picks) : undefined,
        ),
      );
  };

  /** A new task in the backlog. Whether it was saved. */
  const add = (title: string, id: string) =>
    pairing ? save(title, putTask(pairing, id, newTask(title))) : Promise.resolve(false);

  const toggleBasic = (basicId: string, on: boolean) => {
    if (!today) return;
    const show = (isDone: boolean) =>
      setDoneBasics((prev) => {
        const next = new Set(prev);
        if (isDone) next.add(basicId);
        else next.delete(basicId);
        return next;
      });
    show(on);
    logBasic(basicId, {
      logical_date: today.logical_date,
      done: on,
      at: new Date().toISOString(),
    }).catch(() => {
      show(!on);
      notSaved(today.basics.find((b) => b.id === basicId)?.label ?? "Basics");
    });
  };

  return {
    today,
    days,
    state,
    doneBasics,
    error,
    away,
    done,
    edit,
    add,
    setPicks,
    star,
    toGoals,
    fromGoals,
    repeat,
    skip,
    pick,
    unpick,
    remove,
    toggleBasic,
    reload: load,
  };
}
