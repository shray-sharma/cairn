// The two global shortcuts, capture and Glance: what the shell has them as, and changing one.
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  getShortcuts,
  onShortcutsChanged,
  recordShortcut,
  setShortcut,
  type ShortcutName,
  type Shortcuts,
} from "./desktop.ts";
import { useExtras } from "./server-info.ts";
import { readShortcut } from "./shortcut-keys.ts";
import { Button } from "./ui.tsx";

/** How long it waits for the keys. */
const WAIT_MS = 30_000;

const NAMES: Record<ShortcutName, string> = { capture: "Capture", glance: "Glance" };
const INVALID = "Use two of Ctrl, Alt and Shift with a key";
const WAITING = "Press the keys";

/** Null until they're loaded. */
export function useShortcuts(): Shortcuts | null {
  const [shortcuts, setShortcuts] = useState<Shortcuts | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => {
      getShortcuts().then(
        (found) => live && setShortcuts(found),
        () => undefined,
      );
    };
    load();
    window.addEventListener("focus", load);
    const unsubscribe = onShortcutsChanged(load);
    return () => {
      live = false;
      window.removeEventListener("focus", load);
      unsubscribe();
    };
  }, []);
  return shortcuts;
}

/** The keys to name next to something: none while another app has them, as they do nothing. */
export const keysFor = (shortcuts: Shortcuts | null, which: ShortcutName): string | null =>
  shortcuts && !shortcuts[which].taken ? shortcuts[which].keys : null;

/** What capture adds: there are events only with a calendar. */
export const useCaptured = () => (useExtras().calendar ? "tasks and events" : "tasks and notes");

function refusal(word: unknown, which: ShortcutName, keys: string): string {
  if (word === "taken") return `Another app uses ${keys}`;
  if (word === "used") return `${NAMES[which === "capture" ? "glance" : "capture"]} uses ${keys}`;
  if (word === "invalid") return INVALID;
  return "Couldn't change the shortcut";
}

/**
 * A button showing a shortcut's keys; clicked, it takes the next ones pressed. `children` places it
 * and what went wrong, which belongs to the row rather than beside the button.
 */
export function ShortcutField({
  which,
  name,
  shortcuts,
  size,
  children,
}: {
  which: ShortcutName;
  name: string;
  shortcuts: Shortcuts | null;
  size?: "md" | "touch";
  children: (field: ReactNode, problem: ReactNode) => ReactNode;
}) {
  const [recording, setRecording] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** The keys are on their way to the shell: nothing cancels that. */
  const saving = useRef(false);
  const current = shortcuts?.[which];

  const cancel = () => {
    if (!saving.current) setRecording(false);
  };

  useEffect(() => {
    if (!recording) return;
    // Cairn's own shortcuts are let go meanwhile, or their keys would never get here.
    void recordShortcut(true);
    const stop = () => {
      if (!saving.current) setRecording(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // Tab still moves on, which cancels.
      if (e.key === "Tab" && !e.ctrlKey && !e.altKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      // A repeat is the Enter that started it, still held.
      if (saving.current || e.repeat) return;
      if (e.key === "Escape") {
        stop();
        return;
      }
      const pressed = readShortcut(e);
      if (pressed === null) return;
      if (pressed === "invalid") {
        setError(INVALID);
        return;
      }
      setError(null);
      saving.current = true;
      void setShortcut(which, pressed.keys)
        .catch((word: unknown) => setError(refusal(word, which, pressed.keys)))
        .finally(() => {
          saving.current = false;
          setRecording(false);
        });
    };
    const timer = setTimeout(stop, WAIT_MS);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", stop);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", stop);
      void recordShortcut(false);
    };
  }, [recording, which]);

  const keys = current?.keys ?? "";
  // Both texts take their room, so the button keeps its width.
  const field = (
    <Button
      kind="secondary"
      size={size}
      className={recording ? "shortcut-field is-recording" : "shortcut-field"}
      aria-label={`${name}, ${recording ? WAITING : keys}`}
      disabled={!current}
      onBlur={cancel}
      onClick={() => {
        if (recording) cancel();
        else {
          setError(null);
          setRecording(true);
        }
      }}
    >
      <span className={recording ? "is-hidden" : undefined}>{keys}</span>
      <span className={recording ? undefined : "is-hidden"}>{WAITING}</span>
    </Button>
  );
  const text = error ?? (current?.taken ? "Another app uses these keys. Choose others." : null);
  return children(
    field,
    text && (
      <p className="error" role="alert">
        {text}
      </p>
    ),
  );
}
