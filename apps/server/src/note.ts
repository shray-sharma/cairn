import { eq } from "drizzle-orm";
import { Note, NOTE_STORED_MAX, type NoteInput } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { settings } from "./db/schema.ts";

const KEY = "note";
const EMPTY: Note = { text: "", updated_at: null };

/** The scratch note, kept as one value in the settings table. */
export function getNote(db: Db): Note {
  const row = db.select().from(settings).where(eq(settings.key, KEY)).get();
  if (!row) return EMPTY;
  const parsed = Note.safeParse(JSON.parse(row.value));
  return parsed.success ? parsed.data : EMPTY;
}

/** Saves the note. If it changed on another device meanwhile, both changes are kept. */
export function putNote(db: Db, input: NoteInput, now: Date): Note {
  return db.transaction((tx) => {
    const current = getNote(tx);
    const text =
      input.base === undefined ? input.text : mergeNotes(input.base, current.text, input.text);
    if (text === current.text) return current;
    const note: Note = { text: text.slice(0, NOTE_STORED_MAX), updated_at: now.toISOString() };
    const json = JSON.stringify(note);
    tx.insert(settings)
      .values({ key: KEY, value: json })
      .onConflictDoUpdate({ target: settings.key, set: { value: json } })
      .run();
    return note;
  });
}

/**
 * What `base` becomes with the changes of both texts made from it, line by line. Where both changed
 * the same lines, what either wrote stays, `ours` first. Merging the same text again changes
 * nothing, so a save whose answer was lost can be sent again.
 */
export function mergeNotes(base: string, ours: string, theirs: string): string {
  if (theirs === ours || theirs === base) return ours;
  if (ours === base) return theirs;
  const [was, a, b] = [base, ours, theirs].map((t) => (t === "" ? [] : t.split("\n"))) as [
    string[],
    string[],
    string[],
  ];
  const [inA, inB] = [keptLines(was, a), keptLines(was, b)];
  const merged: string[] = [];
  let [w, i, j] = [0, 0, 0];
  // Between two lines that both kept, each side has the old lines or its own.
  for (let n = 0; n <= was.length; n++) {
    const [atA, atB] = n === was.length ? [a.length, b.length] : [inA.get(n), inB.get(n)];
    if (atA === undefined || atB === undefined) continue;
    merged.push(...choose(was.slice(w, n), a.slice(i, atA), b.slice(j, atB)));
    if (n < was.length) merged.push(was[n] ?? "");
    [w, i, j] = [n + 1, atA + 1, atB + 1];
  }
  return merged.join("\n");
}

const same = (x: string[], y: string[]) => x.length === y.length && x.every((l, i) => l === y[i]);

function choose(was: string[], ours: string[], theirs: string[]): string[] {
  if (same(ours, was)) return theirs;
  if (same(theirs, was)) return ours;
  return [...ours, ...theirs.filter((line) => !ours.includes(line) && !was.includes(line))];
}

/** The lines of `from` that are still in `to`, in order (their longest common subsequence). */
function keptLines(from: string[], to: string[]): Map<number, number> {
  const width = to.length + 1;
  const longest = new Uint16Array((from.length + 1) * width);
  const at = (i: number, j: number) => longest[i * width + j] ?? 0;
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      longest[i * width + j] =
        from[i] === to[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  const kept = new Map<number, number>();
  for (let i = 0, j = 0; i < from.length && j < to.length;) {
    if (from[i] === to[j]) kept.set(i++, j++);
    else if (at(i + 1, j) >= at(i, j + 1)) i++;
    else j++;
  }
  return kept;
}
