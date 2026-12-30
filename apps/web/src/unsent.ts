// What this PC's windows keep until the server has it. The shell has its own queue.
import { anyTyped, deleteRecordings, deleteTyped, recordingIds } from "./journal-store.ts";

/** The scratch note's last edit (Glance). */
export const UNSENT_NOTE = "cairn.glance.note.unsaved";

export const anyUnsent = async () =>
  localStorage.getItem(UNSENT_NOTE) !== null || anyTyped() || (await recordingIds()).length > 0;

/** Unpaired by hand: what was meant for that server goes too. */
export async function forgetUnsent(): Promise<void> {
  localStorage.removeItem(UNSENT_NOTE);
  deleteTyped();
  await deleteRecordings();
}
