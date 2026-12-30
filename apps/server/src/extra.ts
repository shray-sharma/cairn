// Something the server can do once its files are downloaded, such as turning speech into text
// (SPEC 4.15). Someone asks for it in an app; it goes on by itself after a restart or a lost
// connection, and it's on once every file is there and it has been tried on this PC.
import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { statfs } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { ExtraDownload, ExtraId } from "@cairn/shared";
import { download, DownloadError, type Problem, type Remote } from "./download.ts";
import { writeFileSafely } from "./install/databases.ts";
import { errorFields, type Logger } from "./log.ts";

export type Part = Remote & {
  /** Its name in the extra's folder, with its version: a newer one is another part. */
  name: string;
  /** Unpacks what's needed into an empty folder. Without it, the file itself is the part. */
  unpack?: (archive: string, to: string) => Promise<void>;
  /** The space it takes, in bytes. */
  disk: number;
};

export type ExtraOptions = {
  id: ExtraId;
  /** Only for this extra: anything else in it is removed. */
  dir: string;
  parts: Part[];
  /** The RAM it takes while it works, in bytes. */
  ram: number;
  /** Tries it, with every part in place. Throws if this PC can't run it. */
  test: (file: (part: string) => string) => Promise<void>;
  /** Runs once nothing uses the files any more. */
  whenIdle: <T>(task: () => Promise<T>) => Promise<T>;
  log: Logger;
  retryMs?: number[];
  /** Free space on the drive with `dir`, in bytes. */
  freeSpace?: (dir: string) => Promise<number>;
};

/** What's kept next to the parts: whether it's wanted, and which parts were tried and work. */
const Saved = z.object({ wanted: z.boolean(), works: z.string().nullable() });
type Saved = z.infer<typeof Saved>;

type State = { state: "off" | "downloading" | "on" } | { state: "failed"; problem: Problem };

/** In an extra's folder, next to its parts. */
export const EXTRA_FILE = "extra.json";

/** The end of a program's file name on this system. */
export const EXE = process.platform === "win32" ? ".exe" : "";

/** Left free on the drive: the system, the database and backups need some. */
const SPARE_BYTES = 500_000_000;
const OFFLINE_RETRY_MS = 5 * 60_000;

const freeOnDrive = async (dir: string) => {
  const { bavail, bsize } = await statfs(dir);
  return bavail * bsize;
};

/** Unpacks these files (patterns) of an archive, without the `strip` folders they're in. */
export async function unpack(
  archive: string,
  to: string,
  files: string[],
  strip = 0,
): Promise<void> {
  const windows = process.platform === "win32";
  // Windows' own, which reads zip files too.
  const tar = windows
    ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
    : "tar";
  await promisify(execFile)(
    tar,
    ["-xf", archive, "-C", to, "--strip-components", String(strip)]
      // GNU's takes names as they are otherwise.
      .concat(windows ? [] : ["--wildcards"])
      .concat(files),
    { timeout: 5 * 60_000, windowsHide: true },
  );
}

export class Extra {
  readonly id: ExtraId;
  readonly #o: ExtraOptions;
  readonly #file: string;
  readonly #size: number;
  #state: State = { state: "off" };
  /** Per part, how much of it is downloaded. */
  readonly #done = new Map<string, number>();
  #stop = new AbortController();
  /** Downloading and removing, one after the other. */
  #work: Promise<void> = Promise.resolve();
  #failedAt = 0;
  readonly #listeners: (() => void)[] = [];

  constructor(options: ExtraOptions) {
    this.id = options.id;
    this.#o = options;
    this.#file = path.join(options.dir, EXTRA_FILE);
    this.#size = options.parts.reduce((sum, part) => sum + part.size, 0);
    const { wanted, works } = this.#read();
    if (!wanted) return;
    if (works === this.#version && options.parts.every((p) => existsSync(this.path(p.name)))) {
      this.#state = { state: "on" };
    } else {
      this.#begin();
    }
  }

  get on(): boolean {
    return this.#state.state === "on";
  }

  /** On its way without anyone doing more: what waits for it can go on waiting. */
  get coming(): boolean {
    const now = this.#state;
    return now.state === "downloading" || (now.state === "failed" && now.problem === "offline");
  }

