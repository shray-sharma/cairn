// Tries an image of the server the way someone new would: a first start, a phone's page, a device
// that connects and sets backups up, a restart, an update. It makes its own containers and volumes, and removes them.
//   node deploy/docker/test.ts --image cairn-test
//   ... --on me@host    with the Docker of another machine, over SSH
//   ... --from cairn:1  also updates a server with something in it from that older image
//   ... --extras        also downloads voice and key points (5 GB) and tries them
import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import http from "node:http";
import https from "node:https";
import type { TLSSocket } from "node:tls";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import type { Backups, PhoneLink } from "../../packages/shared/src/index.ts";
import { withProof } from "../../apps/server/src/tokens.ts";
import { freePort } from "../installer/pack.ts";

const { image, on, from, extras } = parseArgs({
  options: {
    image: { type: "string", default: "cairn" },
    on: { type: "string" },
    from: { type: "string" },
    extras: { type: "boolean", default: false },
  },
}).values;

/** An address nobody asks: the test goes to this machine instead. */
const ADDRESS = "192.168.77.7";
const NAME = `cairn-docker-test-${randomBytes(3).toString("hex")}`;
const DATA = `${NAME}-data`;
const BACKUPS = `${NAME}-backups`;
const SSH = ["-o", "BatchMode=yes", "-o", "LogLevel=ERROR"];

type Ended = { code: number | null; out: string };

function run(command: string, args: string[]): Promise<Ended> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const stream of [child.stdout, child.stderr]) {
      stream.on("data", (chunk: Buffer) => (out += chunk.toString()));
    }
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, out: out.replaceAll("\r", "").trim() }));
  });
}

/** Single quotes are the same in sh and PowerShell, for what doesn't have one in it. */
const quoted = (arg: string) => {
  if (arg.includes("'")) throw new Error(`can't be quoted: ${arg}`);
  return `'${arg}'`;
};
const docker = (...args: string[]) =>
  on ? run("ssh", [...SSH, on, `docker ${args.map(quoted).join(" ")}`]) : run("docker", args);

async function must(...args: string[]): Promise<string> {
  const { code, out } = await docker(...args);
  if (code !== 0) throw new Error(`docker ${args.join(" ")}\n${out}`);
  return out;
}

let checks = 0;
function check(what: string, ok: boolean, found?: unknown): void {
  if (!ok) throw new Error(`${what}${found === undefined ? "" : `: ${JSON.stringify(found)}`}`);
  checks++;
  console.log(`ok  ${what}`);
}

const tunnels: ChildProcess[] = [];

/** A published port of the container, as a port here. */
async function portOf(inside: number): Promise<number> {
  const published = Number(/:(\d+)$/m.exec(await must("port", NAME, String(inside)))?.[1]);
  if (!on) return published;
  const port = await freePort();
  tunnels.push(
    spawn("ssh", [...SSH, "-N", "-L", `127.0.0.1:${port}:127.0.0.1:${published}`, on], {
      stdio: "ignore",
    }),
  );
  return port;
}

const WINDOWS = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

type Answer = { status: number; body: string; cookie: string; sha256: string | null };

/** Over TLS any certificate will do: its hash is what's checked. */
function ask(
  url: string,
  init: {
    method?: string;
    token?: string;
    body?: unknown;
    browser?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return new Promise<Answer>((resolve, reject) => {
    const { method = "GET", token, body, browser, headers } = init;
    const options = {
      method,
      agent: false,
      timeout: 20_000,
      rejectUnauthorized: false,
      headers: {
        ...(token && { Authorization: `Bearer ${token}` }),
        ...(browser && { "User-Agent": browser }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...headers,
      },
    };
    let sha256: string | null = null;
    const answered = (res: http.IncomingMessage) => {
      let text = "";
      if (url.startsWith("https")) {
        const { fingerprint256 } = (res.socket as TLSSocket).getPeerCertificate();
        sha256 = fingerprint256.replaceAll(":", "").toLowerCase();
      }
      res.on("data", (chunk: Buffer) => (text += chunk.toString()));
      const cookie = res.headers["set-cookie"]?.join("\n") ?? "";
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text, cookie, sha256 }));
      res.on("error", reject);
    };
    const req = url.startsWith("https")
      ? https.request(url, options, answered)
      : http.request(url, options, answered);
    req.on("timeout", () => req.destroy(new Error(`no answer from ${url}`)));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function until<T>(what: string, ms: number, look: () => Promise<T | null>): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(500)) {
    const found = await look().catch(() => null);
    if (found !== null) return found;
  }
  const { out } = await docker("logs", "--tail", "30", NAME);
  throw new Error(`${what} took too long\n${out}`);
}

