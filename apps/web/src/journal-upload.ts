// Sending journal entries: the journal window's own, and any that were left on this PC.
import { MAX_JOURNAL_SECONDS, type JournalTyped } from "@cairn/shared";
import { useEffect } from "react";
import { ApiError, updateJournal, uploadJournal, writeJournal } from "./api.ts";
import { announceDataChanged } from "./desktop.ts";
import { recoverRecordings, sendTyped } from "./journal-store.ts";
import { loadPairing } from "./pairing.ts";
import { toBase64, type Recorded } from "./recorder.ts";

/** How often an entry that was left on this PC is tried again. */
const RETRY_MS = 5 * 60_000;

/** Sends a recording. The same id again is the same entry, so a retry can't save it twice. */
export async function uploadRecording(id: string, clip: Recorded): Promise<void> {
  const pairing = await loadPairing();
  if (!pairing) throw new ApiError(401, "unpaired", "Not paired");
  await uploadJournal(pairing, {
    id,
    recorded_at: new Date(clip.startedAt).toISOString(),
    duration_s: Math.round(Math.max(0, Math.min(clip.seconds, MAX_JOURNAL_SECONDS))),
    media_type: "audio/webm",
    data: await toBase64(clip.blob),
  });
}

/** Sends a typed entry. The same id again is the same entry, so a retry can't save it twice. */
export async function uploadTyped(entry: JournalTyped): Promise<void> {
  const pairing = await loadPairing();
  if (!pairing) throw new ApiError(401, "unpaired", "Not paired");
  const saved = await writeJournal(pairing, entry);
  // An earlier try got there though it looked failed, and the text was changed before this one.
  if (saved.text !== entry.text && !saved.edited) {
    await updateJournal(pairing, entry.id, { text: entry.text });
  }
}

/**
 * Sends what was left on this PC: recordings from before a crash, a restart or Quit, and entries
 * typed while the server couldn't be reached. Runs in the tray panel, the one window that's loaded
 * whenever Cairn is running.
 */
export function useSendKept(): void {
  useEffect(() => {
    const send = (kept: Promise<number>) =>
      void kept.then(
        (saved) => {
          if (saved > 0) void announceDataChanged();
        },
        (err: unknown) => console.warn("journal entries kept here", err),
      );
    const sendAll = () => {
      send(recoverRecordings(uploadRecording));
      send(sendTyped(uploadTyped));
    };
    sendAll();
    const timer = setInterval(sendAll, RETRY_MS);
    return () => clearInterval(timer);
  }, []);
}
