// Setting backups up, or moving them: the server's PC makes the folder and lets the server into it,
// then the server starts using it. One in a container has a folder already, and no other.
import type { Backups, OnlyFolder, RecoveryKey } from "@cairn/shared";
import { ApiError, setBackups } from "./api.ts";
import { prepareBackupFolder } from "./desktop.ts";
import type { Pairing } from "./pairing.ts";
import { addDays, shortDate } from "./tasks.ts";
import { clock } from "./time-text.ts";

/** `key` only the first time. */
export async function saveBackups(
  pairing: Pairing,
  folder: string | OnlyFolder,
  key?: RecoveryKey,
): Promise<Backups> {
  if (typeof folder !== "string") return setBackups(pairing, { folder: folder.folder, key });
  await prepareBackupFolder(folder);
  return setBackups(pairing, { folder, key });
}

export const onServer = ({ name }: OnlyFolder) => `${name} on the server`;

/** Why it didn't work, and whether another folder would help. */
export type BackupProblem = { folder: boolean; text: string };

const NOT_WRITABLE = "Cairn can't write to that folder.";
const NOT_THERE = "That folder isn't there.";

/** By the shell's word for it, or the server's error code. */
const FOLDER_PROBLEMS: Partial<Record<string, string>> = {
  not_allowed: NOT_WRITABLE,
  failed: NOT_WRITABLE,
  folder_not_writable: NOT_WRITABLE,
  missing: NOT_THERE,
  folder_missing: NOT_THERE,
  folder_in_cairn: "That's Cairn's own folder.",
  folder_has_backups: "That folder has backups with another key.",
};

const OTHER_PROBLEMS: Partial<Record<string, string>> = {
  unreachable: "Can't reach the server",
  // Whoever is looking at a new key has to know that it isn't the one.
  other_key: "Backups already have another key. It's in Settings.",
  fixed: "Backups are already set up",
};

export function backupProblem(err: unknown, only?: OnlyFolder | null): BackupProblem {
  const code = err instanceof ApiError ? err.code : String(err);
  const folder = FOLDER_PROBLEMS[code];
  if (folder) {
    const instead = only
      ? "Set another one as CAIRN_BACKUPS in .env on the server."
      : "Choose another.";
    return { folder: true, text: `${folder} ${instead}` };
  }
  const text = err instanceof Error ? err.message : String(err);
  return { folder: false, text: OTHER_PROBLEMS[code] ?? `Couldn't save: ${text}` };
}

const dateHere = (at: Date) =>
  [at.getFullYear(), at.getMonth() + 1, at.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");

/**
 * "Today, 8:00 PM". The days are the calendar's: next to a time, Cairn's own would read wrong
 * before the day ends.
 */
export function lastBackup({ running, last_at }: Backups, now: Date): string {
  if (running) return "Running…";
  if (last_at === null) return "None yet";
  const date = dateHere(new Date(last_at));
  const today = dateHere(now);
  const day =
    date === today ? "Today" : date === addDays(today, -1) ? "Yesterday" : shortDate(date);
  return `${day}, ${clock(last_at)}`;
}
