import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AlertsResponse,
  Backups,
  ChangesResponse,
  ErrorResponse,
  HomeNetworkResponse,
  PairResponse,
  ServerStatus,
  type DeviceKind,
} from "@cairn/shared";
import { createApp, type AppDeps } from "./app.ts";
import { BackupService, resticRunner, type BackupDeps, type Restic } from "./backup.ts";
import { loadCertificate } from "./certificate.ts";
import { openDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";
import { appEvents, tasks } from "./db/schema.ts";
import { createSetupKey } from "./devices.ts";
import { GoogleCalendar } from "./google.ts";
import { serveHomeNetwork } from "./home-network.ts";
import { silentLog } from "./test-helpers.ts";

const KEY = "ABCD-EFGH-JKMN-PQRS-TVWX-2345";
const OTHER_KEY = "2345-ABCD-EFGH-JKMN-PQRS-TVWX";
const DAY = 24 * 3600_000;

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).toReversed()) undo();
});

/** Where a request comes from; the desktop app on the server's PC by default. */
type From = { env?: object; headers?: Record<string, string>; token?: string };

type Call = { args: string[]; env: NodeJS.ProcessEnv };

const exit = (code: number) => Object.assign(new Error(`exit ${code}`), { code });

/** As much of restic as Cairn uses, with files a test can look at. */
function fakeRestic() {
  const calls: Call[] = [];
  /** Waits before a command answers, or makes it fail. */
  const before: { [command: string]: (() => Promise<void>) | undefined } = {};
  const run: Restic = async (args, { env }) => {
    calls.push({ args, env });
    const repo = env.RESTIC_REPOSITORY ?? "";
    const password = env.RESTIC_PASSWORD_FILE
      ? readFileSync(env.RESTIC_PASSWORD_FILE, "utf8")
      : (env.RESTIC_PASSWORD ?? "");
    const file = (name: string) => path.join(repo, name);
    const command = args[0] ?? "";
    if (command === "init") {
      if (existsSync(file("config")) || existsSync(file("keys/1"))) throw exit(1);
      for (const dir of ["keys", "snapshots"]) mkdirSync(file(dir), { recursive: true });
      writeFileSync(file("keys/1"), password);
      await before.init?.();
      writeFileSync(file("config"), "config");
      return "";
    }
    await before[command]?.();
    if (!existsSync(file("config"))) throw exit(10);
    if (readFileSync(file("keys/1"), "utf8") !== password) throw exit(12);
    const all = () => readdirSync(file("snapshots")).toSorted();
    if (command === "backup") {
      const staged = args.find((arg) => arg.endsWith("nightly")) ?? "";
      const id = String(all().length + 1);
      mkdirSync(file(`snapshots/${id}`));
      for (const name of readdirSync(staged, { recursive: true, encoding: "utf8" })) {
        if (/\.(db|pem)$/.test(name)) {
          copyFileSync(path.join(staged, name), file(`snapshots/${id}/${path.basename(name)}`));
        }
      }
      writeFileSync(file(`snapshots/${id}/path`), staged);
    }
    if (command === "snapshots") {
      return JSON.stringify(
        all().map((id) => ({
          id,
          time: new Date(Number(id) * 1000).toISOString(),
          paths: [readFileSync(file(`snapshots/${id}/path`), "utf8")],
        })),
      );
    }
    if (command === "dump") {
      expect(args[2]).toMatch(/^\/.*\/nightly\/cairn\.db$/);
      copyFileSync(file(`snapshots/${args[1]}/cairn.db`), args[args.indexOf("--target") + 1] ?? "");
    }
    return "";
  };
  return {
    run,
    calls,
    before,
    count: (name: string) => calls.filter((c) => c.args[0] === name).length,
  };
}

const direct = (extra: object = {}) => ({
  incoming: { socket: { remoteAddress: "127.0.0.1", ...extra } } as never,
});

