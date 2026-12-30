// Copies of the databases from before an update, and putting them back. A power cut at any moment
// must leave either the data or a complete copy of it, so copies get their name last, and putting
// back is written down first and can be finished by the next run.
import {
  closeSync,
  copyFileSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";

/** SQLite's database, and what it hadn't written into it yet. */
const FILES = ["cairn.db", "cairn.db-wal", "cairn.db-shm"];
const KEEP = 3;
const UNFINISHED = ".unfinished";

/** Replaces a file in one step: after a power cut it's the old one or the new one. */
export function writeFileSafely(file: string, text: string): void {
  const next = `${file}${UNFINISHED}`;
  const fd = openSync(next, "w");
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(next, file);
}

function copyFile(from: string, to: string): void {
  copyFileSync(from, to);
  const fd = openSync(to, "r+");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

const folders = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
    : [];

/**
 * Copies every person's database into a new folder of `copies` and returns it; null if there are
 * none yet. Keeps the last three. Nothing may be using the databases.
 */
export function copyDatabases(people: string, copies: string, name: string): string | null {
  const having = folders(people).filter((id) => existsSync(path.join(people, id, "cairn.db")));
  if (having.length === 0) return null;
  for (const old of folders(copies)) {
    if (old.endsWith(UNFINISHED)) rmSync(path.join(copies, old), { recursive: true, force: true });
  }
  const target = path.join(copies, name);
  const unfinished = `${target}${UNFINISHED}`;
  for (const id of having) {
    const to = path.join(unfinished, "people", id);
    mkdirSync(to, { recursive: true });
    for (const file of FILES) {
      const from = path.join(people, id, file);
      if (existsSync(from)) copyFile(from, path.join(to, file));
    }
  }
  renameSync(unfinished, target);
  // The names start with the time, so they sort by age.
  for (const old of folders(copies).toSorted().slice(0, -KEEP)) {
    rmSync(path.join(copies, old), { recursive: true, force: true });
  }
  return target;
}

type Restore = { from: string; movedAside: boolean };
const noteFile = (copies: string) => path.join(copies, "restore.json");

/** Puts a copy back. What's there now goes into the copy's folder, under `changed`. */
export function restoreDatabases(people: string, copies: string, from: string): void {
  const note: Restore = { from, movedAside: false };
  writeFileSafely(noteFile(copies), JSON.stringify(note));
  finishRestore(people, copies);
}

/** Finishes putting back a copy, if an earlier run was interrupted while it did. */
export function finishRestore(people: string, copies: string): boolean {
  const file = noteFile(copies);
  if (!existsSync(file)) return false;
  const note = JSON.parse(readFileSync(file, "utf8")) as Restore;
  if (!note.movedAside) {
    for (const id of folders(people)) {
      const changed = path.join(note.from, "changed", id);
      for (const name of FILES) {
        const now = path.join(people, id, name);
        if (!existsSync(now)) continue;
        mkdirSync(changed, { recursive: true });
        renameSync(now, path.join(changed, name));
      }
    }
    writeFileSafely(file, JSON.stringify({ ...note, movedAside: true }));
  }
  for (const id of folders(path.join(note.from, "people"))) {
    const copy = path.join(note.from, "people", id);
    mkdirSync(path.join(people, id), { recursive: true });
    for (const name of readdirSync(copy)) {
      copyFile(path.join(copy, name), path.join(people, id, name));
    }
  }
  rmSync(file);
  return true;
}
