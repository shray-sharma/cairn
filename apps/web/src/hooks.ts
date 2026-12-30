import { useCallback, useEffect, useRef, useState, type DragEvent } from "react";
import { ApiError } from "./api.ts";
import {
  announceDataChanged,
  getAutostart,
  onDataChanged,
  scheduleChanged,
  setAutostart,
} from "./desktop.ts";
import { loadPairing, onPairingChanged, type Pairing } from "./pairing.ts";
import { TASK_DRAG_TYPE } from "./tasks.ts";

const REFRESH_MS = 60_000;
/** Calls `load` now, every minute, on focus, and when another window or device changed data. */
export function useRefresh(load: () => void) {
  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    window.addEventListener("focus", load);
    const unsubscribe = onDataChanged(load);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", load);
      unsubscribe();
    };
  }, [load]);
}

/** How often it tries again while the server can't be reached. */
const AWAY_MS = 3_000;

/** Whether the server couldn't be reached at all. */
export const isAway = (err: unknown) => err instanceof ApiError && err.status === 0;

/** Runs `load` every 3 s while the server can't be reached. */
export function useRetry(away: boolean, load: () => void) {
  useEffect(() => {
    if (!away) return;
    const timer = setInterval(load, AWAY_MS);
    return () => clearInterval(timer);
  }, [away, load]);
}

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** This PC's pairing, as it changes: null when there's none, undefined while it's looked up. */
export function usePairing() {
  const [pairing, setPairing] = useState<Pairing | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      loadPairing().then(
        (found) => {
          setPairing(found);
          setError(null);
        },
        (err: unknown) => {
          setPairing(null);
          setError(`Couldn't read the saved pairing: ${describe(err)}`);
        },
      );
    };
    load();
    return onPairingChanged(load);
  }, []);
  return { pairing, error };
}

/**
 * Something kept on the server that's changed here (Settings): `value` is null until it's loaded.
 * A change shows at once, and they're sent one after another, so the last answer has them all. One
 * that fails goes back to how it was. `load` must stay the same function from render to render.
 */
export function useSaved<T>(pairing: Pairing, load: (p: Pairing) => Promise<T>) {
  const [saved, setSaved] = useState<T | null>(null);
  const [waiting, setWaiting] = useState<((value: T) => T)[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const queue = useRef(Promise.resolve());
  /** Goes up as a change is made and as it's answered: a value asked for before then is old. */
  const edits = useRef(0);

  /** Settles once it's answered, or failed. */
  const reload = useCallback(() => {
    const asked = edits.current;
    return load(pairing).then(
      (value) => {
        if (asked === edits.current) setSaved(() => value);
      },
      (err: unknown) => setLoadError(`Couldn't load: ${describe(err)}`),
    );
  }, [pairing, load]);
  const refresh = useCallback(() => void reload(), [reload]);
  useRefresh(refresh);

  /**
   * `show` is what the change does to the value; `send` sends it, and gives what the server says.
   * `failed` starts the error if that doesn't work.
   */
  const change = (
    show: (value: T) => T,
    send: () => Promise<(saved: T) => T>,
    failed = "Couldn't save",
  ) => {
    edits.current++;
    setWaiting((list) => [...list, show]);
    queue.current = queue.current.then(async () => {
      try {
        const answer = await send();
        setSaved((value) => (value === null ? value : answer(value)));
        setError(null);
        void scheduleChanged();
        void announceDataChanged();
      } catch (err) {
        setError(`${failed}: ${describe(err)}`);
      }
      edits.current++;
      setWaiting((list) => list.slice(1));
    });
  };

  /** Shows what the server said to something that was sent without `change`. */
  const answered = (answer: (saved: T) => T) => {
    edits.current++;
    setSaved((value) => (value === null ? value : answer(value)));
    void announceDataChanged();
  };

  const actions = { change, answered, refresh, reload };
  if (saved === null) return { value: null, error: loadError, ...actions } as const;
  const value = waiting.reduce<T>((v, show) => show(v), saved);
  return { value, error, ...actions } as const;
}

/** Whether Cairn starts with Windows (null until it's known), and `set`, which saves at once. */
export function useAutostart() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getAutostart().then(setEnabled, (err: unknown) => setError(describe(err)));
  }, []);
  const set = (next: boolean) => {
    setAutostart(next).then(
      () => {
        setEnabled(next);
        setError(null);
      },
      (err: unknown) => setError(describe(err)),
    );
  };
  return { enabled, set, error };
}

/** The PC's Hide work setting; the old Glance-only key, so the choice carries over. */
const HIDE_WORK_KEY = "cairn.glance.busy";
const readHideWork = () => localStorage.getItem(HIDE_WORK_KEY) === "hidden";

/**
 * Hide work: leaves out work calendars' events. One setting for the main window and Glance: a change
 * in either reaches the other.
 */
export function useHideWork(): [hidden: boolean, toggle: () => void] {
  const [hidden, setHidden] = useState(readHideWork);
  useEffect(() => onDataChanged(() => setHidden(readHideWork())), []);
  const toggle = () => {
    localStorage.setItem(HIDE_WORK_KEY, hidden ? "shown" : "hidden");
    setHidden(!hidden);
    void announceDataChanged();
  };
  return [hidden, toggle];
}

/** Whether a section is folded open, remembered on this PC under `key`. */
export function useFold(key: string, initial: boolean): [open: boolean, set: (v: boolean) => void] {
  const [open, setOpen] = useState(() => {
    const saved = localStorage.getItem(key);
    return saved === null ? initial : saved === "open";
  });
  const set = (next: boolean) => {
    setOpen(next);
    localStorage.setItem(key, next ? "open" : "closed");
  };
  return [open, set];
}

/**
 * The task being dragged. Kept here rather than read back from `dataTransfer`: WebView2 doesn't
 * reliably expose custom data types to dragover and drop, so drops never matched.
 */
let dragging: string | null = null;

export function startDrag(e: DragEvent, id: string) {
  dragging = id;
  e.dataTransfer.setData(TASK_DRAG_TYPE, id);
  e.dataTransfer.setData("text/plain", id);
  e.dataTransfer.effectAllowed = "move";
  e.currentTarget.addEventListener(
    "dragend",
    () => {
      dragging = null;
    },
    { once: true },
  );
}

/** Accepts task drops only; highlights while one is over it. */
export function useDropZone(onDrop: (id: string, e: DragEvent) => void) {
  const [over, setOver] = useState(false);
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!dragging) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        setOver(true);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        setOver(false);
        const id = dragging;
        dragging = null;
        if (!id) return;
        e.preventDefault();
        onDrop(id, e);
      },
    },
  };
}
