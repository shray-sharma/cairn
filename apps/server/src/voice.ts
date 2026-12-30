// Voice input (SPEC 4.9a): clips are transcribed on this machine, one at a time, by a program
// that's started per clip (parakeet.ts), so nothing stays loaded between them (games).
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import {
  KEEP_SUGGESTED_OVER_S,
  MAX_JOURNAL_BYTES,
  UNKEPT_AUDIO_DAYS,
  type AudioClip,
  type AudioUpdate,
  type VoiceRequest,
  type VoiceResponse,
} from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { audio } from "./db/schema.ts";
import { withoutFillers } from "./fillers.ts";

const run = promisify(execFile);

export const AUDIO_DIR = "audio";
const DAY_MS = 24 * 60 * 60 * 1000;
/** Copying 30 minutes takes well under a second. */
const OGG_TIMEOUT_MS = 30 * 1000;
export type Transcript = { text: string; durationS: number; model: string };
/** Turns a clip file into text. Injected so tests don't need the real one. */
export type Transcriber = (clipPath: string) => Promise<Transcript>;

/** The same sound in an Ogg file. Injected so tests don't need ffmpeg. */
export type ToOgg = (clipPath: string) => Promise<Buffer>;

export type VoiceConfig = {
  /** parakeet-cli.exe. Without it there's no voice, and it can't be downloaded either. */
  bin: string | undefined;
  /** Set with `bin` where voice is set up on the server itself. */
  model: string | undefined;
  ffmpeg: string;
};

export function loadVoiceConfig(env: NodeJS.ProcessEnv = process.env): VoiceConfig {
  return {
    bin: env.CAIRN_PARAKEET_BIN?.trim() || undefined,
    model: env.CAIRN_PARAKEET_MODEL?.trim() || undefined,
    ffmpeg: env.CAIRN_FFMPEG_BIN?.trim() || "ffmpeg",
  };
}

/** Copies the sound as it is, so it takes a moment and loses nothing. */
export function oggConverter(ffmpegBin: string): ToOgg {
  return async (clipPath) => {
    const { stdout } = await run(
      ffmpegBin,
      ["-nostdin", "-loglevel", "error", "-i", clipPath]
        .concat(["-map", "0:a", "-c", "copy"])
        .concat(["-f", "ogg", "pipe:1"]),
      {
        encoding: "buffer",
        maxBuffer: 2 * MAX_JOURNAL_BYTES,
        timeout: OGG_TIMEOUT_MS,
        windowsHide: true,
      },
    );
    return stdout;
  };
}

type AudioRow = typeof audio.$inferSelect;

export const toClip = (row: AudioRow): AudioClip => ({
  id: row.id,
  duration_s: row.durationS,
  // The row has it as it was said.
  transcript: withoutFillers(row.transcript),
  kept: row.kept,
  checkin_id: row.checkinId,
  created_at: row.createdAt,
  delete_after: row.deleteAfter,
});

const respond = (row: AudioRow): VoiceResponse => ({
  audio_id: row.id,
  text: withoutFillers(row.transcript),
  duration_s: row.durationS,
  suggested_keep: row.durationS > KEEP_SUGGESTED_OVER_S,
});

export type VoiceDeps = { db: Db; dataDir: string; transcribe: Transcriber; now: () => Date };

/**
 * One model in memory at a time: transcriptions (check-in clips, journal entries) and key points
 * wait their turn, in this order. Someone is looking at the check-in, and a recording without text
 * is worse off than an entry without key points. Those of entries from before key points were turned
 * on can take hours.
 */
export const Turn = { clip: 0, entry: 1, points: 2, oldPoints: 3 } as const;
type Turn = (typeof Turn)[keyof typeof Turn];
const waiting: { turn: Turn; run: () => Promise<void> }[] = [];
let working: Promise<void> | null = null;

async function workThrough(): Promise<void> {
  for (let job = waiting.shift(); job; job = waiting.shift()) await job.run();
  working = null;
}

/** Runs a job after the ones already waiting for the same turn, or an earlier one. */
export function enqueueGpu<T>(task: () => Promise<T>, turn: Turn = Turn.entry): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const place = waiting.findIndex((job) => job.turn > turn);
    waiting.splice(place < 0 ? waiting.length : place, 0, {
      turn,
      run: () => Promise.resolve().then(task).then(resolve, reject),
    });
    working ??= workThrough();
  });
}

