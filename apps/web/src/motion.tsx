// Shared motion pieces (docs/design-system/motion.md). Timing lives in styles.css as tokens, so
// reduce-motion (durations of 0) applies everywhere; these only manage when classes change.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/** Reads a duration token in ms (0 under reduce-motion). */
export function durationMs(name: "fast" | "base" | "slow"): number {
  const value = getComputedStyle(document.documentElement).getPropertyValue(`--duration-${name}`);
  const ms = Number.parseFloat(value);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Pattern 4, open and close: the height runs between 0 and its natural size and the content fades.
 * The content mounts when opening and unmounts once closed.
 */
export function Collapse({
  open,
  children,
  className,
}: {
  open: boolean;
  children: ReactNode;
  className?: string;
}) {
  // Nothing here is set while rendering: under StrictMode's double render an update made during
  // render could be lost (opened, but the content never mounted). What follows `open` at once is
  // derived; what waits for a frame or the animation is set from a callback.
  /** Still on screen: true from the first frame after opening until a close has finished. */
  const [present, setPresent] = useState(open);
  /** Open has been applied, a frame after mounting, so the height has a 0 to run from. */
  const [shown, setShown] = useState(open);
  /** The opening animation has finished: overflow is let out. */
  const [settled, setSettled] = useState(open);

  useEffect(() => {
    if (open) {
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          setPresent(true);
          setShown(true);
        });
      });
      const done = setTimeout(() => setSettled(true), durationMs("slow"));
      return () => {
        cancelAnimationFrame(frame);
        clearTimeout(done);
      };
    }
    const done = setTimeout(() => {
      setPresent(false);
      setShown(false);
      setSettled(false);
    }, durationMs("slow"));
    return () => clearTimeout(done);
  }, [open]);

  const mounted = open || present;
  const isOpen = open && shown;
  const isSettled = isOpen && settled;
  if (!mounted) return null;
  return (
    <div
      className={["collapse", isOpen && "is-open", isSettled && "is-settled", className]
        .filter(Boolean)
        .join(" ")}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
    >
      {children}
    </div>
  );
}

/**
 * Pattern 3, leave: `leave(id, then)` marks the row leaving (give it `leavingClass(id)`), then
 * runs `then`, the data change, once the row has faded and closed its gap. The row stays hidden
 * until `restore(id)`.
 */
export function useLeaving() {
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set());
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  useEffect(() => {
    const pending = timers.current;
    return () => {
      for (const t of pending) clearTimeout(t);
    };
  }, []);

  const leave = useCallback((id: string, then: () => void) => {
    setLeaving((prev) => new Set(prev).add(id));
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      // The row stays marked until it's gone from the data (a reload may take a moment).
      then();
    }, durationMs("slow"));
    timers.current.add(timer);
  }, []);

  /** Shows a row again, e.g. after Undo. */
  const restore = useCallback((id: string) => {
    setLeaving((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  /** Classes for a row that can leave: `leaves`, plus `is-leaving` while it goes. */
  const leavingClass = useCallback(
    (id: string) => (leaving.has(id) ? "leaves is-leaving" : "leaves"),
    [leaving],
  );

  return { leave, restore, leavingClass, isLeaving: (id: string) => leaving.has(id) };
}

/**
 * Pattern 6, reorder: give the list the returned ref and each row `data-slide={its key}`; after
 * each render, a row whose place in the list changed slides from where it was to where it is.
 * Layout positions (offsetTop, from the list's top) are compared, so a slide still running doesn't
 * throw off the next one, and something above the list changing height doesn't move its rows.
 */
export function useSlide<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const tops = useRef(new Map<string, number>());
  // Every render: cheap for a short list, and only rows that moved animate.
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const ms = durationMs("slow");
    const easing =
      getComputedStyle(document.documentElement).getPropertyValue("--ease-out").trim() ||
      "ease-out";
    const next = new Map<string, number>();
    for (const row of list.querySelectorAll<HTMLElement>(":scope > [data-slide]")) {
      const id = row.dataset.slide ?? "";
      const top = row.offsetParent === list ? row.offsetTop : row.offsetTop - list.offsetTop;
      next.set(id, top);
      const before = tops.current.get(id);
      if (ms > 0 && before !== undefined && before !== top) {
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], {
          duration: ms,
          easing,
        });
      }
    }
    tops.current = next;
  });
  return ref;
}
