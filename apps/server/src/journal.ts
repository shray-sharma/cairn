// The journal (SPEC 4.9e). A spoken entry is saved and kept as soon as it arrives, then
// transcribed in the background, so a long entry never waits for that and a failed
// transcription loses nothing: the recording stays and can be transcribed again. A typed entry has
// no recording: no audio row with its id.
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import type { JournalChanges, JournalEntry, JournalTyped, JournalUpload } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { audio, journalEntries } from "./db/schema.ts";
import { withoutFillers } from "./fillers.ts";
import type { Logger } from "./log.ts";
import { currentLogicalDate } from "./schedule.ts";
import { getSettings } from "./settings.ts";
import { needsSummary, type Summarizer } from "./summary.ts";
import {
  AUDIO_DIR,
  audioFile,
  deleteAudio,
  enqueueGpu,
  Turn,
  enqueueTranscription,
  type Transcriber,
} from "./voice.ts";

/** What summarizing needs; while there's no summarizer (key points are off), entries go without. */
export type SummaryDeps = {
  db: Db;
  log: Logger;
  summarizer: () => Summarizer | undefined;
  /** An entry has its key points now. */
  onPoints?: () => void;
};

export type JournalDeps = SummaryDeps & {
  dataDir: string;
  /** Null while there's no voice. `coming`: it's on its way, so entries wait for it. */
  transcribe: Transcriber | null;
  coming: boolean;
  now: () => Date;
};

type Row = typeof journalEntries.$inferSelect;

type Selected = { entry: Row; audioId: string | null; durationS: number | null };

function toEntry({ entry: row, audioId, durationS }: Selected): JournalEntry {
  return {
    id: row.id,
    logical_date: row.logicalDate,
    recorded_at: row.recordedAt,
    duration_s: durationS ?? 0,
    typed: audioId === null,
    text: row.text,
    status: row.status,
    edited: row.edited,
    key_points: row.keyPoints,
  };
}

const select = (db: Db) =>
  db
    .select({ entry: journalEntries, audioId: audio.id, durationS: audio.durationS })
    .from(journalEntries)
    .leftJoin(audio, eq(audio.id, journalEntries.id));

export function getEntry(db: Db, id: string): JournalEntry | null {
  const r = select(db).where(eq(journalEntries.id, id)).get();
  return r ? toEntry(r) : null;
}

/** Newest first. */
export function listJournal(db: Db): JournalEntry[] {
  return select(db).orderBy(desc(journalEntries.recordedAt)).all().map(toEntry);
}

/** Entries made on these logical days, oldest first, by day (History). */
export function journalByDay(db: Db): Map<string, JournalEntry[]> {
  const byDay = new Map<string, JournalEntry[]>();
  for (const entry of listJournal(db).toReversed()) {
    const list = byDay.get(entry.logical_date) ?? [];
    list.push(entry);
    byDay.set(entry.logical_date, list);
  }
  return byDay;
}

/** Transcribes an entry's recording, then fills in its text (unless it was corrected meanwhile). */
function transcribeEntry(deps: JournalDeps, id: string): Promise<void> {
  if (!deps.transcribe && deps.coming) return Promise.resolve();
  const file = audioFile(deps.db, deps.dataDir, id);
  if (!file || !deps.transcribe) {
    deps.db.update(journalEntries).set({ status: "failed" }).where(eq(journalEntries.id, id)).run();
    return Promise.resolve();
  }
  return enqueueTranscription(deps.transcribe, file.path).then(
    (result) => {
      const durationS = Math.round(result.durationS * 10) / 10;
      // Few words for a long recording: some were missed. Never the words themselves.
      const words = result.text.split(" ").filter(Boolean).length;
      deps.log.info("journal transcribed", { duration_s: durationS, words });
      deps.db.transaction((tx) => {
        tx.update(audio)
          .set({ transcript: result.text, model: result.model, durationS })
          .where(eq(audio.id, id))
          .run();
        const row = tx.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
        if (!row) return;
        tx.update(journalEntries)
          .set({ status: "done", text: row.edited ? row.text : withoutFillers(result.text) })
          .where(eq(journalEntries.id, id))
          .run();
      });
      summarizeEntry(deps, id);
    },
    (err: unknown) => {
      deps.log.error("journal transcription failed", {
        id,
        message: err instanceof Error ? err.message : String(err),
      });
      deps.db
        .update(journalEntries)
        .set({ status: "failed" })
        .where(eq(journalEntries.id, id))
        .run();
    },
  );
}