async function setup(
  options: Pick<BackupDeps, "env" | "restic" | "onlyFolder"> & { app?: Partial<AppDeps> } = {},
) {
  const root = mkdtempSync(path.join(tmpdir(), "cairn-backup-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
  const make = (name: string) => {
    const dir = path.join(root, name);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  const dataDir = make("data");
  const serverDir = make("server");
  const conn = openDatabase(path.join(dataDir, "cairn.db"));
  runMigrations(conn, { snapshotDir: null });
  cleanup.push(() => conn.sqlite.close());

  let current = new Date("2027-01-11T15:00:00.000Z");
  const now = () => current;
  const lines: string[] = [];
  const write = (msg: string, fields?: object) => {
    lines.push(JSON.stringify({ msg, ...fields }));
  };
  const log = { info: write, warn: write, error: write };
  const fake = fakeRestic();
  const deps: BackupDeps = {
    conn,
    log,
    dataDir,
    serverDir,
    onlyFolder: options.onlyFolder,
    env: options.env ?? {},
    restic: options.restic ?? fake.run,
  };
  const backups = new BackupService(deps);
  const app = createApp({
    db: conn.db,
    log,
    corsOrigins: [],
    now,
    backups,
    interfaces: () => [],
    ...options.app,
  });

  const join = async (kind: DeviceKind) => {
    const paired = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: createSetupKey(conn.db, now()), name: "Device", kind }),
    });
    return PairResponse.parse(await paired.json()).token;
  };
  const token = await join("desktop");
  const call = (method: string, url: string, body?: object, from: From = {}) =>
    app.request(
      url,
      {
        method,
        headers: {
          Authorization: `Bearer ${from.token ?? token}`,
          "Content-Type": "application/json",
          ...from.headers,
        },
        body: body && JSON.stringify(body),
      },
      from.env ?? direct(),
    );
  const put = async (folder: string, key?: string) => {
    const res = await call("PUT", "/api/backups", { folder, key });
    const json: unknown = await res.json();
    return res.ok ? Backups.parse(json) : [res.status, ErrorResponse.parse(json).error];
  };
  const status = async () =>
    ServerStatus.parse(await (await call("GET", "/api/server/status")).json());
  const alerts = async () =>
    AlertsResponse.parse(await (await call("GET", "/api/alerts")).json()).alerts;
  const events = () =>
    conn.db
      .select()
      .from(appEvents)
      .all()
      .map((e) => `${e.kind} ${e.payload}`);
  /** Until there are this many results. */
  const recorded = (count: number) =>
    vi.waitFor(() => expect(events()).toHaveLength(count), { timeout: 60_000, interval: 5 });
  return {
    root,
    make,
    dataDir,
    serverDir,
    conn,
    deps,
    backups,
    app,
    token,
    join,
    call,
    put,
    status,
    alerts,
    events,
    recorded,
    fake,
    lines,
    now,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

type Setup = Awaited<ReturnType<typeof setup>>;
const savedFiles = (s: Setup) => readdirSync(s.serverDir).toSorted();

const OFF = {
  state: "off",
  folder: null,
  running: false,
  last_at: null,
  checked_at: null,
  remind: true,
  only_folder: null,
};

describe("setting backups up", () => {
  it("makes a backup at once, checks it, and says so", async () => {
    const s = await setup();
    expect((await s.status()).backups).toEqual(OFF);
    const folder = s.make("backups");
    expect(await s.put(folder, KEY)).toEqual({ ...OFF, state: "on", folder, running: true });
    await s.recorded(2);
    expect(s.events()).toEqual(['backup {"ok":true}', 'backup_check {"ok":true}']);
    const at = s.now().toISOString();
    expect((await s.status()).backups).toEqual({
      ...OFF,
      state: "on",
      folder,
      last_at: at,
      checked_at: at,
    });
    expect(savedFiles(s)).toEqual(["backup.key", "backups.json"]);
    expect(readFileSync(path.join(s.serverDir, "backup.key"), "utf8")).toBe(KEY);
    expect(await (await s.call("GET", "/api/backups/key")).json()).toEqual({ key: KEY });
  });

  it("gives restic the key's file only, and never writes the key anywhere else", async () => {
    // Half set up in the environment, which is as good as not.
    const s = await setup({
      env: { RESTIC_PASSWORD: "inherited", RESTIC_KEY_HINT: "x", RESTIC_HOST: "cairn", A: "b" },
    });
    await s.put(s.make("backups"), KEY);
    await s.recorded(2);
    await s.put(s.make("second"), OTHER_KEY);
    s.fake.before.backup = () => Promise.reject(new Error("exit 1"));
    await s.put(s.make("third"));
    await s.recorded(3);
    for (const { args, env } of s.fake.calls) {
      expect(args.join(" ")).not.toContain(KEY);
      expect(JSON.stringify(env)).not.toContain(KEY);
      expect(env).not.toHaveProperty("RESTIC_PASSWORD");
      expect(env).not.toHaveProperty("RESTIC_KEY_HINT");
      // Restic cleans up backups per computer, so a container keeps one name (deploy/docker).
      expect(env.RESTIC_HOST).toBe("cairn");
      expect(env).toMatchObject({ A: "b", GOMAXPROCS: "2" });
    }
    expect(s.lines.length).toBeGreaterThan(3);
    expect(s.lines.join("\n")).not.toMatch(new RegExp(`${KEY}|${OTHER_KEY}`));
  });

  it("refuses what it can't use, and nothing changes", async () => {
    const s = await setup();
    const file = path.join(s.root, "file.txt");
    writeFileSync(file, "x");
    const folder = s.make("backups");
    expect(await s.put(folder)).toEqual([400, "key_missing"]);
    expect(await s.put(path.join(s.root, "nowhere"), KEY)).toEqual([400, "folder_missing"]);
    expect(await s.put(file, KEY)).toEqual([400, "folder_missing"]);
    expect(await s.put("backups", KEY)).toEqual([400, "folder_missing"]);
    expect(await s.put(s.dataDir, KEY)).toEqual([400, "folder_in_cairn"]);
    expect(await s.put(s.make("data/audio"), KEY)).toEqual([400, "folder_in_cairn"]);
    expect(await s.put(s.make("server/x"), KEY)).toEqual([400, "folder_in_cairn"]);
    expect(await s.put(folder, "abcd")).toEqual([400, "invalid_request"]);
    expect(readdirSync(folder)).toEqual([]);
    expect(savedFiles(s)).toEqual(["x"]);
    expect(s.fake.calls).toEqual([]);
    expect((await s.status()).backups).toEqual(OFF);
    expect((await s.call("GET", "/api/backups/key")).status).toBe(404);
  });

  it.runIf(process.platform === "win32")("refuses a folder it can't write to", async () => {
    const s = await setup();
    const folder = s.make("backups");
    // Everyone (S-1-1-0): no new files.
    const deny = (...args: string[]) =>
      execFileSync("icacls", [folder, ...args], { stdio: "ignore" });
    deny("/deny", "*S-1-1-0:(WD)");
    try {
      expect(await s.put(folder, KEY)).toEqual([400, "folder_not_writable"]);
    } finally {
      deny("/remove:d", "*S-1-1-0");
    }
    expect(s.fake.calls).toEqual([]);
    expect(savedFiles(s)).toEqual([]);
  });

  it("keeps one key", async () => {
    const s = await setup();
    const first = s.make("first");
    await s.put(first, KEY);
    await s.recorded(2);
    const before = readFileSync(path.join(s.serverDir, "backups.json"), "utf8");
    expect(await s.put(s.make("second"), OTHER_KEY)).toEqual([409, "other_key"]);
    expect(readFileSync(path.join(s.serverDir, "backups.json"), "utf8")).toBe(before);
    expect(readdirSync(path.join(s.root, "second"))).toEqual([]);
    expect(await s.put(first, KEY)).toMatchObject({ state: "on", folder: first });
  });

  it("moves to another folder, and leaves the old one alone", async () => {
    const s = await setup();
    const first = s.make("first");
    const second = s.make("second");
    await s.put(first, KEY);
    await s.recorded(2);
    s.advance(1000);
    // What was done in the old folder says nothing about the new one.
    expect(await s.put(second)).toMatchObject({ folder: second, running: true, last_at: null });
    await s.recorded(4);
    expect(s.events().slice(2)).toEqual(['backup {"ok":true}', 'backup_check {"ok":true}']);
    expect(readdirSync(path.join(first, "snapshots"))).toEqual(["1"]);
    expect(readdirSync(path.join(second, "snapshots"))).toEqual(["1"]);
    expect(await (await s.call("GET", "/api/backups/key")).json()).toEqual({ key: KEY });
  });

  it("uses backups that are already there if the key opens them", async () => {
    const s = await setup();
    const folder = s.make("backups");
    await s.put(folder, KEY);
    await s.recorded(2);
    // The same folder, on a new server.
    const next = await setup({ restic: s.fake.run });
    expect(await next.put(folder, OTHER_KEY)).toEqual([409, "folder_has_backups"]);
    expect(savedFiles(next)).toEqual([]);
    expect(readdirSync(folder).toSorted()).toEqual(["config", "keys", "snapshots"]);
    expect(await next.put(folder, KEY)).toMatchObject({ state: "on", folder });
    await next.recorded(2);
    expect(s.fake.count("init")).toBe(1);
    expect(readdirSync(path.join(folder, "snapshots"))).toEqual(["1", "2"]);
  });

  it("starts over after an interrupted first setup, with another key too", async () => {
    const s = await setup();
    const folder = s.make("backups");
    s.fake.before.init = () => new Promise(() => {});
    void s.put(folder, KEY);
    await vi.waitFor(() => expect(readdirSync(path.join(folder, "keys"))).toEqual(["1"]));

    // The server starts again.
    s.fake.before.init = undefined;
    const again = new BackupService(s.deps);
    expect(again.status()).toEqual(OFF);
    expect(await again.setUp({ folder, key: OTHER_KEY }, s.now)).toBeNull();
    await s.recorded(2);
    expect(again.status()).toMatchObject({ state: "on", folder });
    expect(again.key()).toBe(OTHER_KEY);
    expect(savedFiles(s)).toEqual(["backup.key", "backups.json"]);
  });

  it("cleans up when restic fails, so it can be tried again", async () => {
    const s = await setup();
    const folder = s.make("backups");
    s.fake.before.init = () => Promise.reject(new Error("disk full"));
    expect(await s.put(folder, KEY)).toEqual([500, "internal"]);
    expect((await s.status()).backups).toEqual(OFF);
    expect(savedFiles(s)).toEqual(["backups.json"]);
    s.fake.before.init = undefined;
    expect(await s.put(folder, OTHER_KEY)).toMatchObject({ state: "on" });
  });

  it("makes one repository when it's asked twice at the same time", async () => {
    const s = await setup();
    const folder = s.make("backups");
    const both = await Promise.all([s.put(folder, KEY), s.put(folder, OTHER_KEY)]);
    expect(both[0]).toMatchObject({ state: "on" });
    expect(both[1]).toEqual([409, "other_key"]);
    expect(s.fake.count("init")).toBe(1);
  });

  it("remembers whether to be reminded, before and after", async () => {
    const s = await setup();
    s.advance(8 * DAY);
    expect((await s.alerts()).map((a) => a.id)).toEqual(["backup_not_configured"]);
    const res = await s.call("PATCH", "/api/backups", { remind: false });
    expect(Backups.parse(await res.json())).toEqual({ ...OFF, remind: false });
    expect(await s.alerts()).toEqual([]);
    expect(await s.put(s.make("backups"), KEY)).toMatchObject({ state: "on", remind: false });
  });
});

describe("the recovery key and the folder", () => {
  it("are only for a desktop app on the server's own PC", async () => {
    const s = await setup();
    const folder = s.make("backups");
    const phone = await s.join("phone");
    const elsewhere: From[] = [
      { env: {} },
      { env: { incoming: { socket: { remoteAddress: "192.168.1.30" } } } },
      { env: direct({ encrypted: true }) },
      { headers: { "X-Forwarded-For": "100.64.0.2" } },
      { headers: { "Tailscale-User-Login": "someone" } },
      { headers: { Forwarded: "for=100.64.0.2" } },
      { token: phone },
    ];
    const tryAll = async () => {
      for (const from of elsewhere) {
        for (const res of [
          await s.call("PUT", "/api/backups", { folder, key: KEY }, from),
          await s.call("GET", "/api/backups/key", undefined, from),
        ]) {
          expect(res.status).toBe(403);
          expect(ErrorResponse.parse(await res.json()).error).toBe("only_on_the_pc");
        }
      }
      const url = "http://pc.example.ts.net/api/backups/key";
      expect((await s.call("GET", url)).status).toBe(403);
    };
    await tryAll();
    expect(readdirSync(folder)).toEqual([]);
    expect(savedFiles(s)).toEqual([]);
    await s.put(folder, KEY);
    await tryAll();
    const mapped = { incoming: { socket: { remoteAddress: "::ffff:127.0.0.1" } } };
    expect((await s.call("GET", "/api/backups/key", undefined, { env: mapped })).status).toBe(200);
  });

  it("of a server in a container are for any PC, but the key for none", async () => {
    const s = await setup({ app: { inContainer: true } });
    const folder = s.make("backups");
    const from: From = { env: { incoming: { socket: { remoteAddress: "192.168.1.30" } } } };
    const phone = { ...from, token: await s.join("phone") };
    const set = (who: From) => s.call("PUT", "/api/backups", { folder, key: KEY }, who);
    expect((await set(phone)).status).toBe(403);
    expect((await set(from)).status).toBe(200);
    for (const who of [phone, from]) {
      expect((await s.call("GET", "/api/backups/key", undefined, who)).status).toBe(403);
    }
    // `docker exec cairn key` reads it there.
    expect(s.backups.key()).toBe(KEY);
  });

  it("are only for the server's own PC, though any PC may do the rest", async () => {
    const s = await setup();
    const body = { folder: s.make("backups"), key: KEY };
    const from: From = { env: { incoming: { socket: { remoteAddress: "192.168.1.30" } } } };
    expect((await s.call("PUT", "/api/backups", body, from)).status).toBe(403);
    expect(readdirSync(body.folder)).toEqual([]);
    expect((await s.call("PUT", "/api/backups", body)).status).toBe(200);
    expect((await s.call("GET", "/api/backups/key", undefined, from)).status).toBe(403);
  });

  it("can be one folder only, chosen outside of the container", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "cairn-only-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
    const s = await setup({ onlyFolder: { folder: root, name: "./backups" } });
    const only_folder = { folder: root, name: "./backups", same_drive: true };
    expect((await s.status()).backups).toEqual({ ...OFF, only_folder });
    expect(await s.put(s.make("elsewhere"), KEY)).toEqual([409, "fixed"]);
    expect(await s.put(root, KEY)).toMatchObject({ state: "on", folder: root, only_folder });
  });

  it("don't go through the home network's port, not even from the PC itself", async () => {
    const s = await setup();
    await s.put(s.make("backups"), KEY);
    const free = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => free.once("listening", resolve));
    const { port } = free.address() as AddressInfo;
    await new Promise((resolve) => free.close(resolve));
    const home = serveHomeNetwork({
      fetch: s.app.fetch,
      port,
      certificate: loadCertificate(s.serverDir, s.now()),
      log: silentLog,
      hostname: "127.0.0.1",
      addresses: () => ["127.0.0.1"],
    });
    cleanup.push(home.close);
    await vi.waitFor(() => expect(home.info().urls).toHaveLength(1));
    const status = await new Promise((resolve, reject) => {
      const options = {
        rejectUnauthorized: false,
        agent: false,
        headers: { Authorization: `Bearer ${s.token}` },
      } as const;
      https
        .get(`https://127.0.0.1:${port}/api/backups/key`, options, (res) => {
          res.resume();
          resolve(res.statusCode);
        })
        .on("error", reject);
    });
    expect(status).toBe(403);
  });
});

