import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  compareVersions,
  install,
  MESSAGES,
  portsToTry,
  uninstall,
  type Edition,
  type InstallOptions,
  type Slot,
} from "./install.ts";
import type { FirewallRule, ServiceConfig, System } from "./system.ts";

const KEY = "ABCDEFGHJKMNPQRSTVWXYZ23";
const NAME = "cairn-server";

/** Thrown where the power goes out: nothing after it runs, not even going back. */
class PowerCut extends Error {}

let base: string;
let program: string;
let programData: string;
let root: string;
let database: string;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "cairn-install-"));
  program = path.join(base, "Program Files", "Cairn");
  programData = path.join(base, "ProgramData");
  root = path.join(programData, "Cairn");
  database = path.join(root, "data", "people", "1", "cairn.db");
  mkdirSync(programData);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const text = (file: string) => readFileSync(file, "utf8");
const json = (file: string) => JSON.parse(text(file)) as Record<string, unknown>;
const slotDir = (slot: Slot) => path.join(program, `server-${slot}`);
const exe = (slot: Slot) => path.join(slotDir(slot), "cairn-server.exe");
/** The server folder the service runs from. */
const serverDir = () => path.dirname(win.config!.exe);
const copies = () =>
  readdirSync(path.join(root, "data", "before-update"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

/** For the fake below: it stops a test that does something in the wrong order. */
function must(ok: boolean, what: string) {
  if (!ok) throw new Error(`wrong order: ${what}`);
}

/** Every file below a folder with its content, to compare before and after. */
function snapshot(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir, { recursive: true, withFileTypes: true }).map((entry) => {
      const file = path.join(entry.parentPath, entry.name);
      return [path.relative(dir, file), entry.isFile() ? readFileSync(file, "latin1") : "folder"];
    }),
  );
}

/** Windows with one service. The server in a slot is its version.txt; `broken` doesn't answer. */
class FakeWindows implements System {
  time = Date.parse("2027-01-12T10:00:00.000Z");
  config: ServiceConfig | null = null;
  rule: FirewallRule | null = null;
  /** A policy that forbids changing the firewall. */
  policy = false;
  up = false;
  stuck = false;
  taken = new Set<number>();
  admins = true;
  calls: string[] = [];
  /** Call number at which the power goes out. */
  cutAt = Number.POSITIVE_INFINITY;
  dead = false;

  private did(what: string) {
    if (this.dead) throw new PowerCut();
    this.calls.push(what);
    if (this.calls.length >= this.cutAt) {
      this.dead = true;
      throw new PowerCut();
    }
  }
  /** The PC is on again. Windows starts the service if it may. */
  boot() {
    this.dead = false;
    this.cutAt = Number.POSITIVE_INFINITY;
    this.up = false;
    if (this.config?.enabled) this.run();
  }
  private version() {
    return text(path.join(path.dirname(this.config!.exe), "version.txt"));
  }
  /** Like the real server: it opens the database, and a new version changes it. */
  run() {
    must(this.policy || this.ruleIsRight(), "running without its firewall rule");
    this.up = true;
    const was = existsSync(database) ? text(database) : "";
    if (!was.includes(this.version())) writeFileSync(database, `${was}[${this.version()}]`);
    writeFileSync(`${database}-wal`, `wal of ${this.version()}`);
  }

  ruleIsRight() {
    return this.rule?.program === path.join(path.dirname(this.config!.exe), "node.exe");
  }
  openFirewall(rule: FirewallRule) {
    this.did(`firewall ${path.basename(path.dirname(rule.program))}`);
    if (this.policy) throw new Error("not allowed");
    this.rule = rule;
  }
  closeFirewall(id: string) {
    this.did("no firewall");
    if (this.policy) throw new Error("not allowed");
    if (this.rule?.id === id) this.rule = null;
  }