/** Where the container answers here: over plain HTTP, and on the home network's port. */
let at = { local: "", home: "" };

/** Starts a container with the test's volumes, and waits until Docker calls it healthy. */
async function start(which = image) {
  const args = ["-d", "--name", NAME, "--hostname", "cairn", "--memory", "5g"]
    .concat(["--security-opt", "no-new-privileges:true", "-e", `CAIRN_ADDRESS=${ADDRESS}`])
    .concat(["-e", "CAIRN_NAME=Home server", "-e", "CAIRN_BACKUP_NAME=./backups"])
    .concat(["-p", "127.0.0.1::4180", "-p", "127.0.0.1::4182"])
    .concat(["-v", `${DATA}:/data`, "-v", `${BACKUPS}:/backups`]);
  await must("run", ...args, which);
  await ready();
}

async function ready() {
  await until("the start", 60_000, async () =>
    (await must("inspect", "-f", "{{.State.Health.Status}}", NAME)) === "healthy" ? true : null,
  );
  for (const tunnel of tunnels.splice(0)) tunnel.kill();
  const [local, home] = [await portOf(4180), await portOf(4182)];
  await until("the way in", 20_000, async () =>
    (await ask(`http://127.0.0.1:${local}/healthz`)).status === 200 &&
    (await ask(`http://127.0.0.1:${home}/`)).status === 200
      ? true
      : null,
  );
  at = { local: `http://127.0.0.1:${local}`, home: `127.0.0.1:${home}` };
}

/** What `docker exec cairn pair` prints: two links, and the code to type. */
async function pair() {
  const out = await must("exec", NAME, "pair");
  const [, code, hash] =
    /http:\/\/192\.168\.77\.7:4182\/#([0-9A-Z]{8})\.([\w-]{43})/.exec(out) ?? [];
  if (!code || !hash) throw new Error(`pair printed no link:\n${out}`);
  const sha256 = Buffer.from(hash, "base64url").toString("hex");
  const [, typed] = /type the code ([\w-]+)\./.exec(out) ?? [];
  const [, here] = /http:\/\/localhost:4180\/#([\w-]+)/.exec(out) ?? [];
  return { code, sha256, typed, here, qr: out.includes("\u2580") };
}

/** Opens Cairn's pages in a browser at this address, and connects it with what a link has. */
async function useBrowser(origin: string, code: string) {
  const page = await ask(`${origin}/`);
  const [, script = ""] = /src="(\/assets\/[\w.-]+\.js)"/.exec(page.body) ?? [];
  const pages = page.status === 200 && (await ask(`${origin}${script}`)).status === 200;
  const headers = { Origin: origin, "Sec-Fetch-Site": "same-origin" };
  const body = { code, name: "Firefox on Linux" };
  const { cookie } = await ask(`${origin}/api/browser`, { method: "POST", headers, body });
  const own = { headers: { Cookie: cookie.split(";")[0] ?? "" } };
  const me = await ask(`${origin}/api/devices/me`, own);
  return { pages, cookie, connected: me.status === 200 && me.body.includes("Firefox on Linux") };
}

/** The server's own port, over TLS with the one certificate that was in the link. */
function trusting(certificate: string) {
  const overHome = async (path: string, init: Parameters<typeof ask>[1] = {}) => {
    const answer = await ask(`https://${at.home}${path}`, init);
    if (answer.sha256 !== certificate) throw new Error("another certificate than in the link");
    return answer;
  };
  const json = async (path: string, init: Parameters<typeof ask>[1] = {}) => {
    const { status, body } = await overHome(path, init);
    if (status !== 200) throw new Error(`${path} answered ${status}: ${body}`);
    return JSON.parse(body) as Record<string, unknown>;
  };
  const connect = async (code: string, name: string, kind: "desktop" | "phone") =>
    (await json("/api/pair", { method: "POST", body: { code, name, kind } })).token as string;
  return { overHome, json, connect };
}
type Json = ReturnType<typeof trusting>["json"];

/** Answers the first questions, and writes a note. */
async function setUp(json: Json, token: string): Promise<void> {
  const { checkin_times, checkins_on } = await json("/api/settings", { token });
  const timezone = "America/Toronto";
  const body = { timezone, day_boundary_hour: 5, checkin_times, checkins_on, basics: [] };
  await json("/api/setup", { method: "POST", token, body });
  await json("/api/note", { method: "PUT", token, body: { text: "Still here" } });
}

