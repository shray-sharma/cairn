// Installing, updating, repairing and removing the server on someone's PC (deploy/installer). The
// installer unpacks a complete server into the folder that isn't in use (server-a or server-b);
// this points the service at it, and goes back to the old one if the new one doesn't start.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { copyDatabases, finishRestore, restoreDatabases, writeFileSafely } from "./databases.ts";
import { EXTRA_FILE } from "../extra.ts";
import { GOOGLE_CLIENT_FILE, KEPT_CLIENT_FILE } from "../google-client.ts";
import { serviceXml } from "./service-xml.ts";
import type { System } from "./system.ts";

/** What edition.json in a server folder says. */
export type Edition = {
  /** `Cairn`: the name of its folders. */
  name: string;
  /** `cairn-server`: the Windows service. */
  service: string;
  /** The first port to try. */
  port: number;
  version: string;
};

export type Slot = "a" | "b";

export type Options = {
  edition: Edition;
  /** Program Files\<name> or the folder the person chose, with the server folders in it. */
  program: string;
  /** Windows' ProgramData folder. */
  programData: string;
  /** Shows a line to the person. */
  say: (line: string) => void;
};

export type InstallOptions = Options & {
  slot: Slot;
  /** A one-time key for the desktop app, made in this database. */
  createKey: (database: string, now: Date) => string;
  healthWaitMs?: number;
};

/** An error whose message is written for the person. */
export class SetupError extends Error {}

export const MESSAGES = {
  foreign: "This PC already has a Cairn server that was set up another way. Nothing was changed.",
  newer: "A newer Cairn was installed on this PC. Nothing was changed.",
  notOurs: (dir: string) =>
    `The folder ${dir} belongs to another account on this PC. Nothing was changed.`,
  portTaken: (port: number) =>
    `Another program is using port ${port}, which Cairn needs. Close that program, then run the installer again.`,
  noPort: "Cairn found no free port on this PC. Nothing was changed.",
  notStopped:
    "Cairn's server didn't stop, so nothing was changed. Restart this PC, then run the installer again.",
  notStoppedForUninstall:
    "Cairn's server didn't stop, so nothing was removed. Restart this PC, then try again.",
  rolledBack: "The new version didn't start, so the old one is back. Nothing was lost.",
  notStarted: (log: string) => `Cairn's server didn't start. The details are in ${log}.`,
  notConnected:
    "Cairn's server is running, but the app can't connect to it yet. Run the installer again.",
  failed: (log: string) => `Cairn couldn't be installed. The details are in ${log}.`,
  notRemoved: (log: string) => `Cairn couldn't be removed. The details are in ${log}.`,
};