  now = () => new Date(this.time);
  sleep = async (ms: number) => {
    this.time += ms;
  };
  service = () => this.config && { exe: this.config.exe, running: this.up };
  putService(config: ServiceConfig) {
    this.did(`put ${path.basename(path.dirname(config.exe))} ${config.enabled ? "on" : "off"}`);
    this.config = config;
  }
  startService() {
    this.did("start");
    must(this.config?.enabled === true, "started while it's off");
    this.run();
  }
  askToStop() {
    if (this.stuck) return;
    this.did("stop");
    this.up = false;
  }
  deleteService() {
    this.did("delete");
    must(!this.up, "deleted while it runs");
    this.config = null;
  }
  ownedByAdmins = () => this.admins;
  closeFolder(dir: string) {
    this.did(`close ${path.basename(dir)}`);
  }
  letServiceWrite(dir: string) {
    this.did(`write ${path.basename(dir)}`);
  }
  letPersonRead(from: string, logs: string) {
    this.did(`person reads ${path.basename(from)} ${path.basename(logs)}`);
  }
  letPersonTake(file: string) {
    must(json(file).code === KEY, "the person let in before the key is there");
    this.did(`person ${path.basename(file)}`);
  }
  portFree = async (port: number) => {
    this.did(`port ${port}`);
    return !this.taken.has(port);
  };
  healthProblem = async () => {
    this.did("health");
    return this.up && !this.version().includes("broken") ? null : "nobody there";
  };
}

let win: FakeWindows;
let said: string[];
beforeEach(() => {
  win = new FakeWindows();
  said = [];
});

const edition = (version: string): Edition => ({
  name: "Cairn",
  service: NAME,
  port: 4180,
  version: version.replace("broken", ""),
});

/** What the installer does: unpack into the slot that isn't in use, then run setup. */
async function run(version: string, more: Partial<InstallOptions> = {}) {
  const slot: Slot = win.config?.exe === exe("a") ? "b" : "a";
  rmSync(slotDir(slot), { recursive: true, force: true });
  mkdirSync(slotDir(slot), { recursive: true });
  writeFileSync(path.join(slotDir(slot), "version.txt"), version);
  await install(win, {
    edition: edition(version),
    program,
    programData,
    slot,
    say: (line) => said.push(line),
    createKey: () => KEY,
    healthWaitMs: 2000,
    ...more,
  });
}
const remove = () =>
  uninstall(win, {
    edition: edition("1.0.0"),
    program,
    programData,
    say: (line) => said.push(line),
  });

describe("a first install", () => {
  it("sets up the folders, the service and the connect file", async () => {
    await run("1.0.0");
    expect(win.config).toEqual({
      name: NAME,
      displayName: "Cairn server",
      exe: exe("a"),
      enabled: true,
    });
    expect(json(path.join(root, "config.json"))).toEqual({ port: 4180, version: "1.0.0" });
    expect(json(path.join(root, "connect.json"))).toEqual({
      server_url: "http://127.0.0.1:4180",
      code: KEY,
    });
    const xml = text(path.join(slotDir("a"), "cairn-server.xml"));
    expect(xml).toContain(`name="CAIRN_DATA_DIR" value="${path.dirname(database)}"`);
    expect(xml).toContain('name="CAIRN_PORT" value="4180"');
    expect(xml).toContain('name="CAIRN_HOME_PORT" value="4182"');
    expect(xml).toContain('name="CAIRN_HOME_ON_DEMAND" value="1"');
    expect(xml).toContain(`value="${path.join(slotDir("a"), "restic.exe")}"`);
    expect(xml).toContain(`value="${path.join(slotDir("a"), "phone")}"`);
    const google = path.join(slotDir("a"), "google.json");
    expect(xml).toContain(`name="CAIRN_GOOGLE_CLIENT" value="${google}"`);
    const parakeet = path.join(slotDir("a"), "voice", "parakeet-cli.exe");
    expect(xml).toContain(`name="CAIRN_PARAKEET_BIN" value="${parakeet}"`);
    expect(xml).toContain(`name="CAIRN_EXTRAS_DIR" value="${path.join(root, "data", "extras")}"`);
    expect(copies()).toEqual([]);
  });

  it("closes the folder before anything is in it, and lets the person in last", async () => {
    win.closeFolder = (dir) => {
      win.calls.push(`closed with ${readdirSync(dir).length}`);
    };
    await run("1.0.0");
    expect(win.calls.slice(2, 4)).toEqual(["closed with 0", "write data"]);
    expect(win.calls.at(-1)).toBe("person connect.json");
  });

  it("never logs or shows the key", async () => {
    await run("1.0.0");
    expect(text(path.join(root, "logs", "setup.log"))).not.toContain(KEY);
    expect(said.join("\n")).not.toContain(KEY);
  });

  it("takes the service away again when it doesn't start, and keeps the data", async () => {
    await expect(run("1.0.0 broken")).rejects.toThrow(
      MESSAGES.notStarted(path.join(root, "logs", "setup.log")),
    );
    const log = text(path.join(root, "logs", "setup.log"));
    expect(log).toContain("no answer on port 4180: nobody there");
    expect(win.config).toBeNull();
    expect(existsSync(database)).toBe(true);
    expect(existsSync(path.join(root, "connect.json"))).toBe(false);
    await run("1.0.0");
    expect(win.up).toBe(true);
  });
});

