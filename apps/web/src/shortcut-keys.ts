// The keys pressed for a new shortcut, as the text the shell takes and shows: "Ctrl+Alt+Space".

export type Pressed = Pick<
  KeyboardEvent,
  "ctrlKey" | "altKey" | "shiftKey" | "metaKey" | "keyCode" | "code"
>;

const NAMED: Record<string, string> = {
  Space: "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Insert: "Insert",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
};

function keyName({ keyCode, code }: Pressed): string | null {
  // Letters and digits by Windows' key code, which follows the layout; `key` changes with AltGr.
  if ((keyCode >= 65 && keyCode <= 90) || (keyCode >= 48 && keyCode <= 57)) {
    return String.fromCharCode(keyCode);
  }
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  return NAMED[code] ?? null;
}

/**
 * The shortcut pressed, "invalid" for a key that needs more held with it, or null to keep waiting:
 * a modifier by itself, a key that can't be one, or anything with the Windows key.
 */
export function readShortcut(e: Pressed): { keys: string } | "invalid" | null {
  const key = e.metaKey ? null : keyName(e);
  if (!key) return null;
  const held = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift"].filter(Boolean);
  // F13 to F24 are on no keyboard, only sent by mouse software, so they can stand alone.
  if (held.length < 2 && !/^F(1[3-9]|2[0-4])$/.test(key)) return "invalid";
  return { keys: [...held, key].join("+") };
}
