// Downloads one large file, going on where an earlier try stopped, and checks that it's exactly the
// one it should be.
import { createHash } from "node:crypto";
import { createReadStream, existsSync, rmSync, statSync } from "node:fs";
import { open } from "node:fs/promises";

export type Remote = { url: string; size: number; sha256: string };

export type Problem = "offline" | "no_space" | "damaged" | "gone" | "doesnt_run";

export class DownloadError extends Error {
  readonly problem: Problem;
  constructor(problem: Problem, message: string, options?: ErrorOptions) {
    super(message, options);
    this.problem = problem;
  }
}

/** Without a byte for this long, the connection is taken as lost. */
const STALLED_MS = 30_000;
/** The waits after tries that got nothing. One that got something starts them over. */
const RETRY_MS = [5000, 15_000];

export type DownloadOptions = {
  signal: AbortSignal;
  /** How much of it is here, in bytes. */
  onProgress: (bytes: number) => void;
  retryMs?: number[];
  stalledMs?: number;
};

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });

const sizeOf = (file: string) => (existsSync(file) ? statSync(file).size : 0);

/** Downloads into `file`, which can have the start of it already. Throws a DownloadError. */
export async function download(
  remote: Remote,
  file: string,
  options: DownloadOptions,
): Promise<void> {
  const { signal, onProgress, retryMs = RETRY_MS } = options;
  let tries = 0;
  let damaged = false;
  for (;;) {
    signal.throwIfAborted();
    const before = sizeOf(file);
    try {
      if (before < remote.size) await fetchRest(remote, file, before, options);
      if ((await hashOf(file, signal)) === remote.sha256) return;
      // A power cut can leave a hole in it. Once more from the start, then it's the file there.
      rmSync(file, { force: true });
      onProgress(0);
      if (damaged) throw new DownloadError("damaged", "it isn't the file it should be");
      damaged = true;
    } catch (err) {
      signal.throwIfAborted();
      if (err instanceof DownloadError) {
        if (err.problem === "damaged") rmSync(file, { force: true });
        throw err;
      }
      if ((err as NodeJS.ErrnoException).code === "ENOSPC") {
        throw new DownloadError("no_space", "the drive is full", { cause: err });
      }
      tries = sizeOf(file) > before ? 0 : tries;
      const pause = retryMs[tries++];
      if (pause === undefined) {
        throw new DownloadError("offline", "no connection", { cause: err });
      }
      await wait(pause, signal);
    }
  }
}

async function fetchRest(
  remote: Remote,
  file: string,
  from: number,
  options: DownloadOptions,
): Promise<void> {
  const { signal, onProgress, stalledMs = STALLED_MS } = options;
  const stalled = new AbortController();
  let timer = setTimeout(() => stalled.abort(new Error("no answer")), stalledMs);
  try {
    const res = await fetch(remote.url, {
      signal: AbortSignal.any([signal, stalled.signal]),
      headers: from > 0 ? { Range: `bytes=${from}-` } : {},
    });
    if (!res.ok || !res.body) {
      await res.body?.cancel();
      // Asked too often, or a moment's trouble there. Anything else won't change by waiting.
      const passes = res.status >= 500 || res.status === 408 || res.status === 429;
      if (passes) throw new Error(`status ${res.status}`);
      throw new DownloadError("gone", `status ${res.status} from ${new URL(remote.url).host}`);
    }
    // One that doesn't go on where it's asked to sends all of it.
    let at = res.status === 206 ? from : 0;
    const out = await open(file, at > 0 ? "a" : "w");
    try {
      for await (const chunk of res.body) {
        clearTimeout(timer);
        timer = setTimeout(() => stalled.abort(new Error("it stopped coming")), stalledMs);
        at += chunk.length;
        if (at > remote.size) throw new DownloadError("damaged", "it's larger than it should be");
        await out.write(chunk);
        onProgress(at);
      }
      await out.sync();
    } finally {
      await out.close();
    }
    if (at < remote.size) throw new Error("it ended early");
  } finally {
    clearTimeout(timer);
  }
}

async function hashOf(file: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { signal, highWaterMark: 1024 * 1024 })) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}