/** Nothing has to listen: this fails before it asks. */
const refused = async (port: number) => {
  const signal = AbortSignal.timeout(50);
  const error: unknown = await fetch(`http://127.0.0.1:${port}`, { signal }).catch((e) => e);
  return String((error as Error).cause).includes("bad port");
};

describe("the port", () => {
  it.each([
    [[4180], 4200],
    [[4182], 4200],
    [[4180, 4202], 4210],
  ])("skips ones in use, and 4190: %j", async (taken, port) => {
    win.taken = new Set(taken);
    await run("1.0.0");
    expect(json(path.join(root, "config.json")).port).toBe(port);
  });

  it("stays the same once it has worked", async () => {
    win.taken = new Set([4180]);
    await run("1.0.0");
    win.taken.clear();
    await run("1.1.0");
    expect(json(path.join(root, "config.json"))).toEqual({ port: 4200, version: "1.1.0" });
  });

  it("is chosen again when the first install didn't work", async () => {
    await expect(run("1.0.0 broken")).rejects.toThrow("didn't start");
    win.taken = new Set([4180]);
    await run("1.0.0");
    expect(json(path.join(root, "config.json")).port).toBe(4200);
  });

  it("is never one that fetch and browsers refuse", async () => {
    // Cairn's and Cairn Test's
    const ports = [4180, 4280].flatMap(portsToTry).flatMap((port) => [port, port + 2]);
    expect(ports).toHaveLength(198);
    expect(await refused(4190)).toBe(true);
    const found = await Promise.all(ports.map(async (port) => ((await refused(port)) ? port : 0)));
    expect(found.filter(Boolean)).toEqual([]);
  });

  it("taken by another program stops the install with a message", async () => {
    await run("1.0.0");
    await remove();
    win.taken = new Set([4180]);
    await expect(run("1.0.0")).rejects.toThrow(MESSAGES.portTaken(4180));
    expect(win.config).toBeNull();
  });
});

describe("the firewall rule", () => {
  it("is for the server in use, on the port for phones", async () => {
    win.taken = new Set([4180]);
    await run("1.0.0");
    expect(win.rule).toEqual({
      id: NAME,
      displayName: "Cairn (home network)",
      program: path.join(slotDir("a"), "node.exe"),
      port: 4202,
    });
    await run("1.1.0");
    expect(win.rule?.program).toBe(path.join(slotDir("b"), "node.exe"));
  });

  it("is there again after a repair", async () => {
    await run("1.0.0");
    win.rule = null;
    await run("1.0.0");
    expect(win.ruleIsRight()).toBe(true);
  });

  it("goes back with the old version", async () => {
    await run("1.0.0");
    await expect(run("1.1.0 broken")).rejects.toThrow(MESSAGES.rolledBack);
    expect(win.rule?.program).toBe(path.join(slotDir("a"), "node.exe"));
  });

  it("goes when a first install doesn't work, and with an uninstall", async () => {
    await expect(run("1.0.0 broken")).rejects.toThrow("didn't start");
    expect(win.rule).toBeNull();
    await run("1.0.0");
    await remove();
    expect(win.rule).toBeNull();
  });

  it("isn't needed: without it only phones don't work, and the log says so", async () => {
    win.policy = true;
    await run("1.0.0");
    await run("1.1.0");
    expect(win.up).toBe(true);
    const log = path.join(root, "logs", "setup.log");
    expect(text(log)).toContain("no firewall rule, so phones can't connect: Error: not allowed");
    await remove();
    expect(win.config).toBeNull();
    expect(text(log)).toContain("the firewall rule is still there");
  });
});