export const enqueueTranscription = (
  transcribe: Transcriber,
  file: string,
  turn?: Turn,
): Promise<Transcript> => enqueueGpu(() => transcribe(file), turn);

/** Settles once every job has finished (tests). */
export const transcriptionsIdle = (): Promise<void> => working ?? Promise.resolve();

export async function transcribeClip(
  deps: VoiceDeps,
  body: VoiceRequest,
): Promise<{ kind: "ok"; response: VoiceResponse } | { kind: "failed"; message: string }> {
  const existing = deps.db.select().from(audio).where(eq(audio.id, body.id)).get();
  if (existing) return { kind: "ok", response: respond(existing) };

  const relative = path.join(
    AUDIO_DIR,
    `${body.id}.${body.media_type === "audio/ogg" ? "ogg" : "webm"}`,
  );
  const file = path.join(deps.dataDir, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(body.data, "base64"));

  let result: Transcript;
  try {
    result = await enqueueTranscription(deps.transcribe, file, Turn.clip);
  } catch (err) {
    rmSync(file, { force: true });
    return { kind: "failed", message: err instanceof Error ? err.message : String(err) };
  }

  const created = deps.now();
  const row: AudioRow = {
    id: body.id,
    path: relative,
    mediaType: body.media_type,
    durationS: Math.round(result.durationS * 10) / 10,
    transcript: result.text,
    model: result.model,
    kept: false,
    deleteAfter: new Date(created.getTime() + UNKEPT_AUDIO_DAYS * DAY_MS).toISOString(),
    checkinId: null,
    createdAt: created.toISOString(),
  };
  deps.db.insert(audio).values(row).onConflictDoNothing().run();
  return { kind: "ok", response: respond(row) };
}

/** Keep a clip for good, or let it go 7 days after it was recorded. */
export function updateAudio(db: Db, id: string, update: AudioUpdate): AudioClip | null {
  const row = db.select().from(audio).where(eq(audio.id, id)).get();
  if (!row) return null;
  const deleteAfter = update.keep
    ? null
    : new Date(Date.parse(row.createdAt) + UNKEPT_AUDIO_DAYS * DAY_MS).toISOString();
  db.update(audio)
    .set({ kept: update.keep, deleteAfter, checkinId: row.checkinId })
    .where(eq(audio.id, id))
    .run();
  return toClip({
    ...row,
    kept: update.keep,
    deleteAfter,
    checkinId: row.checkinId,
  });
}

/** The clip's file, if it's still there: History plays it back. */
export function audioFile(
  db: Db,
  dataDir: string,
  id: string,
): { path: string; mediaType: string } | null {
  const row = db.select().from(audio).where(eq(audio.id, id)).get();
  if (!row) return null;
  const file = insideAudioDir(dataDir, row.path);
  return file && existsSync(file) ? { path: file, mediaType: row.mediaType } : null;
}

/** Deletes a clip now, file and row. The note it went into keeps its text. */
export function deleteAudio(db: Db, dataDir: string, id: string): boolean {
  const row = db.select({ path: audio.path }).from(audio).where(eq(audio.id, id)).get();
  if (!row) return false;
  const file = insideAudioDir(dataDir, row.path);
  if (file) rmSync(file, { force: true });
  db.delete(audio).where(eq(audio.id, id)).run();
  return true;
}

/** The absolute path of a stored clip, only if it's directly inside data/audio. */
function insideAudioDir(dataDir: string, relative: string): string | null {
  const file = path.resolve(dataDir, relative);
  return path.dirname(file) === path.resolve(dataDir, AUDIO_DIR) ? file : null;
}

/**
 * Deletes unkept clips past their date (SPEC 4.9a: "unkept clips are gone after 7 days"), file and
 * row. The transcript lives on in the check-in's note. Only files inside data/audio are removed.
 */
export function deleteExpiredAudio(db: Db, dataDir: string, now: Date): number {
  const expired = db
    .select({ id: audio.id, path: audio.path })
    .from(audio)
    .where(
      and(
        eq(audio.kept, false),
        isNotNull(audio.deleteAfter),
        lt(audio.deleteAfter, now.toISOString()),
      ),
    )
    .all();
  for (const row of expired) {
    const file = insideAudioDir(dataDir, row.path);
    if (file) rmSync(file, { force: true });
    db.delete(audio).where(eq(audio.id, row.id)).run();
  }
  return expired.length;
}