describe("the check", () => {
  it("runs again after 30 days, never during a backup", async () => {
    const s = await setup();
    await s.put(s.make("backups"), KEY);
    await s.recorded(2);
    const slow = Promise.withResolvers<void>();
    s.fake.before.backup = () => slow.promise;
    s.advance(30 * DAY);
    s.backups.tick(s.now);
    s.backups.tick(s.now);
    await vi.waitFor(() => expect(s.fake.count("backup")).toBe(2));
    expect(s.backups.status().running).toBe(true);
    expect(s.fake.count("dump")).toBe(1);
    slow.resolve();
    await s.recorded(4);
    expect(s.fake.count("dump")).toBe(2);
  });

  it("reports a damaged copy, cleans up, and tries again a day later", async () => {
    const s = await setup();
    const folder = s.make("backups");
    s.fake.before.dump = () => {
      const file = path.join(folder, "snapshots", "1", "cairn.db");
      writeFileSync(file, readFileSync(file).fill(7, 100, 20_000));
      return Promise.resolve();
    };
    await s.put(folder, KEY);
    await s.recorded(2);
    expect(s.events()[1]).toBe('backup_check {"ok":false}');
    expect(existsSync(path.join(s.dataDir, "backups", "check"))).toBe(false);
    expect((await s.status()).backups.checked_at).toBeNull();
    expect(await s.alerts()).toEqual([
      {
        id: "backup_failed",
        message: "The last backup couldn't be opened.",
        since: s.now().toISOString(),
      },
    ]);
    s.fake.before.dump = undefined;
    // After the next night's backup.
    s.advance(DAY + 10 * 3600_000);
    s.backups.tick(s.now);
    await s.recorded(4);
    expect(s.events().slice(2)).toEqual(['backup {"ok":true}', 'backup_check {"ok":true}']);
    expect(await s.alerts()).toEqual([]);
    expect(existsSync(path.join(s.dataDir, "backups", "check"))).toBe(false);
  });

  it("only takes a Cairn database", async () => {
    const s = await setup();
    const folder = s.make("backups");
    s.fake.before.dump = () => {
      const file = path.join(folder, "snapshots", "1", "cairn.db");
      rmSync(file);
      new Database(file).exec("CREATE TABLE other (id)").close();
      return Promise.resolve();
    };
    await s.put(folder, KEY);
    await s.recorded(2);
    expect(s.events()[1]).toBe('backup_check {"ok":false}');
  });
});