/** The message of an install that refuses, and whether it changed anything. */
async function refusal(version: string) {
  const state = () => ({ files: snapshot(programData), config: win.config, up: win.up });
  const before = state();
  win.calls = [];
  const message = await run(version).then(
    () => "",
    (err: Error) => err.message,
  );
  return { message, changed: !isDeepStrictEqual(state(), before) || win.calls.length > 0 };
}

it("goes to another folder if the old one is gone with its drive, and keeps the data", async () => {
  await run("1.0.0");
  win.up = false;
  writeFileSync(exe("a"), "");
  const [gone, wrote] = [program, text(database)];
  program = path.join(base, "Program Files", "Cairn again");
  await expect(run("1.0.0")).rejects.toThrow(MESSAGES.foreign);

  rmSync(gone, { recursive: true });
  await run("1.0.0");
  expect(serverDir()).toBe(slotDir("a"));
  expect(win.up).toBe(true);
  expect(text(database)).toBe(wrote);
  expect(json(path.join(root, "config.json"))).toEqual({ port: 4180, version: "1.0.0" });
});

describe("refusing changes nothing", () => {
  it("a service that runs from elsewhere", async () => {
    win.config = { name: NAME, displayName: "", exe: "C:\\Other\\cairn-server.exe", enabled: true };
    expect(await refusal("1.0.0")).toEqual({ message: MESSAGES.foreign, changed: false });
  });

  it("a data folder that was set up another way", async () => {
    mkdirSync(path.join(root, "data"), { recursive: true });
    writeFileSync(path.join(root, "data", "cairn.db"), "someone's data");
    expect(await refusal("1.0.0")).toEqual({ message: MESSAGES.foreign, changed: false });
  });

  it("a data folder that another account made", async () => {
    mkdirSync(root);
    win.admins = false;
    expect(await refusal("1.0.0")).toEqual({ message: MESSAGES.notOurs(root), changed: false });
  });

  it("an older version over a newer one, also after an uninstall", async () => {
    await run("1.10.0");
    expect(await refusal("1.9.0")).toEqual({ message: MESSAGES.newer, changed: false });
    await remove();
    expect(await refusal("1.9.0")).toEqual({ message: MESSAGES.newer, changed: false });
  });
});