/** The texts being summarized or waiting for it, and the ones that failed, by entry. */
const summarizing = new Map<string, string>();
const failed = new Map<string, string>();

/** The model failed on this very text, so nothing should wait for its points. */
export const summaryFailed = (id: string, text: string): boolean => failed.get(id) === text;

/**
 * Writes the summary of an entry's current text, when it's its turn. A summary of text that changed
 * meanwhile (an edit, a new transcript) is dropped; the change starts its own. A failure leaves
 * none: the entry shows the start of its text instead, and the next start tries.
 */
function summarizeEntry(
  deps: SummaryDeps,
  id: string,
  turn: typeof Turn.points | typeof Turn.oldPoints = Turn.points,
): void {
  const row = deps.db.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
  if (!deps.summarizer() || !row || row.status !== "done" || row.pointsEdited) return;
  if (!needsSummary(row.text)) return;
  const text = row.text;
  if (summarizing.get(id) === text) return;
  summarizing.set(id, text);
  // Turned off while it waited: nothing to do. Turned on again, it's asked for again.
  enqueueGpu(async () => (await deps.summarizer()?.(text)) ?? null, turn)
    .then(
      (keyPoints) => {
        if (keyPoints === null) return;
        failed.delete(id);
        deps.db
          .update(journalEntries)
          .set({ keyPoints })
          .where(
            and(
              eq(journalEntries.id, id),
              eq(journalEntries.text, text),
              eq(journalEntries.pointsEdited, false),
            ),
          )
          .run();
        deps.onPoints?.();
      },
      (err: unknown) => {
        failed.set(id, text);
        deps.log.error("journal summary failed", {
          id,
          message: err instanceof Error ? err.message : String(err),
        });
      },
    )
    .finally(() => {
      if (summarizing.get(id) === text) summarizing.delete(id);
    });
}

/**
 * At startup, and when key points are turned on: finished entries without a summary get one, the
 * newest first.
 */
export function resumeSummaries(deps: SummaryDeps): number {
  if (!deps.summarizer()) return 0;
  const rows = deps.db
    .select({ id: journalEntries.id, text: journalEntries.text })
    .from(journalEntries)
    .where(
      and(
        eq(journalEntries.status, "done"),
        isNull(journalEntries.keyPoints),
        eq(journalEntries.pointsEdited, false),
      ),
    )
    .orderBy(desc(journalEntries.recordedAt))
    .all()
    .filter((r) => needsSummary(r.text));
  for (const { id } of rows) summarizeEntry(deps, id, Turn.oldPoints);
  return rows.length;
}

/**
 * Saves the entry and its recording, kept, and starts transcribing it. Replays return it as is.
 * Without voice the recording is still safe here: a phone can have made it before that was removed.
 */
export function uploadJournal(deps: JournalDeps, body: JournalUpload): JournalEntry {
  const existing = getEntry(deps.db, body.id);
  if (existing) return existing;

  const relative = path.join(
    AUDIO_DIR,
    `${body.id}.${body.media_type === "audio/ogg" ? "ogg" : "webm"}`,
  );
  const file = path.join(deps.dataDir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(body.data, "base64"));

  const created = deps.now().toISOString();
  const logicalDate = currentLogicalDate(getSettings(deps.db), new Date(body.recorded_at));
  deps.db.transaction((tx) => {
    tx.insert(audio)
      .values({
        id: body.id,
        path: relative,
        mediaType: body.media_type,
        durationS: Math.round(body.duration_s * 10) / 10,
        transcript: "",
        model: "",
        kept: true,
        deleteAfter: null,
        checkinId: null,
        createdAt: created,
      })
      .onConflictDoNothing()
      .run();
    tx.insert(journalEntries)
      .values({
        id: body.id,
        logicalDate,
        recordedAt: body.recorded_at,
        text: "",
        status: "transcribing",
        edited: false,
        createdAt: created,
      })
      .run();
  });
  void transcribeEntry(deps, body.id);
  return getEntry(deps.db, body.id)!;
}