describe("a backup", () => {
  it("has the certificate, and no copy of it stays behind", async () => {
    const s = await setup();
    loadCertificate(s.serverDir, s.now());
    const folder = s.make("backups");
    await s.put(folder, KEY);
    await s.recorded(2);
    const inBackup = readFileSync(path.join(folder, "snapshots", "1", "home-network.pem"), "utf8");
    expect(inBackup).toBe(readFileSync(path.join(s.serverDir, "tls", "home-network.pem"), "utf8"));
    expect(readdirSync(path.join(s.dataDir, "backups", "nightly"))).toEqual(["cairn.db"]);
  });
});

describe("the off-site copy of backups that are set up in Settings", () => {
  it("counts once it was set up", async () => {
    const s = await setup();
    const folder = s.make("backups");
    await s.put(folder, KEY);
    await s.recorded(2);
    expect((await s.status()).leaves).toEqual([]);
    expect(await s.alerts()).toEqual([]);

    // offsite.ps1 logs next to the folder.
    const log = `${folder}-offsite.log`;
    writeFileSync(log, "2027-01-10T21:30:02 copied (robocopy 1)\n");
    expect((await s.status()).leaves).toEqual([{ id: "offsite_backup", on: true }]);
    appendFileSync(log, "2027-01-10T21:31:02 failed (robocopy 16)\n");
    expect((await s.alerts()).map((a) => a.id)).toEqual(["offsite_failed"]);

    // The copy is of the folder from before.
    s.advance(1000);
    await s.put(s.make("elsewhere"));
    await s.recorded(4);
    expect((await s.status()).leaves).toEqual([]);
  });
});

