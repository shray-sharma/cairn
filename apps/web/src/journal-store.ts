// Journal entries on this PC until the server has them (SPEC 4.9e).
//
// Recordings: each second of sound is written to IndexedDB as it's recorded, so a crash, a restart
// or Quit doesn't lose an entry; the next start uploads what was left. The journal window holds a
// lock on its own recording, so another window never takes one that's still in use. Windows
// releases the lock if it dies.
//
// Typed entries are in localStorage: the draft, kept on every change, and one key for each entry
// that waits for the server.
import { JournalTyped } from "@cairn/shared";
import { z } from "zod";
import type { Recorded } from "./recorder.ts";

const DB = "cairn-journal";
/** One row per recording: `{ id, startedAt }`. */
const RECORDINGS = "recordings";
/** Its sound in order, keyed `[id, n]`: `{ id, n, at, data }`. */
const CHUNKS = "chunks";

/** The longest `drop` waits for the disk, so a window can always close. */
const DROP_WAIT_MS = 3000;

type Recording = { id: string; startedAt: number };
type Chunk = { id: string; n: number; at: number; data: ArrayBuffer };

const lockName = (id: string) => `${DB}:${id}`;

const result = <T>(request: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB")));
  });

const finished = (tx: IDBTransaction): Promise<void> =>
  new Promise((resolve, reject) => {
    tx.addEventListener("complete", () => resolve());
    tx.addEventListener("abort", () => reject(tx.error ?? new Error("IndexedDB")));
  });

function open(): Promise<IDBDatabase> {
  const request = indexedDB.open(DB, 1);
  request.addEventListener("upgradeneeded", () => {
    request.result.createObjectStore(RECORDINGS, { keyPath: "id" });
    request.result.createObjectStore(CHUNKS, { keyPath: ["id", "n"] });
  });
  return result(request);
}

/** Runs `work` in one transaction over both stores and waits until it's on disk. */
async function write(work: (recordings: IDBObjectStore, chunks: IDBObjectStore) => void) {
  const db = await open();
  try {
    const tx = db.transaction([RECORDINGS, CHUNKS], "readwrite", { durability: "strict" });
    work(tx.objectStore(RECORDINGS), tx.objectStore(CHUNKS));
    await finished(tx);
  } finally {
    db.close();
  }
}

const chunksOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

const remove = (id: string) =>
  write((recordings, chunks) => {
    recordings.delete(id);
    chunks.delete(chunksOf(id));
  });

/** A recording being kept while it's made. */
export type KeptRecording = {
  id: string;
  /** Adds the next piece of sound. */
  add: (piece: Blob) => void;
  /** Saved on the server, or discarded: removes it from this PC. */
  drop: () => Promise<void>;
};

/**
 * Starts keeping a recording. Writing never gets in the way of recording: if it fails, the window
 * still has the sound and saves it as usual.
 */
export function keepRecording(startedAt: number): KeptRecording {
  const id = crypto.randomUUID();
  const locked = Promise.withResolvers<void>();
  const held = Promise.withResolvers<void>();
  navigator.locks
    .request(lockName(id), () => {
      locked.resolve();
      return held.promise;
    })
    .catch(locked.reject);
  let n = 0;
  // In order, and only with the lock: without it another window could upload it half-made.
  let queue: Promise<void> = Promise.resolve();
  const then = (step: () => Promise<void>) => {
    queue = queue
      .then(() => locked.promise)
      .then(step)
      .catch((err: unknown) => console.warn("journal recording", err));
    return queue;
  };
  return {
    id,
    add: (piece) => {
      const at = Date.now();
      void then(async () => {
        const chunk: Chunk = { id, n: n++, at, data: await piece.arrayBuffer() };
        await write((recordings, chunks) => {
          recordings.put({ id, startedAt } satisfies Recording);
          chunks.put(chunk);
        });
      });
    },
    drop: () =>
      Promise.race([
        then(() => remove(id)).then(held.resolve),
        new Promise<void>((resolve) => setTimeout(resolve, DROP_WAIT_MS)),
      ]),
  };
}