/** Saves a typed entry, whose text is there at once. Replays return it as is. */
export function writeJournal(deps: SummaryDeps, body: JournalTyped, now: Date): JournalEntry {
  const existing = getEntry(deps.db, body.id);
  if (existing) return existing;
  deps.db
    .insert(journalEntries)
    .values({
      id: body.id,
      logicalDate: currentLogicalDate(getSettings(deps.db), new Date(body.written_at)),
      recordedAt: body.written_at,
      text: body.text,
      status: "done",
      edited: false,
      createdAt: now.toISOString(),
    })
    .run();
  summarizeEntry(deps, body.id);
  return getEntry(deps.db, body.id)!;
}

/**
 * At startup, and when voice is turned on or off: entries left mid-transcription are transcribed
 * again. With voice just turned on (`all`), so are the ones that never were.
 */
export function resumeJournal(deps: JournalDeps, all = false): number {
  const waiting = eq(journalEntries.status, "transcribing");
  const never = and(eq(journalEntries.status, "failed"), eq(audio.model, ""));
  const pending = deps.db
    .select({ id: journalEntries.id })
    .from(journalEntries)
    .leftJoin(audio, eq(audio.id, journalEntries.id))
    .where(all ? or(waiting, never) : waiting)
    .orderBy(asc(journalEntries.recordedAt))
    .all();
  for (const { id } of pending) {
    deps.db
      .update(journalEntries)
      .set({ status: "transcribing" })
      .where(eq(journalEntries.id, id))
      .run();
    void transcribeEntry(deps, id);
  }
  return pending.length;
}

/** What becomes of the key points as the text changes: ones changed by hand stay, others go. */
const pointsFor = (row: typeof journalEntries.$inferSelect) =>
  row.pointsEdited && row.keyPoints ? {} : { keyPoints: null, pointsEdited: false };

/**
 * Puts an entry's text or key points right by hand. New text gets new key points, except where the
 * old ones were changed by hand.
 */
export function updateJournal(
  deps: SummaryDeps,
  id: string,
  { text, key_points }: JournalChanges,
): { kind: "ok"; entry: JournalEntry } | { kind: "missing" } | { kind: "busy" } {
  const row = deps.db.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
  if (!row) return { kind: "missing" };
  if (row.status === "transcribing") return { kind: "busy" };
  const newText = text !== undefined && text !== row.text;
  const points = key_points?.map((p) => p.trim()).filter(Boolean);
  const newPoints = points && JSON.stringify(points) !== JSON.stringify(row.keyPoints ?? []);
  if (newText || newPoints) {
    deps.db
      .update(journalEntries)
      .set({
        ...(newText ? { text, edited: true, status: "done", ...pointsFor(row) } : {}),
        ...(newPoints ? { keyPoints: points.length > 0 ? points : null, pointsEdited: true } : {}),
      })
      .where(eq(journalEntries.id, id))
      .run();
  }
  if (newText) summarizeEntry(deps, id);
  return { kind: "ok", entry: getEntry(deps.db, id)! };
}

export function retranscribeJournal(
  deps: JournalDeps,
  id: string,
):
  | { kind: "ok"; entry: JournalEntry }
  | { kind: "missing" }
  | { kind: "busy" }
  | { kind: "typed" } {
  const entry = getEntry(deps.db, id);
  const row = deps.db.select().from(journalEntries).where(eq(journalEntries.id, id)).get();
  if (!entry || !row) return { kind: "missing" };
  if (entry.typed) return { kind: "typed" };
  if (entry.status === "transcribing") return { kind: "busy" };
  deps.db
    .update(journalEntries)
    .set({ status: "transcribing", edited: false, ...pointsFor(row) })
    .where(eq(journalEntries.id, id))
    .run();
  void transcribeEntry(deps, id);
  return { kind: "ok", entry: getEntry(deps.db, id)! };
}

/** Deletes the entry, and its recording if it has one, file included. */
export function deleteJournal(db: Db, dataDir: string, id: string): boolean {
  if (!getEntry(db, id)) return false;
  db.delete(journalEntries).where(eq(journalEntries.id, id)).run();
  deleteAudio(db, dataDir, id);
  return true;
}