describe("backups that are set up in the environment", () => {
  it("run as before, can't be changed, and are checked", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "cairn-fixed-"));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const repo = path.join(root, "a", "restic");
    mkdirSync(path.join(repo, "keys"), { recursive: true });
    mkdirSync(path.join(repo, "snapshots"));
    writeFileSync(path.join(repo, "keys", "1"), "test-value");
    writeFileSync(path.join(repo, "config"), "config");
    const env = { RESTIC_REPOSITORY: repo, RESTIC_PASSWORD: "test-value" };
    const s = await setup({ env });
    expect((await s.status()).backups).toEqual({ ...OFF, state: "fixed", folder: repo });
    expect((await s.status()).leaves).toEqual([]);

    expect(await s.put(s.make("backups"), KEY)).toEqual([409, "fixed"]);
    expect((await s.call("GET", "/api/backups/key")).status).toBe(404);
    expect(savedFiles(s)).toEqual([]);

    s.backups.tick(s.now);
    await s.recorded(2);
    expect(s.fake.calls.map((c) => c.args[0])).toEqual(["backup", "forget", "snapshots", "dump"]);
    for (const call of s.fake.calls) expect(call.env).toEqual({ ...env, GOMAXPROCS: "2" });
    expect((await s.status()).backups.checked_at).toBe(s.now().toISOString());

    // Here there always has to be an off-site copy.
    expect((await s.alerts()).map((a) => a.id)).toEqual(["offsite_missing"]);
    const log = path.join(root, "cairn-offsite.log");
    writeFileSync(log, "2027-01-10T21:30:02 Drive folder not found\n");
    expect((await s.status()).leaves).toEqual([{ id: "offsite_backup", on: false }]);
    writeFileSync(log, "2027-01-10T21:30:02 copied (robocopy 1)\n");
    expect((await s.status()).leaves).toEqual([{ id: "offsite_backup", on: true }]);
  });

  it("don't show an address that could have a password in it", async () => {
    const s = await setup({
      env: { RESTIC_REPOSITORY: "rest:https://user:pass@example.com/", RESTIC_PASSWORD: "x" },
    });
    expect((await s.status()).backups).toMatchObject({ state: "fixed", folder: null });
  });
});

