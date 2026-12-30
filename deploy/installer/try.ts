// Tries the installer without admin rights and without touching a real one:
//   node deploy/installer/try.ts          the setup logic with the real packed server
//   node deploy/installer/try.ts --nsis   also the installer itself, as "Cairn Try" for one account
// Everything it makes is removed at the end.
import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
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
import type { Backups } from "../../packages/shared/src/index.ts";
import {
  install,
  MESSAGES,
  uninstall,
  type Edition,
  type Slot,
} from "../../apps/server/src/install/install.ts";
import { createKey } from "../../apps/server/src/install/main.ts";
import { tauri } from "./build.ts";
import { writeGoogleClient } from "./google.ts";
import { packServer, root, writeEdition } from "./pack.ts";
import { firewallFile, processSystem, serviceKey } from "./process-system.ts";

const NAME = "Cairn Try";
const BINARY = "cairn-desktop-try";
const target = path.join(root, "apps/desktop/src-tauri/target/installer-try");
const stage = path.join(target, "stage");
const edition = (version: string): Edition => ({
  name: NAME,
  service: "cairn-try-server",
  port: 4300,
  version,
});

/** An update that ruins the data and then doesn't start. */
const BROKEN = `import Database from "better-sqlite3";
const db = new Database(process.env.CAIRN_DATA_DIR + "/cairn.db");
db.exec("CREATE TABLE ruined (id); DELETE FROM devices; DELETE FROM basics;");
process.exit(1);
`;

const base = mkdtempSync(path.join(tmpdir(), "cairn-try-"));
const programData = path.join(base, "ProgramData");
const data = path.join(programData, NAME);
mkdirSync(programData);
const state = path.join(programData, "service.json");
const sys = processSystem(state);
const url = () => {
  const { port } = JSON.parse(readFileSync(path.join(data, "config.json"), "utf8")) as Edition;
  return `http://127.0.0.1:${port}`;
};

function check(what: string, ok: boolean): void {
  console.log(`${ok ? "ok  " : "FAIL"} ${what}`);
  if (!ok) throw new Error(`failed: ${what}`);
}

/** The firewall has one rule, and it's for the server that the service runs. */
function ruleIsRight(): boolean {
  const service = sys.service("");
  if (!service) return false;
  const { port } = new URL(url());
  const rule = {
    id: edition("").service,
    displayName: `${NAME} (home network)`,
    program: path.join(path.dirname(service.exe), "node.exe"),
    port: Number(port) + 2,
  };
  return isDeepStrictEqual(rules(), { [rule.id]: rule });
}
const rules = () => JSON.parse(readFileSync(firewallFile(state), "utf8")) as object;

/** In place of the Android app: the server only hands the file out. */
const APK = randomBytes(300_000);
function addPhoneApp() {
  const dir = path.join(stage, "phone");
  mkdirSync(dir);
  writeFileSync(path.join(dir, "cairn.apk"), APK);
  const about = { id: "app.cairn.planner.try", version_code: 1_000_000, version: "1.0.0" };
  writeFileSync(path.join(dir, "app.json"), JSON.stringify(about));
}

/** Made up, and never used: nobody connects a calendar here, so nothing asks Google. */
const addGoogle = () =>
  writeGoogleClient(stage, {
    client_id: "try.apps.googleusercontent.com",
    client_secret: "made-up",
    revoke: false,
  });

/** The desktop app's side: it trades the connect file for a token, then asks for things. */
class App {
  token = "";
  private readonly connect = path.join(data, "connect.json");

