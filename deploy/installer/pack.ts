// Puts together a complete server that needs nothing but Windows: packed JavaScript, SQLite's
// driver, Node, the wrapper that makes it a service, restic for its backups, and the program for voice.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Edition } from "../../apps/server/src/install/install.ts";

export const root = path.join(import.meta.dirname, "..", "..");
const server = path.join(root, "apps", "server");

/** Node 24.24.0 for Windows x64, as published on nodejs.org. */
const NODE_SHA256 = "48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e";
/** WinSW-x64.exe 2.12.0, as in winget's manifest. */
const WINSW_SHA256 = "05b82d46ad331cc16bdc00de5c6332c1ef818df8ceefcd49c726553209b3a0da";
/** restic.exe 0.20.0 for Windows x64, from the zip on its GitHub releases page. */
const RESTIC_SHA256 = "2683eb2b061f11568b9132ac0242f183ba4b3a0ed7630f1186a57e889c82a0e2";

/** whisper-bin-x64.zip of whisper.cpp b5907, from its GitHub releases page. */
const WHISPER_SHA256 = "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b";
const WHISPER_ZIP = path.join(
  root,
  "../cairn-tools/stt/download/whisper-cpu-b5907/whisper-bin-x64.zip",
);
/** What that needs of Visual C++. Few PCs have none of it, and those have no way to know. */
const CRT_FILES = ["msvcp140.dll", "vcruntime140.dll", "vcruntime140_1.dll", "vcomp140.dll"];

export const sha256 = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

/** Copies a program into the stage, but only the exact one that was checked. */
function copyProgram(from: string, to: string, expected: string): void {
  if (sha256(from) !== expected) {
    throw new Error(`${path.basename(from)} isn't the expected version. See pack.ts.`);
  }
  cpSync(from, to);
}

/**
 * Drops the keys that were pressed until now. Before a password is asked for: the console keeps them
 * during a build, and an Enter among them would answer with an empty password.
 */