describe("an update", () => {
  beforeEach(() => run("1.0.0"));

  it("copies the databases while nothing runs, then moves the service over", async () => {
    const before = text(database);
    win.calls = [];
    const put = win.putService.bind(win);
    win.putService = (config) => {
      must(!win.up, "copied while it runs");
      must(existsSync(slotDir("a")), "the old version gone before the new one works");
      put(config);
    };
    await run("1.1.0");
    expect(win.calls.filter((c) => !c.startsWith("write") && !c.startsWith("port"))).toEqual([
      "close Cairn",
      "person reads Cairn logs",
      "stop",
      "put server-a off",
      "firewall server-b",
      "put server-b on",
      "start",
      "health",
      "person connect.json",
    ]);
    const [copy] = copies();
    expect(copy).toMatch(/-1\.0\.0$/);
    const folder = path.join(root, "data", "before-update", copy!, "people", "1");
    expect(text(path.join(folder, "cairn.db"))).toBe(before);
    expect(text(path.join(folder, "cairn.db-wal"))).toBe("wal of 1.0.0");
    expect(existsSync(slotDir("a"))).toBe(false);
    expect(text(database)).toBe("[1.0.0][1.1.0]");
  });

  it("puts everything back when the new version doesn't start", async () => {
    const before = snapshot(path.join(root, "data", "people"));
    await expect(run("1.1.0 broken")).rejects.toThrow(MESSAGES.rolledBack);
    expect(snapshot(path.join(root, "data", "people"))).toEqual(before);
    expect(win.config).toMatchObject({ exe: exe("a"), enabled: true });
    expect(win.up).toBe(true);
    expect(json(path.join(root, "config.json")).version).toBe("1.0.0");
    // What the new version made of the data isn't thrown away.
    const folder = path.join(root, "data", "before-update", copies()[0]!);
    expect(text(path.join(folder, "changed", "1", "cairn.db"))).toContain("1.1.0 broken");
  });

  it("brings its own Google client, or none, and going back brings the old server's", async () => {
    const GOOGLE = ' name="CAIRN_GOOGLE_CLIENT"';
    const xml = () => text(path.join(serverDir(), "cairn-server.xml"));
    // As 1.0.2 left it: a server that knows nothing about a client.
    const old = xml()
      .split("\n")
      .filter((line) => !line.includes(GOOGLE))
      .join("\n");
    writeFileSync(path.join(slotDir("a"), "cairn-server.xml"), old);

    await expect(run("1.1.0 broken")).rejects.toThrow(MESSAGES.rolledBack);
    expect(serverDir()).toBe(slotDir("a"));
    expect(xml()).toBe(old);

    // The new one is told where its own would be, whether or not that installer had one.
    await run("1.1.0");
    expect(serverDir()).toBe(slotDir("b"));
    expect(xml()).toContain(`value="${path.join(slotDir("b"), "google.json")}"`);
    const b = snapshot(slotDir("b"));
    await expect(run("1.2.0 broken")).rejects.toThrow(MESSAGES.rolledBack);
    expect(serverDir()).toBe(slotDir("b"));
    expect(snapshot(slotDir("b"))).toEqual(b);
  });

  it("keeps the last server's Google client when the new one has none", async () => {
    const kept = path.join(root, "data", "server", "google-kept.json");
    await run("1.1.0");
    expect(existsSync(kept)).toBe(false);

    writeFileSync(path.join(slotDir("b"), "google.json"), "the client that came with 1.1.0");
    await run("1.2.0");
    expect(text(kept)).toBe("the client that came with 1.1.0");
    expect(text(path.join(root, "logs", "setup.log"))).not.toContain("the client that came");

    // The last one an installer brought is the one a calendar can be connected with.
    writeFileSync(path.join(slotDir("a"), "google.json"), "another one");
    await run("1.3.0");
    expect(text(kept)).toBe("another one");
  });

  it("says so when the old version doesn't come back either", async () => {
    writeFileSync(path.join(slotDir("a"), "version.txt"), "broken");
    await expect(run("1.1.0 broken")).rejects.toThrow(/^Cairn's server didn't start\. The details/);
  });

  it("gives up when the server doesn't stop", async () => {
    win.stuck = true;
    win.calls = [];
    await expect(run("1.1.0")).rejects.toThrow(MESSAGES.notStopped);
    expect(win.calls.at(-1)).toBe("start");
    expect(win.config?.exe).toBe(exe("a"));
    expect(copies()).toEqual([]);
  });

  it("goes on working when only the connect file fails", async () => {
    win.letPersonTake = () => {
      throw new Error("no such account");
    };
    await expect(run("1.1.0")).rejects.toThrow(MESSAGES.notConnected);
    expect(win.config?.exe).toBe(exe("b"));
    expect(json(path.join(root, "config.json")).version).toBe("1.1.0");
  });

  it("keeps the last three copies", async () => {
    for (const version of ["1.0.0", "1.1.0", "1.2.0", "1.3.0", "1.4.0"]) {
      win.time += 60_000;
      await run(version);
    }
    expect(copies().map((name) => name.split("Z-")[1])).toEqual(["1.1.0", "1.2.0", "1.3.0"]);
  });
});