describe("GET /api/server/status", () => {
  it("is short on a plain server", async () => {
    const s = await setup();
    expect(await s.status()).toEqual({
      home_network: false,
      disk_encrypted: null,
      backups: OFF,
      leaves: [],
    });
    expect((await s.app.request("/api/server/status")).status).toBe(401);
  });

  it("has everything a server has", async () => {
    const s = await setup({
      app: {
        google: new GoogleCalendar({
          db: openTemporary(),
          log: silentLog,
          client: { clientId: "test-client", clientSecret: "test-value", revoke: true },
          redirectUri: "",
        }),
        parser: () => Promise.resolve([]),
        interfaces: () => ["Ethernet", "Tailscale"],
        diskEncrypted: () => true,
        homeNetwork: () => ({
          urls: ["https://192.168.1.20:4182"],
          certificate_sha256: "ab".repeat(32),
        }),
      },
    });
    expect(await s.status()).toMatchObject({
      home_network: true,
      disk_encrypted: true,
      leaves: [
        { id: "google_calendar", on: false },
        { id: "claude", on: true },
        { id: "tailscale", on: false },
      ],
    });
  });

  it("tells phones where it is in Tailscale, once a PC said so", async () => {
    const s = await setup();
    const phone = await s.join("phone");
    const known = async () => {
      const res = await s.call("GET", "/api/home-network", undefined, { token: phone });
      return HomeNetworkResponse.parse(await res.json()).tailscale_url;
    };
    expect(await known()).toBeNull();
    const url = "https://pc-name.tailnet.ts.net:8443";
    const set = (body: object, from = {}) => s.call("PUT", "/api/tailscale", body, from);
    expect((await set({ url }, { token: phone })).status).toBe(403);
    for (const other of [
      "http://pc-name.tailnet.ts.net",
      "https://pc-name.tailnet.ts.net/path",
      "https://192.168.1.50",
      "https://homeserver",
      "",
    ]) {
      expect((await set({ url: other })).status).toBe(400);
    }
    expect(await known()).toBeNull();

    // A domain of one's own that leads to it isn't Tailscale.
    expect((await set({ url: "https://cairn.example.org" })).status).toBe(200);
    expect(await known()).toBe("https://cairn.example.org");
    expect((await s.status()).leaves).toEqual([]);

    expect((await set({ url })).status).toBe(200);
    expect(await known()).toBe(url);
    expect((await s.status()).leaves).toEqual([{ id: "tailscale", on: true }]);
    // A device that comes through it doesn't change that.
    await s.call("GET", `${url}/api/devices/me`, undefined, { token: phone });
    expect(await known()).toBe(url);

    expect((await set({ url: null })).status).toBe(200);
    expect(await known()).toBeNull();
  });

  it("counts Tailscale as used for 30 days, without waking the other devices", async () => {
    const s = await setup();
    const phone = await s.join("phone");
    const first = await s.call("GET", "/api/changes?since=");
    const { version } = ChangesResponse.parse(await first.json());
    const url = "https://pc.example.ts.net/api/devices/me";
    expect((await s.app.request(url)).status).toBe(401);
    expect((await s.status()).leaves).toEqual([]);

    expect((await s.call("GET", url, undefined, { token: phone })).status).toBe(200);
    expect((await s.status()).leaves).toEqual([{ id: "tailscale", on: true }]);
    const kept = () =>
      s.conn.sqlite.prepare("SELECT value FROM settings WHERE key = 'tailscale'").get();
    const before = kept();
    s.advance(DAY - 1);
    await s.call("GET", url, undefined, { token: phone });
    expect(kept()).toEqual(before);
    const next = ChangesResponse.parse(await (await s.call("GET", "/api/changes?since=")).json());
    expect(next.version).toBe(version);

    s.advance(29 * DAY + 1);
    expect((await s.status()).leaves).toEqual([{ id: "tailscale", on: true }]);
    s.advance(1);
    expect((await s.status()).leaves).toEqual([]);
  });
});