/** Turns backups on, and waits for the first. */
async function backUp(json: Json, token: string, key: string): Promise<Backups> {
  await json("/api/backups", { method: "PUT", token, body: { folder: "/backups", key } });
  return until("the first backup", 60_000, async () => {
    const now = await backupsOf(json, token);
    return now.running || !now.checked_at ? null : now;
  });
}
const backupsOf = async (json: Json, token: string) =>
  (await json("/api/server/status", { token })).backups as Backups;

async function tryIt(): Promise<void> {
  const bare = await docker("run", "--rm", image);
  check(
    "it doesn't start without a place for the data",
    bare.code === 1 && bare.out.includes("Nothing is mounted at /data"),
    bare,
  );
  const elsewhere = await docker(
    "run",
    "--rm",
    "-e",
    "CAIRN_ADDRESS=100.64.1.2",
    "-v",
    `${DATA}:/data`,
    image,
  );
  check(
    "it says so when the address isn't a home network's",
    elsewhere.code === 1 && elsewhere.out.includes("CAIRN_ADDRESS should be"),
    elsewhere,
  );

  await start();
  check("it starts and is healthy", true);
  check(
    "the server doesn't run as root",
    /^Uid:\s+1000\s+1000/m.test(await must("exec", NAME, "cat", "/proc/1/status")),
  );
  const rights = await must(
    "exec",
    NAME,
    "stat",
    "-c",
    "%a %u %n",
    "/data",
    "/data/people/1/cairn.db",
    "/data/server/tls/home-network.pem",
    "/backups",
  );
  check(
    "nobody else can read the data",
    rights ===
      [
        "700 1000 /data",
        "600 1000 /data/people/1/cairn.db",
        "600 1000 /data/server/tls/home-network.pem",
        "700 1000 /backups",
      ].join("\n"),
    rights,
  );

  const page = () => ask(`http://${at.home}/`);
  check("a phone's page is closed at first", (await page()).body.includes("This page has closed"));
  const link = await pair();
  const open = await page();
  check(
    "pair opens it",
    open.status === 200 && open.body.includes("From Home server, over your Wi-Fi"),
  );
  check("it also prints a code for a camera", link.qr);
  check(
    "and one to type, which says which certificate is the server's",
    link.typed === withProof(`${link.code.slice(0, 4)}-${link.code.slice(4)}`, link.sha256),
    link.typed,
  );
  check("and a link for a browser on this machine", link.here === link.typed, link.here);
  const onComputer = await ask(`http://${at.home}/`, { browser: WINDOWS });
  check(
    "a computer gets Cairn in its browser, or the link to copy",
    ["In this browser", "In Cairn for Windows"].every((way) => onComputer.body.includes(way)),
  );
  const plain = await ask(`http://${at.home}/api/server`);
  check("the app itself isn't there without TLS", plain.status === 404, plain);

  const { overHome, json, connect } = trusting(link.sha256);
  const token = await connect(link.code, "Test PC", "desktop");
  check("a device connects, over TLS with the certificate in the link", typeof token === "string");
  check("the page closes with that", (await page()).body.includes("This page has closed"));

  const info = await json("/api/server", { token });
  check(
    "it's a new server, with voice and key points to download",
    info.set_up === false && info.voice_available === true && info.key_points_available === true,
    info,
  );
  await setUp(json, token);
  const network = await json("/api/home-network", { token });
  check(
    "devices hear this machine's address, not the container's",
    JSON.stringify(network.urls) === `["https://${ADDRESS}:4182"]`,
    network,
  );

  // What another machine's owner can only do from a connected PC.
  check("a connected PC may set the server up", info.can_manage === true);
  check("it says that it's in a container", info.in_container === true);
  const more = (await json("/api/phone-link", { method: "POST", token })) as PhoneLink;
  check("it gets a phone's link", more.url.startsWith(`http://${ADDRESS}:4182/#`), more);
  const phone = await connect(more.code ?? "", "Test phone", "phone");
  const refused = await overHome("/api/phone-link", { method: "POST", token: phone });
  check("a phone, connected with the typed code, may not", refused.status === 403, refused);

  const local = await useBrowser(at.local, (await pair()).here ?? "");
  check("the pages are there for a browser on this machine", local.pages);
  check(
    "it connects, and stays connected",
    local.connected && /HttpOnly/i.test(local.cookie),
    local,
  );
  const home = await useBrowser(`https://${at.home}`, (await pair()).typed ?? "");
  check("so does one on the home network, over TLS", home.pages && home.connected, home);
  check("its sign-in never goes without TLS", /^__Host-.*; Secure/i.test(home.cookie), home.cookie);

  const { only_folder: only } = await backupsOf(json, token);
  check(
    "backups have one folder, by its name outside",
    only?.folder === "/backups" && only.name === "./backups",
    only,
  );
  const early = await docker("exec", NAME, "key");
  check("there's no key before them", early.code === 1 && early.out.includes("no key"), early);
  const key = "2345-6789-ABCD-EFGH-JKMN-PQRS";
  const first = await backUp(json, token, key);
  check("a PC sets them up, and the first is opened again", first.state === "on", first);
  const secret = await overHome("/api/backups/key", { token });
  check("no PC gets the key after that", secret.status === 403, secret);
  check("the server shows it", (await must("exec", NAME, "key")) === key);

  const note = async () => (await json("/api/note", { token })).text;
  await must("restart", NAME);
  await ready();
  check("a restart keeps everything", (await note()) === "Still here");
  await must("rm", "-f", NAME);
  await start();
  check(
    "so does another container, as with an update",
    (await note()) === "Still here" && (await json("/api/server", { token })).set_up === true,
  );
  check("and backups stay on", (await backupsOf(json, token)).last_at === first.last_at);

  const restic = await must("exec", NAME, "/cairn/as-owner", "/cairn/restic", "version");
  check("restic runs", restic.startsWith("restic 0.20.0"), restic);
  const parakeet = await docker(
    "exec",
    NAME,
    "/cairn/as-owner",
    "/cairn/voice/parakeet-cli",
    "--help",
  );
  check("the program for voice runs", parakeet.code === 0, parakeet);
  const licenses = await must("exec", NAME, "cat", "/cairn/LICENSES.txt");
  check(
    "the licenses of what's in it are there",
    ["restic 0.20.0", "whisper.cpp", "Node.js 24", "better-sqlite3", "hono"].every((part) =>
      licenses.includes(part),
    ),
  );
  const missing = await must("exec", NAME, "sh", "-c", "ls -A /tmp; find /data ! -user node");
  check("nothing in the data is root's", missing === "", missing);

  if (extras) {
    for (const id of ["voice", "key_points"]) {
      await json(`/api/extras/${id}/download`, { method: "POST", token });
      // The server only calls it on once it has tried it with the real model.
      const { problem } = await until(id, 20 * 60_000, async () => {
        const { extras: all } = (await json("/api/extras", { token })) as {
          extras: { id: string; state: string; problem: string | null }[];
        };
        const one = all.find((extra) => extra.id === id);
        return one && one.state !== "downloading" ? one : null;
      });
      check(`${id} is downloaded and works`, problem === null, problem);
    }
  }

  const began = Date.now();
  await must("stop", NAME);
  const [code, logs] = [
    await must("inspect", "-f", "{{.State.ExitCode}}", NAME),
    await must("logs", NAME),
  ];
  check(
    "it stops by itself, not by force",
    code === "0" && logs.includes('"stopping"') && Date.now() - began < 9000,
    { code },
  );
  check("there are no errors in the log", !/"level":"error"/.test(logs), logs);
}