const STOP_WAIT_MS = 30_000;
const HEALTH_WAIT_MS = 60_000;
const PORTS_TO_TRY = 50;
/** No browser connects to these, and neither do the desktop app and fetch: https://fetch.spec.whatwg.org/#port-blocking */
const BLOCKED_PORTS = new Set([
  4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

type Config = {
  port: number;
  /** The version of the last working install; null until the first one works. */
  version: string | null;
};

function layout(o: Options) {
  const root = path.join(o.programData, o.edition.name);
  const data = path.join(root, "data");
  const logs = path.join(root, "logs");
  return {
    root,
    config: path.join(root, "config.json"),
    connect: path.join(root, "connect.json"),
    data,
    people: path.join(data, "people"),
    firstPerson: path.join(data, "people", "1"),
    server: path.join(data, "server"),
    extras: path.join(data, "extras"),
    copies: path.join(data, "before-update"),
    logs,
    log: path.join(logs, "setup.log"),
  };
}
type Layout = ReturnType<typeof layout>;

const slotDir = (program: string, slot: Slot) => path.join(program, `server-${slot}`);
const serviceExe = (program: string, slot: Slot) =>
  path.join(slotDir(program, slot), "cairn-server.exe");

const samePath = (a: string, b: string) =>
  path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** The server folder a service runs from; undefined if it isn't one of ours. */
function slotOf(program: string, exe: string): Slot | undefined {
  return (["a", "b"] as const).find((slot) => samePath(serviceExe(program, slot), exe));
}

/** A service of ours whose folder is gone, for example with the drive it was on. */
const isLost = (exe: string) =>
  /[\\/]server-[ab][\\/]cairn-server\.exe$/i.test(exe) && !existsSync(exe);

/** The config, or null if there's none that setup could have written. */
function readConfig(file: string): Config | null {
  try {
    const found = JSON.parse(readFileSync(file, "utf8")) as Partial<Config> | null;
    if (!Number.isInteger(found?.port)) return null;
    return { port: found!.port!, version: found?.version ?? null };
  } catch {
    return null;
  }
}

const writeConfig = (file: string, config: Config) =>
  writeFileSafely(file, `${JSON.stringify(config, null, 2)}\n`);

/** Below 0 if `a` is older than `b`. Only plain versions like `1.2.3`. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((v) =>
    v.split(".").map((part) => Number.parseInt(part, 10) || 0),
  );
  for (let i = 0; i < 3; i++) {
    const difference = (left![i] ?? 0) - (right![i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The folder has something in it that this setup didn't make. */
function hasForeignData(dirs: Layout): boolean {
  if (!existsSync(dirs.root) || readConfig(dirs.config)) return false;
  // Left by a power cut while the first file was written.
  return readdirSync(dirs.root).some((name) => !name.startsWith("config.json."));
}

/** Writes to logs\setup.log, once there is a folder for it. */
function logger(sys: System, dirs: Layout) {
  return (line: string) => {
    if (!existsSync(dirs.logs)) return;
    appendFileSync(dirs.log, `${sys.now().toISOString()} ${line}\n`);
  };
}

async function waitUntil(sys: System, ms: number, done: () => boolean | Promise<boolean>) {
  const end = sys.now().getTime() + ms;
  for (;;) {
    if (await done()) return true;
    if (sys.now().getTime() >= end) return false;
    await sys.sleep(500);
  }
}

function removeFirewallRule(sys: System, edition: Edition, log: (line: string) => void): void {
  try {
    sys.closeFirewall(edition.service);
  } catch (err) {
    log(`the firewall rule is still there: ${String(err)}`);
  }
}

/** Asks until it has stopped: a service that is still starting refuses at first. */
function stopService(sys: System, name: string): Promise<boolean> {
  return waitUntil(sys, STOP_WAIT_MS, () => {
    if (!sys.service(name)?.running) return true;
    sys.askToStop(name);
    return !sys.service(name)?.running;
  });
}

/** Where phones on the home network connect. It has to be free too. */
const homePort = (port: number) => port + 2;

/** The ports setup may choose from, in order. */
export const portsToTry = (base: number): number[] =>
  Array.from({ length: PORTS_TO_TRY }, (_, i) => base + i * 10).filter(
    (port) => !BLOCKED_PORTS.has(port) && !BLOCKED_PORTS.has(homePort(port)),
  );

/**
 * An installer without a Google client replaces one that had it: a calendar that's connected needs
 * the client it was connected with, so that one stays, until an installer brings one again.
 */
function keepGoogleClient(oldDir: string, newDir: string, serverDir: string): boolean {
  const had = path.join(oldDir, GOOGLE_CLIENT_FILE);
  if (!existsSync(had) || existsSync(path.join(newDir, GOOGLE_CLIENT_FILE))) return false;
  writeFileSafely(path.join(serverDir, KEPT_CLIENT_FILE), readFileSync(had, "utf8"));
  return true;
}

async function pickPort(sys: System, base: number): Promise<number> {
  for (const port of portsToTry(base)) {
    if ((await sys.portFree(port)) && (await sys.portFree(homePort(port)))) return port;
  }
  throw new SetupError(MESSAGES.noPort);
}

export async function install(sys: System, o: InstallOptions): Promise<void> {
  const { edition, program, slot } = o;
  const dirs = layout(o);
  const log = logger(sys, dirs);
  const say = (line: string) => {
    o.say(line);
    log(line);
  };

  // Every reason to refuse comes before the first change, permissions included.
  const service = sys.service(edition.service);
  const usedSlot = service ? slotOf(program, service.exe) : undefined;
  if (service && !usedSlot && !isLost(service.exe)) throw new SetupError(MESSAGES.foreign);
  if (hasForeignData(dirs)) throw new SetupError(MESSAGES.foreign);
  if (existsSync(dirs.root) && !sys.ownedByAdmins(dirs.root)) {
    throw new SetupError(MESSAGES.notOurs(dirs.root));
  }
  const before = readConfig(dirs.config);
  if (before?.version && compareVersions(before.version, edition.version) > 0) {
    throw new SetupError(MESSAGES.newer);
  }
  if (usedSlot === slot) throw new Error(`server-${slot} is in use`);

  // The port never changes once it has worked: phones know it.
  const keepPort = before && (before.version !== null || service);
  const port = keepPort ? before.port : await pickPort(sys, edition.port);
  const config: Config = { port, version: before?.version ?? null };

  if (!existsSync(dirs.root)) mkdirSync(dirs.root);
  sys.closeFolder(dirs.root);
  // The first file, so that an interrupted first install is still known to be ours.
  writeConfig(dirs.config, config);
  for (const dir of [dirs.data, dirs.logs]) {
    mkdirSync(dir, { recursive: true });
    sys.letServiceWrite(dir);
  }
  try {
    // For the message that names them. Otherwise Windows offers to open everything here to them.
    sys.letPersonRead(dirs.root, dirs.logs);
  } catch (err) {
    log(`only an administrator can read the logs: ${String(err)}`);
  }
  for (const dir of [dirs.firstPerson, dirs.server, dirs.copies]) {
    mkdirSync(dir, { recursive: true });
  }
  log(
    `--- ${edition.name} ${edition.version} into server-${slot}, port ${port}; before: ${before?.version ?? "none"} in ${usedSlot ? `server-${usedSlot}` : "no service"}`,
  );

  const put = (to: Slot, enabled: boolean) =>
    sys.putService({
      name: edition.service,
      displayName: `${edition.name} server`,
      exe: serviceExe(program, to),
      enabled,
    });
  /** The rule comes first, so that a server which can start always has the right one. */
  const use = (to: Slot) => {
    try {
      sys.openFirewall({
        id: edition.service,
        displayName: `${edition.name} (home network)`,
        program: path.join(slotDir(program, to), "node.exe"),
        port: homePort(port),
      });
    } catch (err) {
      // For example a company's policy. Everything on this PC works without it.
      log(`no firewall rule, so phones can't connect: ${String(err)}`);
    }
    put(to, true);
  };
  const start = async () => {
    sys.startService(edition.service);
    let problem: string | null = null;
    const answers = await waitUntil(sys, o.healthWaitMs ?? HEALTH_WAIT_MS, async () => {
      problem = await sys.healthProblem(port);
      return problem === null;
    });
    if (!answers) log(`no answer on port ${port}: ${problem}`);
    return answers;
  };

  if (service) {
    say("Stopping the server...");
    if (!(await stopService(sys, edition.service))) {
      log("it didn't stop");
      try {
        sys.startService(edition.service);
      } catch (err) {
        log(`starting it again: ${String(err)}`);
      }
      throw new SetupError(MESSAGES.notStopped);
    }
  }

  // Only a version that has worked is worth going back to.
  const oldSlot = before?.version ? usedSlot : undefined;
  let copy: string | null = null;
  let newOneRan = false;
  try {
    if (usedSlot) put(usedSlot, false);
    if (finishRestore(dirs.people, dirs.copies)) log("finished putting back an earlier copy");
    const stamp = sys.now().toISOString().replace(/[:.]/g, "-");
    copy = copyDatabases(dirs.people, dirs.copies, `${stamp}-${before?.version ?? "unknown"}`);
    log(copy ? `databases copied to ${copy}` : "no databases yet");
    if (!(await waitUntil(sys, 5000, () => sys.portFree(port)))) {
      throw new SetupError(MESSAGES.portTaken(port));
    }

    const dir = slotDir(program, slot);
    if (usedSlot && keepGoogleClient(slotDir(program, usedSlot), dir, dirs.server)) {
      log("kept the Google client of the server before");
    }
    writeFileSafely(
      path.join(dir, "cairn-server.xml"),
      serviceXml({
        id: edition.service,
        name: `${edition.name} server`,
        executable: path.join(dir, "node.exe"),
        script: path.join(dir, "app", "dist", "main.mjs"),
        workingDirectory: dir,
        env: {
          CAIRN_DATA_DIR: dirs.firstPerson,
          CAIRN_SERVER_DIR: dirs.server,
          CAIRN_PORT: String(port),
          CAIRN_HOME_PORT: String(homePort(port)),
          // Not before a phone is first connected.
          CAIRN_HOME_ON_DEMAND: "1",
          CAIRN_RESTIC_BIN: path.join(dir, "restic.exe"),
          CAIRN_PHONE_APP: path.join(dir, "phone"),
          CAIRN_WEB: path.join(dir, "web"),
          // Not in every installer. Without it calendars are off, and the server says so in its log.
          CAIRN_GOOGLE_CLIENT: path.join(dir, GOOGLE_CLIENT_FILE),
          // See `revoke` in google-client.ts. "" is as good as not set.
          CAIRN_GOOGLE_REVOKE: edition.service === "cairn-server" ? "" : "0",
          // Voice can be turned on with it. What that downloads stays through updates.
          CAIRN_PARAKEET_BIN: path.join(dir, "voice", "parakeet-cli.exe"),
          CAIRN_EXTRAS_DIR: dirs.extras,
        },
        logs: dirs.logs,
      }),
    );
    use(slot);
    say("Starting the server...");
    newOneRan = true;
    if (!(await start())) throw new Error("the server didn't answer in time");
  } catch (err) {
    log(`failed: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
    const back = await goBack();
    if (err instanceof SetupError) throw err;
    throw new SetupError(back ? MESSAGES.rolledBack : MESSAGES.notStarted(dirs.log));
  }

  writeConfig(dirs.config, { port, version: edition.version });
  removeOtherSlot();
  try {
    leaveConnectFile();
  } catch (err) {
    log(`connect file: ${String(err)}`);
    throw new SetupError(MESSAGES.notConnected);
  }
  say("The server is running.");

  /** Undoes what was done since the server stopped. True if the old version answers again. */
  async function goBack(): Promise<boolean> {
    try {
      if (newOneRan && !(await stopService(sys, edition.service))) {
        // Its databases are in use, so they stay as they are. Another run starts from here.
        log("the new version didn't stop");
        return false;
      }
      if (oldSlot) put(oldSlot, false);
      else {
        if (sys.service(edition.service)) sys.deleteService(edition.service);
        removeFirewallRule(sys, edition, log);
      }
      if (newOneRan && copy) {
        restoreDatabases(dirs.people, dirs.copies, copy);
        log(`databases put back from ${copy}`);
      }
      if (!oldSlot) return false;
      say("Going back to the old version...");
      use(oldSlot);
      const back = await start();
      log(back ? "the old version is back" : "the old version doesn't answer either");
      return back;
    } catch (err) {
      log(`going back failed: ${String(err)}`);
      return false;
    }
  }

  function removeOtherSlot() {
    const other = slotDir(program, slot === "a" ? "b" : "a");
    try {
      rmSync(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch (err) {
      // Something still has a file open. The next run empties it.
      log(`${other} is still there: ${String(err)}`);
    }
  }

  /** What the desktop app connects with, once. The key itself is never logged or shown. */
  function leaveConnectFile() {
    const code = o.createKey(path.join(dirs.firstPerson, "cairn.db"), sys.now());
    rmSync(dirs.connect, { force: true });
    // Closed from the start, because its folder is. Then the person is let in.
    writeFileSafely(dirs.connect, JSON.stringify({ server_url: `http://127.0.0.1:${port}`, code }));
    sys.letPersonTake(dirs.connect);
  }
}

/**
 * Removes the service and what the server downloaded for its extras. All data stays, and so does
 * everything that isn't from this setup.
 */
export async function uninstall(sys: System, o: Options): Promise<void> {
  const dirs = layout(o);
  const ours = readConfig(dirs.config) !== null;
  const log = ours ? logger(sys, dirs) : () => {};
  const service = sys.service(o.edition.service);
  if (service && slotOf(o.program, service.exe)) {
    o.say("Stopping the server...");
    if (!(await stopService(sys, o.edition.service))) {
      log("uninstall: the service didn't stop");
      throw new SetupError(MESSAGES.notStoppedForUninstall);
    }
    sys.deleteService(o.edition.service);
    log("uninstall: the service is removed, the data stays");
  }
  if (!ours) return;
  removeFirewallRule(sys, o.edition, log);
  rmSync(dirs.connect, { force: true });
  try {
    removeDownloads(dirs.extras);
  } catch (err) {
    log(`downloads are still there: ${String(err)}`);
  }
}

/** Only the downloads: whether an extra is wanted stays, for a server that's installed again. */
function removeDownloads(extras: string): void {
  if (!existsSync(extras)) return;
  for (const extra of readdirSync(extras, { withFileTypes: true })) {
    if (!extra.isDirectory()) continue;
    const dir = path.join(extras, extra.name);
    for (const name of readdirSync(dir)) {
      if (name === EXTRA_FILE) continue;
      rmSync(path.join(dir, name), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 200,
      });
    }
  }
}

/** Logs an error nobody wrote a message for. Returns where the details are. */
export function logUnexpected(sys: System, o: Options, err: unknown): string {
  const dirs = layout(o);
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
  if (!hasForeignData(dirs)) logger(sys, dirs)(`unexpected: ${detail}`);
  return dirs.log;
}