export function forgetKeys(): void {
  spawnSync("powershell.exe", ["-NoProfile", "-Command", "$Host.UI.RawUI.FlushInputBuffer()"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/** The file behind a command that winget installed, which is a link in the user profile. */
function findCommand(name: string): string {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const file = path.join(dir, `${name}.exe`);
    if (dir && existsSync(file)) return realpathSync(file);
  }
  throw new Error(`${name} isn't installed. See deploy/windows/README.md.`);
}

type Rolldown = {
  rolldown: (options: object) => Promise<{
    write: (options: object) => Promise<unknown>;
    close: () => Promise<void>;
  }>;
};

/** Packs the server with the bundler that Vite brings along. */
export async function bundle(out: string, setup?: string): Promise<void> {
  const vite = createRequire(path.join(root, "apps/web/package.json")).resolve("vite");
  const file = createRequire(vite).resolve("rolldown");
  const { rolldown } = (await import(pathToFileURL(file).href)) as Rolldown;
  const build = await rolldown({
    cwd: root,
    input: {
      main: path.join(server, "src/main.ts"),
      cli: path.join(server, "src/cli.ts"),
      ...(setup && { setup }),
    },
    platform: "node",
    external: ["better-sqlite3"],
    logLevel: "warn",
  });
  await build.write({
    dir: out,
    format: "esm",
    entryFileNames: "[name].mjs",
    chunkFileNames: "[name]-[hash].mjs",
  });
  await build.close();
}

/** What better-sqlite3 loads at run time: its JavaScript and the driver for this one platform. */
export function copySqlite(modules: string, platform: string): void {
  const from = path.dirname(
    createRequire(path.join(server, "package.json")).resolve("better-sqlite3/package.json"),
  );
  const to = path.join(modules, "better-sqlite3");
  const files = [
    "package.json",
    "LICENSE",
    ...["index", "binding", "database", "sqlite-error", "util"].map((name) => `lib/${name}.js`),
    "lib/methods",
    `prebuilds/${platform}.node`,
  ];
  for (const file of files) cpSync(path.join(from, file), path.join(to, file), { recursive: true });
}

/** What's in a folder; nothing if it isn't one. */
function inside(folder: string): string[] {
  try {
    return readdirSync(folder).map((name) => path.join(folder, name));
  } catch {
    return [];
  }
}

/** The newest of Visual C++'s files for other programs to bring along, from any Visual Studio here. */
function findCrt(name: string): string {
  const programs = [process.env["ProgramFiles(x86)"], process.env.ProgramFiles];
  const found = programs
    .flatMap((folder) => inside(path.join(folder ?? "C:/Program Files", "Microsoft Visual Studio")))
    // Its years, then its editions, such as 2022 and BuildTools.
    .flatMap(inside)
    .flatMap((edition) => inside(path.join(edition, "VC/Redist/MSVC")))
    .filter((version) => /^\d/.test(path.basename(version)))
    .toSorted((a, b) => path.basename(b).localeCompare(path.basename(a), "en", { numeric: true }))
    .flatMap((version) => inside(path.join(version, "x64")))
    .filter((part) => /\.(CRT|OpenMP)$/.test(part))
    .map((part) => path.join(part, name))
    .find((file) => existsSync(file));
  if (!found) throw new Error(`${name} isn't in any Visual Studio here. See README.md.`);
  return found;
}

/** The program that turns speech into text. Its model is downloaded by who wants it (voice-extra.ts). */
function copyVoice(to: string): void {
  if (!existsSync(WHISPER_ZIP)) throw new Error(`${WHISPER_ZIP} is missing. See README.md.`);
  if (sha256(WHISPER_ZIP) !== WHISPER_SHA256) {
    throw new Error("whisper-bin-x64.zip isn't the expected version. See pack.ts.");
  }
  mkdirSync(to, { recursive: true });
  const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  const files = ["parakeet-cli.exe", "parakeet.dll", "ggml.dll", "ggml-base.dll", "ggml-cpu-*.dll"];
  const { status, stderr } = spawnSync(
    tar,
    ["-xf", WHISPER_ZIP, "-C", to, "--strip-components", "1", ...files.map((f) => `Release/${f}`)],
    { encoding: "utf8" },
  );
  if (status !== 0) throw new Error(`whisper-bin-x64.zip can't be unpacked:\n${stderr}`);
  for (const name of CRT_FILES) cpSync(findCrt(name), path.join(to, name));
}

export function copyMigrations(to: string): void {
  const migrations = path.join(server, "drizzle");
  const wanted = readdirSync(migrations).filter((name) => name.endsWith(".sql"));
  for (const file of [...wanted, "meta/_journal.json"]) {
    cpSync(path.join(migrations, file), path.join(to, file));
  }
}

/** Cairn's pages for a browser, the same ones as in the desktop app. */
export function buildPages(to: string): void {
  const web = path.join(root, "apps", "web");
  const vite = createRequire(path.join(web, "package.json")).resolve("vite/package.json");
  const command = path.join(path.dirname(vite), "bin", "vite.js");
  const args = ["build", "--outDir", path.resolve(to), "--emptyOutDir", "--logLevel", "warn"];
  const { status } = spawnSync(process.execPath, [command, ...args], {
    cwd: web,
    stdio: "inherit",
  });
  if (status !== 0) throw new Error("the pages for a browser can't be built");
}

export type PackOptions = {
  /** Emptied first. Becomes one server folder on the PC. */
  stage: string;
  edition: Edition;
  /** try.ts brings its own setup. */
  setup?: string;
};

export async function packServer({ stage, edition, setup }: PackOptions): Promise<void> {
  rmSync(stage, { recursive: true, force: true });
  const dist = path.join(stage, "app", "dist");
  await bundle(dist, setup ?? path.join(server, "src/install/setup.ts"));
  copySqlite(path.join(dist, "node_modules"), "win32-x64");
  copyMigrations(path.join(stage, "drizzle"));
  buildPages(path.join(stage, "web"));
  copyProgram(process.execPath, path.join(stage, "node.exe"), NODE_SHA256);
  copyProgram(findCommand("winsw"), path.join(stage, "cairn-server.exe"), WINSW_SHA256);
  copyProgram(findCommand("restic"), path.join(stage, "restic.exe"), RESTIC_SHA256);
  copyVoice(path.join(stage, "voice"));
  writeEdition(stage, edition);
}

export const writeEdition = (stage: string, edition: Edition) =>
  writeFileSync(path.join(stage, "edition.json"), `${JSON.stringify(edition, null, 2)}\n`);

export function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/** Starts the packed server with nothing around it, and waits until it answers. */
export async function testServer(stage: string): Promise<number> {
  const node = path.join(stage, "node.exe");
  const dist = path.join(stage, "app", "dist");
  const bare = { SystemRoot: process.env.SystemRoot ?? "C:\\Windows", PATH: "" };

  // Without a command, setup only shows how it's used. That's enough to see that it loads.
  const setup = spawnSync(node, [path.join(dist, "setup.mjs")], { env: bare, encoding: "utf8" });
  if (setup.status !== 2) throw new Error(`setup.mjs doesn't load:\n${setup.stderr}`);
  const voice = spawnSync(path.join(stage, "voice", "parakeet-cli.exe"), ["--help"], {
    env: bare,
    encoding: "utf8",
  });
  if (voice.status !== 0) throw new Error(`parakeet-cli.exe doesn't run:\n${voice.stderr}`);

  const data = mkdtempSync(path.join(tmpdir(), "cairn-pack-"));
  const port = await freePort();
  const started = performance.now();
  const child = spawn(node, [path.join(dist, "main.mjs")], {
    env: {
      ...bare,
      CAIRN_DATA_DIR: path.join(data, "1"),
      CAIRN_PORT: String(port),
      CAIRN_WEB: path.join(stage, "web"),
    },
    cwd: stage,
    stdio: ["ignore", "ignore", "pipe"],
  });
  let errors = "";
  child.stderr.on("data", (chunk: Buffer) => (errors += chunk.toString()));
  const ended = new Promise((resolve) => child.once("exit", resolve));
  try {
    while (performance.now() - started < 30_000 && child.exitCode === null) {
      const answer = await fetch(`http://127.0.0.1:${port}/healthz`).catch(() => null);
      if (answer?.ok) {
        const ms = Math.round(performance.now() - started);
        const page = await fetch(`http://127.0.0.1:${port}/`);
        if (!page.ok) throw new Error("the packed server doesn't have the pages for a browser");
        return ms;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`the packed server didn't answer:\n${errors}`);
  } finally {
    child.kill();
    await ended;
    rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