/** What `docker compose up -d --pull always` does to a server that someone uses. */
async function tryUpdate(older: string): Promise<void> {
  await remove();
  await start(older);
  const link = await pair();
  const { json, connect } = trusting(link.sha256);
  const token = await connect(link.code, "Test PC", "desktop");
  await setUp(json, token);
  const before = await backUp(json, token, "2345-6789-ABCD-EFGH-JKMN-PQRS");
  const { version } = await json("/api/server", { token });

  await must("rm", "-f", NAME);
  await start();
  const now = await json("/api/server", { token });
  const { text } = await json("/api/note", { token });
  check(
    `an update from ${String(version)} to ${String(now.version)} keeps everything`,
    now.set_up === true && text === "Still here",
    { now, text },
  );
  const after = await backupsOf(json, token);
  check("and its backups", after.state === "on" && after.last_at === before.last_at, after);
  const logs = await must("logs", NAME);
  check("it does so without an error", !/"level":"error"/.test(logs), logs);
  const [, count = "0"] = /"migrations applied".*?"count":(\d+)/.exec(logs) ?? [];
  console.log(`    changes to the database: ${count}`);
}

async function remove(): Promise<void> {
  for (const tunnel of tunnels.splice(0)) tunnel.kill();
  await docker("rm", "-f", NAME);
  await docker("volume", "rm", "-f", DATA, BACKUPS);
}

const started = Date.now();
try {
  await tryIt();
  if (from) await tryUpdate(from);
  console.log(
    `The image works: ${checks} checks in ${Math.round((Date.now() - started) / 1000)} s.`,
  );
} catch (err) {
  console.error(`\nFAILED: ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  await remove();
}