function openTemporary() {
  const conn = openDatabase(":memory:");
  runMigrations(conn, { snapshotDir: null });
  cleanup.push(() => conn.sqlite.close());
  return conn.db;
}

function hasRestic(): boolean {
  try {
    execFileSync("restic", ["version"], { stdio: "ignore", windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

describe.runIf(hasRestic())("with the real restic", () => {
  it("backs up, opens it again, and leaves nothing readable in the folder", async () => {
    // Without this computer's own settings for restic.
    const own = Object.entries(process.env).filter(([name]) => !/^RESTIC_/i.test(name));
    const s = await setup({ env: Object.fromEntries(own), restic: resticRunner("restic") });
    loadCertificate(s.serverDir, s.now());
    const title = "Water the plants on the balcony";
    s.conn.db
      .insert(tasks)
      .values({ id: "task-0001", title, createdAt: s.now().toISOString() })
      .run();
    s.conn.sqlite.pragma("wal_checkpoint(TRUNCATE)");
    expect(readFileSync(path.join(s.dataDir, "cairn.db")).includes(title)).toBe(true);

    const folder = s.make("My backups");
    expect(await s.put(folder, KEY)).toMatchObject({ state: "on" });
    await s.recorded(2);
    expect(s.events()).toEqual(['backup {"ok":true}', 'backup_check {"ok":true}']);
    expect(existsSync(path.join(s.dataDir, "backups", "check"))).toBe(false);

    const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((f) =>
      f.isFile(),
    );
    expect(files.length).toBeGreaterThan(4);
    for (const file of files) {
      expect(file.name).not.toMatch(/cairn/i);
      const bytes = readFileSync(path.join(file.parentPath, file.name));
      expect(bytes.includes(title)).toBe(false);
      expect(bytes.includes(KEY)).toBe(false);
      expect(bytes.includes("PRIVATE KEY")).toBe(false);
    }

    // Another server: only the right key gets in.
    const next = await setup({ env: s.deps.env!, restic: resticRunner("restic") });
    expect(await next.put(folder, OTHER_KEY)).toEqual([409, "folder_has_backups"]);
    expect(await next.put(folder, KEY)).toMatchObject({ state: "on" });
    await next.recorded(2);
    expect(next.events()).toEqual(['backup {"ok":true}', 'backup_check {"ok":true}']);
  }, 120_000);
});