/**
 * Cuts the power at every call in turn, then boots and runs the installer again. Returns what the
 * database had in it each time.
 */
async function cutAtEveryStep(version: string, prepare: () => Promise<void>) {
  const found: string[] = [];
  for (let step = 1; ; step++) {
    rmSync(base, { recursive: true, force: true });
    mkdirSync(programData, { recursive: true });
    win = new FakeWindows();
    await prepare();
    win.calls = [];
    win.cutAt = step;
    const finished = await run(version).then(
      () => true,
      () => !win.dead,
    );
    if (finished) return found;
    win.boot();
    win.time += 60_000;
    await run("1.1.0");
    const repaired =
      win.up &&
      win.ruleIsRight() &&
      json(path.join(root, "config.json")).version === "1.1.0" &&
      existsSync(path.join(root, "connect.json")) &&
      readdirSync(program).length === 1;
    found.push(repaired ? text(database) : `not repaired after step ${step}`);
  }
}

// Each one installs again after every step: slow while the PC is busy with something else.
describe("a power cut", { timeout: 30_000 }, () => {
  it("during a first install is repaired by running it again", async () => {
    const found = await cutAtEveryStep("1.1.0", async () => {});
    expect(found.length).toBeGreaterThan(8);
    expect(new Set(found)).toEqual(new Set(["[1.1.0]"]));
  });

  it("during an update loses nothing", async () => {
    const found = await cutAtEveryStep("1.1.0", () => run("1.0.0"));
    expect(found.length).toBeGreaterThan(8);
    expect(new Set(found)).toEqual(new Set(["[1.0.0][1.1.0]"]));
  });

  it("during a rollback loses nothing", async () => {
    const found = await cutAtEveryStep("1.1.0 broken", () => run("1.0.0"));
    expect(found.length).toBeGreaterThan(15);
    expect(found.filter((data) => !data.startsWith("[1.0.0]"))).toEqual([]);
  });
});

describe("removing Cairn", () => {
  it("deletes what was downloaded for voice, but not that it's wanted", async () => {
    await run("1.0.0");
    const voice = path.join(root, "data", "extras", "voice");
    mkdirSync(path.join(voice, "ffmpeg-1", "bin"), { recursive: true });
    for (const name of ["ffmpeg-1/bin/ffmpeg.exe", "model-1.bin", "extra.json"]) {
      writeFileSync(path.join(voice, name), name);
    }
    await run("1.1.0");
    expect(readdirSync(voice)).toHaveLength(3);
    await remove();
    expect(readdirSync(voice)).toEqual(["extra.json"]);
    expect(existsSync(database)).toBe(true);
  });

  it("takes the service and the connect file, and keeps the data for the next install", async () => {
    await run("1.0.0");
    writeFileSync(database, "[1.0.0] entries");
    await remove();
    expect(win.config).toBeNull();
    expect(existsSync(path.join(root, "connect.json"))).toBe(false);
    expect(text(database)).toBe("[1.0.0] entries");
    await run("1.0.0");
    expect(text(database)).toBe("[1.0.0] entries");
    expect(copies()).toHaveLength(1);
  });

  it("leaves a server alone that was set up another way", async () => {
    mkdirSync(root);
    writeFileSync(path.join(root, "connect.json"), "not ours");
    const config = { name: NAME, displayName: "", exe: "C:\\Other\\x.exe", enabled: true };
    win.config = config;
    win.up = true;
    await remove();
    expect(win.config).toBe(config);
    expect(win.calls).toEqual([]);
    expect(existsSync(path.join(root, "connect.json"))).toBe(true);
  });

  it("removes nothing while the server doesn't stop", async () => {
    await run("1.0.0");
    win.stuck = true;
    await expect(remove()).rejects.toThrow(MESSAGES.notStoppedForUninstall);
    expect(win.config).not.toBeNull();
  });
});

it("compares versions by number", () => {
  expect(compareVersions("1.10.0", "1.9.3")).toBeGreaterThan(0);
  expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  expect(compareVersions("0.9.9", "1.0.0")).toBeLessThan(0);
});