  async pair(): Promise<number> {
    const { server_url, code } = JSON.parse(readFileSync(this.connect, "utf8")) as {
      server_url: string;
      code: string;
    };
    const res = await fetch(`${server_url}/api/pair`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "PC", kind: "desktop" }),
    });
    if (res.ok) this.token = ((await res.json()) as { token: string }).token;
    return res.status;
  }
  async call(method: string, route: string, body?: object): Promise<unknown> {
    const res = await fetch(`${url()}${route}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify(body) }),
    });
    return res.ok ? (res.status === 204 ? null : await res.json()) : { status: res.status };
  }
  async phoneApp(): Promise<Buffer> {
    const headers = { Authorization: `Bearer ${this.token}` };
    return Buffer.from(await (await fetch(`${url()}/api/phone-app`, { headers })).arrayBuffer());
  }
  async backups(): Promise<Backups> {
    return ((await this.call("GET", "/api/server/status")) as { backups: Backups }).backups;
  }
  /** Asks for a backup, and waits until it's there. With a key it's the first, which is checked. */
  async backUp(folder: string, key?: string): Promise<boolean> {
    const before = await this.call("PUT", "/api/backups", { folder, key });
    if (!(before as Partial<Backups>).running) return false;
    for (let i = 0; i < 120; i++) {
      await sys.sleep(500);
      const now = await this.backups();
      if (!now.running && now.last_at !== (before as Backups).last_at && now.checked_at) {
        return now.state === "on";
      }
    }
    return false;
  }
  /** What must be the same after every update. */
  async entries() {
    return {
      basics: await this.call("GET", "/api/basics"),
      settings: await this.call("GET", "/api/settings"),
      info: { ...((await this.call("GET", "/api/server")) as object), version: "" },
    };
  }
}

const answers = {
  timezone: "America/Chicago",
  day_boundary_hour: 3,
  checkin_times: { morning: "09:00", afternoon: "15:00", evening: "20:00", late_night: "01:00" },
  checkins_on: { morning: true, afternoon: false, evening: true, late_night: false },
  basics: [
    { id: "basic-water", label: "Drink water" },
    { id: "basic-walk", label: "Take a walk" },
  ],
};

/** The bytes of the database files, while nothing runs. */
const databaseFiles = () => {
  const dir = path.join(data, "data", "people", "1");
  return readdirSync(dir)
    .filter((name) => name.startsWith("cairn.db"))
    .map((name) => [name, readFileSync(path.join(dir, name), "latin1")]);
};

async function tryLogic() {
  const program = path.join(base, "Program Files", NAME);
  const app = new App();
  const slotNow = () => (sys.service("")?.exe.includes("server-a") ? "a" : "b");
  const options = { program, programData, say: (line: string) => console.log(`       ${line}`) };
  const run = async (version: string, broken = false): Promise<string> => {
    const slot: Slot = sys.service("") && slotNow() === "a" ? "b" : "a";
    const dir = path.join(program, `server-${slot}`);
    rmSync(dir, { recursive: true, force: true });
    cpSync(stage, dir, { recursive: true });
    writeEdition(dir, edition(version));
    if (broken) writeFileSync(path.join(dir, "app", "dist", "main.mjs"), BROKEN);
    const o = { ...options, edition: edition(version), slot, createKey, healthWaitMs: 8000 };
    return install(sys, o).then(
      () => "",
      (err: Error) => err.message,
    );
  };

  check("first install", (await run("1.0.0")) === "");
  check("the connect file works", (await app.pair()) === 200);
  const { token } = app;
  check("but only once", (await app.pair()) === 401 && app.token === token);
  await app.call("POST", "/api/setup", answers);
  const before = await app.entries();
  const { set_up } = before.info as { set_up?: boolean };
  check("the first questions are answered", set_up === true);

  const { phone_app } = before.info as { phone_app?: { size: number } };
  check("it knows the Android app", phone_app?.size === APK.length);
  check("and hands it out unchanged", APK.equals(await app.phoneApp()));
  check("the firewall rule is for this server", ruleIsRight());
  const { calendar_available } = before.info as { calendar_available?: boolean };
  check("a Google Calendar could be connected", calendar_available === true);

  const backup = path.join(base, "Backup");
  mkdirSync(backup);
  const key = "2345-6789-ABCD-EFGH-JKMN-PQRS";
  check("a backup, opened again", await app.backUp(backup, key));

  check("repair with the same version", (await run("1.0.0")) === "" && slotNow() === "b");
  check("everything is still there", isDeepStrictEqual(await app.entries(), before));
  check("update", (await run("1.1.0")) === "" && slotNow() === "a");
  check("everything is still there", isDeepStrictEqual(await app.entries(), before));
  check("the firewall rule moved along", ruleIsRight());
  check("another backup, with the new folder's restic", await app.backUp(backup));
  check("the old server folder is gone", readdirSync(program).join() === "server-a");

  // The bytes when the old server had just stopped, and when it's about to start again.
  const bytes: unknown[] = [];
  const { putService } = sys;
  sys.putService = (config) => {
    bytes.push(databaseFiles());
    putService(config);
  };
  check("an update that doesn't start", (await run("1.2.0", true)) === MESSAGES.rolledBack);
  sys.putService = putService;
  check("it did change the data", !isDeepStrictEqual(bytes[0], bytes[2]));
  check("the bytes are what they were", isDeepStrictEqual(bytes[0], bytes.at(-1)));
  check("the service runs the old server", slotNow() === "a");
  check("and the firewall rule is for it", ruleIsRight());
  check("everything is still there", isDeepStrictEqual(await app.entries(), before));
  check("an older version is refused", (await run("1.0.0")) === MESSAGES.newer);

  await uninstall(sys, { ...options, edition: edition("1.1.0") });
  check("uninstalled, the data stays", !sys.service("") && databaseFiles().length > 0);
  check("the firewall rule is gone", isDeepStrictEqual(rules(), {}));
  check("install again", (await run("1.1.0")) === "");
  check("everything is still there", isDeepStrictEqual(await app.entries(), before));
  check("backups are still on", (await app.backups()).folder === backup);
  await uninstall(sys, { ...options, edition: edition("1.1.0") });
}

const reg = (...args: string[]) => spawnSync("reg.exe", args, { encoding: "utf8" });
const UNINSTALL = `HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${NAME}`;
const RUN = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const has = (key: string, value: string) => reg("query", key, "/v", value).status === 0;

/** The version Windows' list of apps shows. */
const listedVersion = () =>
  /DisplayVersion\s+REG_SZ\s+(\S+)/.exec(
    reg("query", UNINSTALL, "/v", "DisplayVersion").stdout,
  )?.[1];
const problem = () => sys.healthProblem(Number(new URL(url()).port));
/** Twice, because the first time can go out on a connection to the server that was there before. */
const answered = async () => (await problem()) === null || (await problem()) === null;

function buildTry(version: string, broken = false): string {
  writeEdition(stage, edition(version));
  const script = path.join(stage, "app", "dist", "main.mjs");
  const works = readFileSync(script);
  if (broken) writeFileSync(script, BROKEN);
  const config = path.join(target, "tauri.json");
  writeFileSync(
    config,
    JSON.stringify({
      productName: NAME,
      version,
      identifier: "app.cairn.desktop.try",
      mainBinaryName: BINARY,
      bundle: {
        windows: {
          webviewInstallMode: { type: "skip" },
          nsis: { installMode: "currentUser", compression: "none" },
        },
      },
    }),
  );
  const { service } = edition(version);
  const configs = ["src-tauri/tauri.installer.conf.json", config];
  const made = tauri({ command: "bundle", configs, stage, service, target });
  writeFileSync(script, works);
  const result = path.join(target, `try-${version}.exe`);
  cpSync(made, result);
  return result;
}

const appOnly = () => has(UNINSTALL, "AppOnly");
const noServer = () => !sys.service("") && isDeepStrictEqual(rules(), {});

async function tryNsis() {
  const local = process.env.LOCALAPPDATA ?? "";
  const program = path.join(local, NAME);
  const shortcut = path.join(
    process.env.APPDATA ?? "",
    `Microsoft/Windows/Start Menu/Programs/${NAME}.lnk`,
  );
  if (existsSync(program)) throw new Error(`${program} is there already`);
  mkdirSync(path.join(target, "release"), { recursive: true });
  const app = path.join(target, "release", `${BINARY}.exe`);
  execFileSync("rustc", ["-O", "-o", app, path.join(import.meta.dirname, "try-app.rs")]);
  const [first, second, broken] = [buildTry("1.0.0"), buildTry("1.1.0"), buildTry("1.2.0", true)];

  const env = { ...process.env, CAIRN_TRY_DATA: programData };
  let runs = 0;
  const run = (exe: string, more = "") => {
    // Not from here: Node hands its children extra handles, which would reach setup.mjs through
    // the installer and take its output away from there. And into a file, because the server that
    // stays running would keep a pipe open.
    const file = path.join(base, `output-${++runs}.txt`);
    const script = `$p = Start-Process $env:TRY_PROGRAM -ArgumentList $env:TRY_ARGS -NoNewWindow -PassThru -RedirectStandardOutput $env:TRY_OUTPUT
$null = $p.Handle
$p.WaitForExit()
exit $p.ExitCode`;
    const { status } = spawnSync("powershell.exe", ["-NoProfile", "-Command", script], {
      env: { ...env, TRY_PROGRAM: exe, TRY_ARGS: `/S ${more}`, TRY_OUTPUT: file },
      stdio: "ignore",
    });
    const stdout = readFileSync(file, "utf8");
    if (stdout.trim()) console.log(`       ${stdout.trim()}`);
    if (status !== 0) console.log(`       exit code ${status}`);
    return { status, stdout };
  };
  /** What the app said when it was opened; null if it wasn't. */
  const said = path.join(tmpdir(), "cairn-try-app.txt");
  const opened = async () => {
    for (let i = 0; i < 40 && !existsSync(said); i++) await sys.sleep(250);
    const line = existsSync(said) ? readFileSync(said, "utf8").trim() : null;
    rmSync(said, { force: true });
    return line;
  };
  rmSync(said, { force: true });
  /** As Tauri's updater starts it, from an app that Windows had started. */
  const UPDATE = "/P /UPDATE /R /ARGS --autostart";
  const contents = (dir = program) => readdirSync(dir).toSorted().join();
  // Not in the temporary folder: Cairn doesn't go into anyone's own folders.
  const chosen = path.join(target, "chosen", NAME);
  rmSync(path.dirname(chosen), { recursive: true, force: true });

  let open: ChildProcess | undefined;
  try {
    const temporary = path.join(base, "elsewhere");
    const refused = run(first, `/D=${temporary}`);
    check("a temporary folder: exit code 2", refused.status === 2);
    check("its message", refused.stdout.includes("Cairn can't be installed in"));
    check("nothing is there", !existsSync(temporary) && !listedVersion());

    check("installer: exit code 0", run(first).status === 0);
    check("its files are there", contents() === `${BINARY}.exe,server-a,uninstall.exe`);
    check("the shortcut and the entry too", existsSync(shortcut) && listedVersion() === "1.0.0");
    check("the server answers", await answered());
    check("the firewall rule is there", ruleIsRight());

    reg("add", RUN, "/v", NAME, "/d", "try", "/f");
    open = spawn(path.join(program, `${BINARY}.exe`), ["wait"], { detached: true });
    const closed = new Promise((resolve) => open?.once("exit", resolve));
    check("update: exit code 0", run(second).status === 0);
    await closed;
    check("it closed the open app", true);
    check("and didn't open it again", !existsSync(said));
    check("it switched folders", contents() === `${BINARY}.exe,server-b,uninstall.exe`);
    check("starting with Windows stays on", listedVersion() === "1.1.0" && has(RUN, NAME));

    const older = run(first);
    check("an older one refuses", older.status === 2 && older.stdout.includes("A newer Cairn"));
    const failed = run(broken);
    check("one that doesn't start: exit code 2", failed.status === 2);
    check("its message", failed.stdout.includes(MESSAGES.rolledBack));
    check("the firewall rule is for the old one", ruleIsRight());
    check("the old one is back", (await answered()) && listedVersion() === "1.1.0");
    check("without leftovers", contents() === `${BINARY}.exe,server-b,uninstall.exe`);

    check("from the app: exit code 0", run(second, UPDATE).status === 0);
    check("it opens the app, with its window", (await opened()) === "started");
    check("the server answers", (await answered()) && ruleIsRight());
    check("one that fails: exit code 2", run(broken, UPDATE).status === 2);
    check("it opens the old app", (await opened()) === "started");
    check("the old server is back", (await answered()) && listedVersion() === "1.1.0");

    // With _?= (never quoted) the uninstaller runs in place, so its exit code is the real one.
    const removed = run(path.join(program, "uninstall.exe"), `_?=${program}`);
    check("uninstaller: exit code 0", removed.status === 0);
    const left = existsSync(program) ? contents() : "";
    if (left) console.log(`       left: ${left}`);
    check("the program is gone", left === "" || left === "uninstall.exe");
    check(
      "the entries in Windows too",
      !existsSync(shortcut) && !listedVersion() && !has(RUN, NAME),
    );
    check("the firewall rule is gone", isDeepStrictEqual(rules(), {}));
    check("the data stays", existsSync(path.join(data, "data", "people", "1", "cairn.db")));
    check("the connect file doesn't", !existsSync(path.join(data, "connect.json")));

    // The uninstaller that ran in place is still in it.
    rmSync(program, { recursive: true, force: true });
    check("in a chosen folder: exit code 0", run(second, `/D=${chosen}`).status === 0);
    check("its files are there", contents(chosen) === `${BINARY}.exe,server-a,uninstall.exe`);
    check("the server answers", (await answered()) && ruleIsRight());
    const { stdout: rights } = spawnSync("icacls.exe", [chosen], { encoding: "utf8" });
    check("no rights from the folder around it", rights !== "" && !rights.includes("(I)"));
    check("the same again: exit code 0", run(second, `/D=${chosen} 2`).status === 0);
    check("it stays there", contents(chosen) === `${BINARY}.exe,server-b,uninstall.exe`);
    check("and nowhere else", !existsSync(`${chosen} 2`) && !existsSync(program));
    check("the server answers", (await answered()) && ruleIsRight());
    const goodbye = run(path.join(chosen, "uninstall.exe"), `_?=${chosen}`);
    check("uninstaller: exit code 0", goodbye.status === 0);
    check("the program is gone", !existsSync(chosen) || contents(chosen) === "uninstall.exe");

    // Its server is on another machine.
    rmSync(chosen, { recursive: true, force: true });
    check("only the app: exit code 0", run(first, "/APP").status === 0);
    check("its files are there", contents() === `${BINARY}.exe,uninstall.exe` && appOnly());
    check("there's no server", noServer() && existsSync(shortcut));
    check("an update from the app: exit code 0", run(second, UPDATE).status === 0);
    check("it opens the app", (await opened()) === "started");
    check("still only the app", contents() === `${BINARY}.exe,uninstall.exe` && appOnly());
    check("there's no server", noServer() && listedVersion() === "1.1.0");
    const last = run(path.join(program, "uninstall.exe"), `_?=${program}`);
    check("uninstaller: exit code 0", last.status === 0 && !listedVersion());
    rmSync(program, { recursive: true, force: true });
    check("install with a server: exit code 0", run(second).status === 0);
    check("a server that's here stays", run(second, "/APP").status === 0 && !appOnly());
    check("it answers", (await answered()) && ruleIsRight());
  } finally {
    stopService();
    open?.kill();
    rmSync(shortcut, { force: true });
    rmSync(said, { force: true });
    reg("delete", UNINSTALL, "/f");
    reg("delete", RUN, "/v", NAME, "/f");
    for (const dir of [program, path.dirname(chosen)]) {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
  }
}

function stopService() {
  if (sys.service("")?.running) sys.askToStop("");
}

function cleanUp() {
  const service = sys.service("");
  stopService();
  if (service) sys.deleteService(edition("").service);
  reg("delete", serviceKey(edition("").service), "/f");
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}

const started = performance.now();
try {
  await packServer({ stage, edition: edition("1.0.0") });
  addPhoneApp();
  addGoogle();
  await tryLogic();
  console.log(`The setup logic works (${Math.round((performance.now() - started) / 1000)} s).`);
  if (process.argv.includes("--nsis")) {
    rmSync(data, { recursive: true });
    const setup = path.join(import.meta.dirname, "try-setup.ts");
    await packServer({ stage, edition: edition("1.0.0"), setup });
    addPhoneApp();
    addGoogle();
    await tryNsis();
    console.log(`The installer works (${Math.round((performance.now() - started) / 1000)} s).`);
  }
} finally {
  cleanUp();
}
