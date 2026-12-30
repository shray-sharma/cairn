// An entry's key points being changed (SPEC 4.9e): a field for each, in a list that looks like the
// one that's read. It works like a list in a text editor: Enter splits a point in two, Backspace at
// its start joins it to the one before.
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";

/** The most the server takes. */
const MOST = 50;
const LONGEST = 500;

export function PointsField({
  points,
  onChange,
}: {
  points: string[];
  onChange: (points: string[]) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  /** Where the cursor goes once the points are drawn: first, to the end of the first one. */
  const cursor = useRef<{ point: number; at: number } | null>({ point: 0, at: Infinity });

  const field = (point: number) => list.current?.querySelectorAll("textarea")[point];
  const place = (point: number, at: number) => {
    const el = field(point);
    if (!el) return;
    el.focus();
    const end = Math.min(at, el.value.length);
    el.setSelectionRange(end, end);
  };
  useLayoutEffect(() => {
    if (cursor.current) place(cursor.current.point, cursor.current.at);
    cursor.current = null;
  });

  /** Typed, or pasted: each line is a point. */
  const type = (point: number, el: HTMLTextAreaElement) => {
    const lines = el.value.split("\n");
    if (points.length + lines.length - 1 > MOST) return;
    if (lines.length > 1) {
      const before = el.value.slice(0, el.selectionStart).split("\n");
      cursor.current = { point: point + before.length - 1, at: before.at(-1)!.length };
    }
    onChange(points.toSpliced(point, 1, ...lines));
  };

  /** Makes one of a point and the next. */
  const join = (point: number) => {
    const first = points[point]!;
    cursor.current = { point, at: first.length };
    onChange(points.toSpliced(point, 2, first + points[point + 1]!));
  };

  const press = (e: KeyboardEvent<HTMLTextAreaElement>, point: number) => {
    const el = e.currentTarget;
    const { selectionStart: at, selectionEnd: end, value } = el;
    if (at !== end || e.shiftKey || e.nativeEvent.isComposing) return;
    if (e.key === "Backspace" && at === 0 && point > 0) {
      e.preventDefault();
      join(point - 1);
    } else if (e.key === "Delete" && at === value.length && point < points.length - 1) {
      e.preventDefault();
      join(point);
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      // On to the next point where there's no line in this one to go to.
      requestAnimationFrame(() => {
        if (document.activeElement !== el || el.selectionStart !== at) return;
        if (e.key === "ArrowUp") place(point - 1, Infinity);
        else place(point + 1, 0);
      });
    }
  };

  return (
    <ul ref={list} className="text-input points-field" aria-label="Key points">
      {points.map((point, i) => (
        <li key={i}>
          <textarea
            aria-label={`Key point ${i + 1} of ${points.length}`}
            rows={1}
            value={point}
            maxLength={LONGEST}
            onChange={(e) => type(i, e.currentTarget)}
            onKeyDown={(e) => press(e, i)}
          />
        </li>
      ))}
    </ul>
  );
}