  path(part: string): string {
    return path.join(this.#o.dir, part);
  }

  status(): ExtraDownload {
    const { parts, ram } = this.#o;
    const { state } = this.#state;
    return {
      id: this.id,
      state,
      size: this.#size,
      done:
        state === "on"
          ? this.#size
          : state === "off"
            ? 0
            : parts.reduce((sum, { name }) => sum + (this.#done.get(name) ?? 0), 0),
      disk: parts.reduce((sum, part) => sum + part.disk, 0),
      ram,
      problem: this.#state.state === "failed" ? this.#state.problem : null,
    };
  }

  /** Calls this whenever it's turned on or off, starts, or fails. */
  onChange(listener: () => void): void {
    this.#listeners.push(listener);
  }

  start(): void {
    if (this.#state.state === "on" || this.#state.state === "downloading") return;
    this.#save({ ...this.#read(), wanted: true });
    this.#begin();
    this.#changed();
  }

  /** Stops the download, or turns it off. The files go once nothing uses them. */
  remove(): void {
    this.#stop.abort(new Error("removed"));
    this.#save({ wanted: false, works: null });
    this.#set({ state: "off" });
    this.#work = this.#work.then(() =>
      this.#o.whenIdle(async () => {
        try {
          this.#clean([]);
          this.#o.log.info("extra removed", { id: this.id });
        } catch (err) {
          // Something still has one open. Another download starts with what's left.
          this.#o.log.warn("extra not removed completely", { id: this.id, ...errorFields(err) });
        }
      }),
    );
  }

  /** Called every minute by the scheduler. */
  readonly tick = (now: () => Date): void => {
    if (this.#state.state !== "failed" || this.#state.problem !== "offline") return;
    if (this.#failedAt === 0) this.#failedAt = now().getTime();
    else if (now().getTime() - this.#failedAt >= OFFLINE_RETRY_MS) this.start();
  };

  /** Settles once nothing is being downloaded or removed (tests). */
  async idle(): Promise<void> {
    let work;
    do {
      work = this.#work;
      await work;
    } while (work !== this.#work);
  }

  get #version(): string {
    return this.#o.parts.map((part) => part.name).join(" ");
  }

  #begin(): void {
    this.#stop = new AbortController();
    this.#failedAt = 0;
    this.#state = { state: "downloading" };
    const { signal } = this.#stop;
    this.#work = this.#work.then(() => this.#run(signal));
  }

  /** Never fails: how it ended is in the state. */
  async #run(signal: AbortSignal): Promise<void> {
    const { log } = this.#o;
    if (signal.aborted) return;
    try {
      log.info("extra downloading", { id: this.id });
      await this.#download(signal);
      this.#save({ wanted: true, works: this.#version });
      this.#clean(this.#o.parts.map((part) => part.name));
      log.info("extra on", { id: this.id });
      this.#set({ state: "on" });
    } catch (err) {
      if (signal.aborted) return;
      const full = (err as NodeJS.ErrnoException).code === "ENOSPC";
      const problem = err instanceof DownloadError ? err.problem : full ? "no_space" : "doesnt_run";
      log.error("extra failed", { id: this.id, problem, ...errorFields(err) });
      this.#set({ state: "failed", problem });
    }
  }

  async #download(signal: AbortSignal): Promise<void> {
    const { dir, parts, test, retryMs, freeSpace = freeOnDrive } = this.#o;
    mkdirSync(dir, { recursive: true });
    const archive = (part: Part) => this.path(`${part.name}.download`);
    let needed = 0;
    for (const part of parts) {
      const here = existsSync(this.path(part.name));
      const begun = here || !existsSync(archive(part)) ? 0 : statSync(archive(part)).size;
      this.#done.set(part.name, here ? part.size : begun);
      if (!here) needed += part.size - begun + (part.unpack ? part.disk : 0);
    }
    if (needed > 0 && (await freeSpace(dir)) < needed + SPARE_BYTES) {
      throw new DownloadError("no_space", `it needs ${needed} bytes`);
    }
    for (const part of parts) {
      const target = this.path(part.name);
      if (existsSync(target)) continue;
      await download(part, archive(part), {
        signal,
        onProgress: (bytes) => this.#done.set(part.name, bytes),
        ...(retryMs ? { retryMs } : {}),
      });
      if (part.unpack) {
        const folder = this.path(`${part.name}.new`);
        rmSync(folder, { recursive: true, force: true });
        mkdirSync(folder);
        await part.unpack(archive(part), folder);
        renameSync(folder, target);
        rmSync(archive(part), { force: true });
      } else {
        renameSync(archive(part), target);
      }
      signal.throwIfAborted();
    }
    await test((name) => this.path(name));
    signal.throwIfAborted();
  }

  /** Deletes everything in the folder but these and what it knows about itself. */
  #clean(keep: string[]): void {
    const { dir } = this.#o;
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (keep.includes(name) || name === EXTRA_FILE) continue;
      rmSync(path.join(dir, name), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  }

  #set(state: State): void {
    this.#state = state;
    this.#changed();
  }

  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  #read(): Saved {
    try {
      return Saved.parse(JSON.parse(readFileSync(this.#file, "utf8")));
    } catch {
      return { wanted: false, works: null };
    }
  }

  #save(saved: Saved): void {
    mkdirSync(this.#o.dir, { recursive: true });
    writeFileSafely(this.#file, `${JSON.stringify(saved)}\n`);
  }
}
