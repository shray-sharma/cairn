import { execFile } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import Database from "better-sqlite3";
import { and, desc, eq, gte } from "drizzle-orm";
import { z } from "zod";
import { Timestamp, type Backups as BackupsPayload } from "@cairn/shared";
import type { Connection, Db } from "./db/client.ts";
import { appEvents } from "./db/schema.ts";
import { errorFields, type Logger } from "./log.ts";
import { currentLogicalDate } from "./schedule.ts";
import { getSettings } from "./settings.ts";
import { instantInLogicalDay } from "./time/logical-date.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Local time of the nightly run. */
const NIGHTLY = "20:00";
/** How long after a good check the next one is. */
const CHECK_EVERY = 30 * DAY;
/** Retention approved by the owner (SPEC §6). */
const KEEP = ["--keep-daily", "14", "--keep-weekly", "8", "--keep-monthly", "12"];

/** Runs restic and gives what it printed. Fails with restic's exit code as `code`. */
export type Restic = (
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeout: number },
) => Promise<string>;

/** `bin` is restic.exe; the service uses its own copy in runtime\. */
export const resticRunner =
  (bin: string): Restic =>
  async (args, options) => {
    const { stdout } = await promisify(execFile)(bin, args, {
      ...options,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    return stdout;
  };

/** Kept in app_events, with whether it worked. */
type Kind = "backup" | "backup_check";

export type BackupHistory = {
  lastAttempt: { at: string; ok: boolean } | null;
  lastSuccessAt: string | null;
};

/** What was recorded; with `since`, only from then on. */
export function backupHistory(
  db: Db,
  kind: Kind = "backup",
  since: string | null = null,
): BackupHistory {
  const latest = (payload?: string) =>
    db
      .select()
      .from(appEvents)
      .where(
        and(
          eq(appEvents.kind, kind),
          payload ? eq(appEvents.payload, payload) : undefined,
          since ? gte(appEvents.at, since) : undefined,
        ),
      )
      .orderBy(desc(appEvents.at))
      .get();
  const last = latest();
  return {
    lastAttempt: last ? { at: last.at, ok: last.payload === '{"ok":true}' } : null,
    lastSuccessAt: latest('{"ok":true}')?.at ?? null,
  };
}

/** Nightly at 20:00; also catches up (retrying hourly) when the last success is over 24 h old. */
export function isBackupDue(db: Db, now: Date, since: string | null = null): boolean {
  const { lastAttempt, lastSuccessAt } = backupHistory(db, "backup", since);
  const settings = getSettings(db);
  const tonight = instantInLogicalDay(
    currentLogicalDate(settings, now),
    NIGHTLY,
    settings.timezone,
    settings.day_boundary_hour,
  ).getTime();
  const t = now.getTime();
  const attemptAt = lastAttempt ? Date.parse(lastAttempt.at) : null;

  if (t >= tonight && (attemptAt === null || attemptAt < tonight)) return true;
  const stale = lastSuccessAt === null || t - Date.parse(lastSuccessAt) > DAY;
  return stale && (attemptAt === null || t - attemptAt >= HOUR);
}

/** After the first backup, then 30 days after a check that was fine, or a day after one that wasn't. */
export function isCheckDue(db: Db, now: Date, since: string | null = null): boolean {
  if (backupHistory(db, "backup", since).lastSuccessAt === null) return false;
  const last = backupHistory(db, "backup_check", since).lastAttempt;
  if (!last) return true;
  return now.getTime() - Date.parse(last.at) >= (last.ok ? CHECK_EVERY : DAY);
}

/** Why backups weren't set up. */
export type Refusal =
  | "fixed"
  | "key_missing"
  | "other_key"
  | "folder_missing"
  | "folder_in_cairn"
  | "folder_not_writable"
  | "folder_has_backups";

const Saved = z.object({
  folder: z.string().nullable(),
  remind: z.boolean(),
  /** When this folder was chosen: what was recorded before is about another one. */
  since: Timestamp.nullable().default(null),
  /** A folder that's being set up. Still there later, if that was interrupted. */
  pending: z.string().nullable().default(null),
});
type Saved = z.infer<typeof Saved>;

/** Where backups go, and what restic needs in its environment to open them. */
type Setup = { fixed: boolean; folder: string; since: string | null; env: NodeJS.ProcessEnv };

/** In one step and flushed, so a crash can't leave half a file behind. */
function writeWhole(file: string, text: string): void {
  writeFileSync(`${file}.new`, text, { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
}

const filesIn = (dir: string) => (existsSync(dir) ? readdirSync(dir) : []);

/** Whether restic has been in a folder, even if it didn't get to finish. */
const hasRepository = (folder: string): boolean =>
  existsSync(path.join(folder, "config")) || filesIn(path.join(folder, "keys")).length > 0;

/** Undoes a `restic init` of ours that was interrupted. False, and nothing's changed, if there are backups. */
function clearHalfMade(folder: string): boolean {
  if (filesIn(path.join(folder, "snapshots")).length > 0) return false;
  rmSync(path.join(folder, "config"), { force: true });
  for (const name of filesIn(path.join(folder, "keys"))) rmSync(path.join(folder, "keys", name));
  return true;
}

function realPath(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

function isInside(folder: string, parent: string): boolean {
  const relative = path.relative(realPath(parent), realPath(folder));
  return relative.split(path.sep)[0] !== ".." && !path.isAbsolute(relative);
}

function isWritable(folder: string): boolean {
  const file = path.join(folder, `cairn-${process.pid}-${Date.now()}.tmp`);
  try {
    writeFileSync(file, "");
    rmSync(file);
    return true;
  } catch {
    return false;
  }
}

export type BackupDeps = {
  conn: Connection;
  log: Logger;
  dataDir: string;
  serverDir: string;
  /** The only folder they can go to, and what it's called outside of the container. */
  onlyFolder?: { folder: string; name: string } | undefined;
  env?: NodeJS.ProcessEnv;
  restic?: Restic;
};

/**
 * The server's backups: where they go, making them, and checking that they open.
 *
 * They're set up in Settings, on the server's PC or, in a container, on any (app.ts). Or, on a server that has RESTIC_REPOSITORY and
 * RESTIC_PASSWORD in its environment, only there ("fixed").
 */
const driveOf = (dir: string) => statSync(dir, { throwIfNoEntry: false })?.dev;

export class BackupService {
  readonly #deps: BackupDeps;
  readonly #env: NodeJS.ProcessEnv;
  readonly #restic: Restic;
  readonly #file: string;
  readonly #keyFile: string;
  #job: Kind | null = null;
  /** One was asked for, whatever the time. */
  #asked = false;
  /** Setups run one after the other. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(deps: BackupDeps) {
    this.#deps = deps;
    this.#env = deps.env ?? process.env;
    this.#restic = deps.restic ?? resticRunner(this.#env.CAIRN_RESTIC_BIN || "restic");
    this.#file = path.join(deps.serverDir, "backups.json");
    this.#keyFile = path.join(deps.serverDir, "backup.key");
  }

  /** What GET /api/alerts needs to know. */
  forAlerts(): { configured: boolean; remind: boolean; since: string | null } {
    const setup = this.#current();
    return {
      configured: setup !== null,
      remind: this.#read().remind,
      since: setup?.since ?? null,
    };
  }

  /**
   * The off-site copy's log. A `fixed` server always has to have one. Otherwise it's only there if
   * somebody set the copy up (deploy/installer/offsite.ps1).
   */
  offsite(): (() => OffsiteStatus | null) | undefined {
    const setup = this.#current();
    if (!setup) return undefined;
    const log = offsiteLog(setup);
    return setup.fixed || existsSync(log) ? () => readOffsiteStatus(log) : undefined;
  }

  status(): BackupsPayload {
    const { db } = this.#deps.conn;
    const setup = this.#current();
    const last = (kind: Kind) =>
      setup ? backupHistory(db, kind, setup.since).lastSuccessAt : null;
    return {
      state: setup ? (setup.fixed ? "fixed" : "on") : "off",
      // A repository somewhere else can have a password in its address.
      folder: setup && path.isAbsolute(setup.folder) ? setup.folder : null,
      running: this.#job === "backup" || this.#asked,
      last_at: last("backup"),
      checked_at: last("backup_check"),
      remind: this.#read().remind,
      only_folder: this.#onlyFolder(),
    };
  }

  #onlyFolder(): BackupsPayload["only_folder"] {
    const { onlyFolder, dataDir } = this.#deps;
    if (!onlyFolder) return null;
    return { ...onlyFolder, same_drive: driveOf(onlyFolder.folder) === driveOf(dataDir) };
  }

  /** The key, if backups were set up in Settings. */
  key(): string | null {
    const setup = this.#current();
    return setup && !setup.fixed ? readFileSync(this.#keyFile, "utf8") : null;
  }

  setRemind(remind: boolean): void {
    this.#write({ ...this.#read(), remind });
  }

  /**
   * Sets backups up, or moves them to another folder, and starts one. Says why if it can't; then
   * everything is as it was.
   */
  async setUp(input: { folder: string; key?: string }, now: () => Date): Promise<Refusal | null> {
    const result = this.#turn.then(() => this.#setUp(input, now));
    this.#turn = result.catch(() => {});
    const refusal = await result;
    if (refusal === null) {
      this.#asked = true;
      this.tick(now);
    }
    return refusal;
  }

  /** Called every minute by the scheduler. A backup and a check never run at the same time. */
  readonly tick = (now: () => Date): void => {
    if (this.#job) return;
    const setup = this.#current();
    if (!setup) return;
    const { db } = this.#deps.conn;
    const at = now();
    // With the clock set back to before it, `since` would hide what's being recorded.
    const since =
      setup.since !== null && Date.parse(setup.since) > at.getTime() ? null : setup.since;
    if (this.#asked || isBackupDue(db, at, since)) this.#job = "backup";
    else if (isCheckDue(db, at, since)) this.#job = "backup_check";
    else return;
    if (this.#job === "backup") this.#asked = false;
    void this.#run(this.#job, setup, now);
  };

  /** Never fails: it's recorded and logged. */
  async #run(kind: Kind, setup: Setup, now: () => Date): Promise<void> {
    const { conn, log } = this.#deps;
    const name = kind === "backup" ? "backup" : "backup check";
    const started = now();
    let ok = false;
    try {
      await (kind === "backup" ? this.#backUp(setup) : this.#check(setup));
      ok = true;
      log.info(`${name} done`, { duration_ms: now().getTime() - started.getTime() });
    } catch (err) {
      log.error(`${name} failed`, errorFields(err));
    }
    try {
      conn.db
        .insert(appEvents)
        .values({ at: started.toISOString(), kind, payload: JSON.stringify({ ok }) })
        .run();
      this.#job = null;
      // The check after the first backup, or a backup that was asked for in the meantime.
      this.tick(now);
    } catch (err) {
      this.#job = null;
      log.error(`${name} wasn't recorded`, errorFields(err));
    }
  }

  /**
   * Snapshots the database (VACUUM INTO, safe while the server runs), backs it up with restic
   * (encrypted) with the recordings and the certificate, then applies the retention policy.
   * The snapshot file is a transient copy; it's replaced on each run.
   */
  async #backUp(setup: Setup): Promise<void> {
    const { conn, dataDir, serverDir } = this.#deps;
    const stagingDir = path.join(dataDir, "backups", "nightly");
    const snapshot = path.join(stagingDir, "cairn.db");
    const audioDir = path.join(dataDir, "audio");
    const tlsDir = path.join(serverDir, "tls");
    // Next to the database instead of a path of its own: restic keeps and forgets backups by
    // their paths, so another one would leave the backups before it out of that for good.
    const tlsCopy = path.join(stagingDir, "tls");

    mkdirSync(stagingDir, { recursive: true });
    rmSync(snapshot, { force: true });
    rmSync(tlsCopy, { recursive: true, force: true });
    try {
      conn.sqlite.prepare("VACUUM INTO ?").run(snapshot);
      if (existsSync(tlsDir)) cpSync(tlsDir, tlsCopy, { recursive: true });
      const paths = [stagingDir, ...(existsSync(audioDir) ? [audioDir] : [])];
      // A PC that was turned off during a backup leaves a lock, which would stop every one after it.
      if (!setup.fixed) await this.#call(setup.env, ["unlock", "--quiet"]);
      await this.#call(setup.env, ["backup", "--tag", "cairn", "--quiet", ...paths]);
      await this.#call(setup.env, ["forget", "--tag", "cairn", ...KEEP, "--prune", "--quiet"]);
    } finally {
      rmSync(tlsCopy, { recursive: true, force: true });
    }
  }

  /** Takes the database out of the newest backup and looks whether it's whole, and Cairn's. */
  async #check(setup: Setup): Promise<void> {
    const dir = path.join(this.#deps.dataDir, "backups", "check");
    const copy = path.join(dir, "cairn.db");
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    try {
      const list = z
        .array(z.object({ id: z.string(), time: z.string(), paths: z.array(z.string()) }))
        .parse(JSON.parse(await this.#call(setup.env, ["snapshots", "--tag", "cairn", "--json"])));
      const newest = list.toSorted((a, b) => Date.parse(b.time) - Date.parse(a.time))[0];
      const staged = newest?.paths.find((p) => /[\\/]nightly$/.test(p));
      if (!newest || !staged) throw new Error("There's no backup with a database");
      // As restic writes it: C:\data is /C/data.
      const inside = staged.replace(/^([A-Za-z]):/, "/$1").replaceAll("\\", "/");
      // Only the contents: a restore also sets the file's owner, which the service's account can't.
      await this.#call(setup.env, ["dump", newest.id, `${inside}/cairn.db`, "--target", copy]);
      const sqlite = new Database(copy, { readonly: true, fileMustExist: true });
      try {
        const integrity = sqlite.pragma("integrity_check", { simple: true });
        if (integrity !== "ok") throw new Error("The database in the backup is damaged");
        const table = sqlite
          .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'settings'")
          .get();
        if (!table) throw new Error("The database in the backup isn't Cairn's");
      } finally {
        sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  #call(env: NodeJS.ProcessEnv, args: string[], timeout = 30 * MINUTE): Promise<string> {
    const cache = path.join(this.#deps.dataDir, "restic-cache");
    // Leave the CPU to games.
    return this.#restic([...args, "--cache-dir", cache], {
      env: { ...env, GOMAXPROCS: "2" },
      timeout,
    });
  }

  async #setUp(
    { folder: wanted, key }: { folder: string; key?: string },
    now: () => Date,
  ): Promise<Refusal | null> {
    const { onlyFolder } = this.#deps;
    if (this.#fixed() || (onlyFolder && wanted !== onlyFolder.folder)) return "fixed";
    const saved = this.#read();
    const current = this.#current();
    if (!current && !key) return "key_missing";
    if (current && key && key !== this.key()) return "other_key";
    const refusal = this.#refuseFolder(wanted);
    if (refusal) return refusal;

    const folder = path.resolve(wanted);
    // A first key gets its name once there's something it opens.
    const keyFile = current ? this.#keyFile : `${this.#keyFile}.new`;
    if (!current && key) writeFileSync(keyFile, key, { mode: 0o600, flush: true });
    try {
      const env = this.#envFor(folder, keyFile);
      let there = hasRepository(folder);
      if (there && !(await this.#opens(env))) {
        if (saved.pending !== folder || !clearHalfMade(folder)) return "folder_has_backups";
        there = false;
      }
      if (!there) {
        this.#write({ ...this.#read(), pending: folder });
        try {
          await this.#call(env, ["init", "--quiet"], 2 * MINUTE);
        } catch (err) {
          clearHalfMade(folder);
          this.#write({ ...this.#read(), pending: null });
          throw err;
        }
      }
      if (!current) renameSync(keyFile, this.#keyFile);
      this.#write({
        folder,
        remind: this.#read().remind,
        since: current?.folder === folder ? current.since : now().toISOString(),
        pending: null,
      });
      this.#deps.log.info(current ? "backup folder changed" : "backups set up");
      return null;
    } finally {
      if (!current) rmSync(keyFile, { force: true });
    }
  }

  #refuseFolder(folder: string): Refusal | null {
    // On Windows, "\\folder" counts as absolute too, on whichever drive is the current one.
    const { root } = path.parse(folder);
    if (!path.isAbsolute(folder) || (process.platform === "win32" && root.length === 1)) {
      return "folder_missing";
    }
    try {
      if (!statSync(folder).isDirectory()) return "folder_missing";
    } catch (err) {
      const denied =
        err instanceof Error && "code" in err && /^(EPERM|EACCES)$/.test(String(err.code));
      return denied ? "folder_not_writable" : "folder_missing";
    }
    const { dataDir, serverDir } = this.#deps;
    if (isInside(folder, dataDir) || isInside(folder, serverDir)) return "folder_in_cairn";
    return isWritable(folder) ? null : "folder_not_writable";
  }

  async #opens(env: NodeJS.ProcessEnv): Promise<boolean> {
    try {
      await this.#call(env, ["cat", "config", "--quiet"], 2 * MINUTE);
      return true;
    } catch (err) {
      // restic answered. Otherwise it's missing or took too long, which says nothing about the key.
      if (err instanceof Error && "code" in err && typeof err.code === "number") return false;
      throw err;
    }
  }

  #current(): Setup | null {
    const fixed = this.#fixed();
    if (fixed) return fixed;
    const { folder, since } = this.#read();
    if (folder === null || !existsSync(this.#keyFile)) return null;
    return { fixed: false, folder, since, env: this.#envFor(folder, this.#keyFile) };
  }

  /** The environment's own setup. The password is never read here. */
  #fixed(): Setup | null {
    const { RESTIC_REPOSITORY: folder, RESTIC_PASSWORD, RESTIC_PASSWORD_FILE } = this.#env;
    if (!folder || !(RESTIC_PASSWORD || RESTIC_PASSWORD_FILE)) return null;
    return { fixed: true, folder, since: null, env: this.#env };
  }

  /**
   * restic gets the key's file, never the key, and nothing of an environment that's half set up.
   * Only the computer's name for it stays: restic keeps and forgets backups per computer, and a
   * container would be a new one after every update (deploy/docker).
   */
  #envFor(folder: string, keyFile: string): NodeJS.ProcessEnv {
    const rest = Object.entries(this.#env).filter(
      ([name]) => !/^RESTIC_/i.test(name) || name === "RESTIC_HOST",
    );
    return {
      ...Object.fromEntries(rest),
      RESTIC_REPOSITORY: folder,
      RESTIC_PASSWORD_FILE: keyFile,
    };
  }

  #read(): Saved {
    const none: Saved = { folder: null, remind: true, since: null, pending: null };
    if (!existsSync(this.#file)) return none;
    const text = readFileSync(this.#file, "utf8");
    try {
      return Saved.parse(JSON.parse(text));
    } catch {
      return none;
    }
  }

  #write(value: Saved): void {
    writeWhole(this.#file, JSON.stringify(value));
  }
}

/** The off-site copy's last runs, from its log (SPEC §6). */
export type OffsiteStatus = {
  /** The last run: when, and whether it copied. Null if it never ran. */
  last: { at: string; ok: boolean } | null;
  /** The last run that copied. */
  lastOkAt: string | null;
};

/**
 * Reads the log of backup-offsite.ps1 (deploy/windows) or offsite.ps1 (deploy/installer): one line a
 * run, "<local time> copied (...)" or "<local time> <why it failed>". The times have no offset; the
 * server runs on the same PC, so they're read as local time.
 */
export function parseOffsiteLog(text: string): OffsiteStatus {
  let last: OffsiteStatus["last"] = null;
  let lastOkAt: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d) (.*)$/.exec(line.trim());
    if (!m?.[1]) continue;
    const at = new Date(m[1]);
    if (Number.isNaN(at.getTime())) continue;
    const ok = m[2]?.startsWith("copied") ?? false;
    last = { at: at.toISOString(), ok };
    if (ok) lastOkAt = last.at;
  }
  return { last, lastOkAt };
}

/**
 * Both scripts log next to the backup folder: D:\Backup\cairn-offsite.log for
 * D:\Backup\Cairn\restic, and D:\Cairn backup-offsite.log for D:\Cairn backup.
 */
function offsiteLog({ fixed, folder }: Pick<Setup, "fixed" | "folder">): string {
  return fixed
    ? path.join(path.dirname(path.dirname(folder)), "cairn-offsite.log")
    : `${path.resolve(folder)}-offsite.log`;
}

/** Null when there's no log yet. */
function readOffsiteStatus(file: string): OffsiteStatus | null {
  try {
    return parseOffsiteLog(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