async function read(id: string): Promise<Recorded | null> {
  const db = await open();
  try {
    const tx = db.transaction([RECORDINGS, CHUNKS]);
    const [recording, chunks] = await Promise.all([
      result(tx.objectStore(RECORDINGS).get(id) as IDBRequest<Recording | undefined>),
      result(tx.objectStore(CHUNKS).getAll(chunksOf(id)) as IDBRequest<Chunk[]>),
    ]);
    const last = chunks.at(-1);
    if (!recording || !last) return null;
    return {
      blob: new Blob(
        chunks.map((c) => c.data),
        { type: "audio/webm" },
      ),
      seconds: (last.at - recording.startedAt) / 1000,
      startedAt: recording.startedAt,
    };
  } finally {
    db.close();
  }
}

/** The ids of the recordings on this PC. */
export async function recordingIds(): Promise<string[]> {
  const db = await open();
  try {
    return (await result(db.transaction(RECORDINGS).objectStore(RECORDINGS).getAllKeys())).map(
      String,
    );
  } finally {
    db.close();
  }
}

/**
 * Uploads recordings no window is using any more, and removes each once `upload` has saved it.
 * One that can't be uploaded stays for the next time. Returns how many were saved.
 */
export async function recoverRecordings(
  upload: (id: string, clip: Recorded) => Promise<void>,
): Promise<number> {
  let saved = 0;
  for (const id of await recordingIds()) {
    // oxlint-disable-next-line no-await-in-loop -- one upload at a time
    await navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      const clip = await read(id);
      if (clip) {
        try {
          await upload(id, clip);
        } catch {
          return;
        }
        saved += 1;
      }
      await remove(id);
    });
  }
  return saved;
}

/** Deletes the recordings no window is using. */
export async function deleteRecordings(): Promise<void> {
  await Promise.all(
    (await recordingIds()).map((id) =>
      navigator.locks.request(lockName(id), { ifAvailable: true }, async (lock) => {
        if (lock) await remove(id);
      }),
    ),
  );
}

const DRAFT = "cairn.journal.draft";
/** Then the entry's id. */
const WAITING = "cairn.journal.waiting.";

/** An entry being typed. Its id and time stay the same however often saving is tried. */
const Draft = z.object({
  id: z.string(),
  text: z.string(),
  /** When Save was first pressed. */
  written_at: z.string().nullable(),
});
export type Draft = z.infer<typeof Draft>;

function parsed<T>(schema: z.ZodType<T>, key: string): T | null {
  try {
    return schema.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

/** What was being typed when a window closed without saving or discarding it. */
export const readDraft = (): Draft | null => parsed(Draft, DRAFT);

/** Keeping it never gets in the way of typing: if it fails, the window still has the text. */
export function keepDraft(draft: Draft): void {
  try {
    if (draft.text.trim()) localStorage.setItem(DRAFT, JSON.stringify(draft));
    else dropDraft();
  } catch (err) {
    console.warn("journal draft", err);
  }
}

export const dropDraft = () => localStorage.removeItem(DRAFT);

const waitingKeys = () => Object.keys(localStorage).filter((key) => key.startsWith(WAITING));

/** Keeps an entry until `sendTyped` has sent it. */
export const keepTyped = (entry: JournalTyped) =>
  localStorage.setItem(WAITING + entry.id, JSON.stringify(entry));

/**
 * Sends the entries that wait, and removes each once `send` has saved it. One that can't be sent
 * stays for the next time. Returns how many were saved.
 */
export async function sendTyped(send: (entry: JournalTyped) => Promise<void>): Promise<number> {
  let saved = 0;
  await navigator.locks.request(WAITING, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    for (const key of waitingKeys()) {
      const entry = parsed(JournalTyped, key);
      if (!entry) continue;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time
        await send(entry);
      } catch {
        continue;
      }
      localStorage.removeItem(key);
      saved += 1;
    }
  });
  return saved;
}

/** Whether anything typed isn't on the server. */
export const anyTyped = () => readDraft() !== null || waitingKeys().length > 0;

export function deleteTyped(): void {
  dropDraft();
  for (const key of waitingKeys()) localStorage.removeItem(key);
}
