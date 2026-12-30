// Builds the installer: `pnpm installer`, or `pnpm installer --test` for "Cairn Test", which
// installs next to a real one. `--no-phone` leaves the Android app out. The result is in
// dist/installer. See README.md.
//
// `--release`, from release.ts: for everybody, so without a Google client and never without
// updates. `--as 1.9.9`, only with --test: another version, for Cairn Test to update to.
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir, hostname, userInfo } from "node:os";
import path from "node:path";
import type { Edition } from "../../apps/server/src/install/install.ts";
import { googleFor, googleLine, writeGoogleClient } from "./google.ts";
import { licenses } from "./licenses.ts";
import { writeLook } from "./look.ts";
import { packServer, root, sha256, testServer } from "./pack.ts";
import { apkContents, buildPhoneApp } from "./phone.ts";
import {
  announcement,
  PUBLIC_KEY,
  REPOSITORY,
  signInstaller,
  testUpdateKey,
  updaterConfig,
  writeJson,
} from "./updates.ts";

const desktop = path.join(root, "apps", "desktop");
const target = path.join(desktop, "src-tauri", "target", "installer");

const git = (...args: string[]) => {
  const { stdout, status } = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return status === 0 ? stdout.trim() : "";
};
const megabytes = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export type TauriOptions = {
  command: "build" | "bundle";
  configs: string[];
  stage: string;
  service: string;
  target: string;
};

/** Runs the Tauri CLI and returns the installer it made. */
export function tauri(o: TauriOptions): string {
  const bundles = path.join(o.target, "release", "bundle", "nsis");
  rmSync(bundles, { recursive: true, force: true });
  const look = path.join(o.target, "look");
  writeLook(look);
  // Rust writes the paths of source files into the program, and those have the account name in them.
  const cargoHome = process.env.CARGO_HOME ?? path.join(homedir(), ".cargo");
  const rustupHome = process.env.RUSTUP_HOME ?? path.join(homedir(), ".rustup");
  const remap = [
    [cargoHome, "cargo"],
    [rustupHome, "rustup"],
    [root, "cairn"],
  ].map(([from, to]) => `--remap-path-prefix=${from}=${to}`);
  execFileSync(
    process.execPath,
    [
      path.join(desktop, "node_modules/@tauri-apps/cli/tauri.js"),
      o.command,
      "--bundles",
      "nsis",
      ...o.configs.flatMap((config) => ["--config", config]),
    ],
    {
      cwd: desktop,
      stdio: "inherit",
      env: {
        ...process.env,
        CARGO_TARGET_DIR: o.target,
        CARGO_ENCODED_RUSTFLAGS: remap.join("\x1f"),
        CARGO_BUILD_JOBS: process.env.CARGO_BUILD_JOBS ?? "6",
        // For installer.nsi
        CAIRN_STAGE: o.stage,
        CAIRN_LOOK: look,
        CAIRN_WINDOW: path.join(import.meta.dirname, "window.nsh"),
        CAIRN_FOLDER_SCRIPT: path.join(import.meta.dirname, "folder.ps1"),
        CAIRN_SERVICE: o.service,
      },
    },
  );
  const made = readdirSync(bundles).find((name) => name.endsWith(".exe"));
  if (!made) throw new Error("Tauri made no installer");
  return path.join(bundles, made);
}

/** What must not be in anything a friend gets. Read here, so that it's never in the repo. */
function personalDetails(): string[] {
  const paths = [root, homedir()].flatMap((dir) => [
    dir,
    dir.replaceAll("\\", "/"),
    dir.replaceAll("\\", "\\\\"),
  ]);
  const names = [
    userInfo().username,
    hostname(),
    git("config", "user.name"),
    git("config", "user.email"),
  ];
  return [...names, ...paths].filter(Boolean);
}

/** Stops the build if a file has a personal detail in it, as UTF-8 or UTF-16, in any case. */
function searchFiles(files: string[]): void {
  const needles = personalDetails().flatMap((text) =>
    (["utf8", "utf16le"] as const).map((as) =>
      Buffer.from(text, as).toString("latin1").toLowerCase(),
    ),
  );
  const found = files.filter((file) => {
    const contents = [readFileSync(file), ...(file.endsWith(".apk") ? apkContents(file) : [])];
    return contents.some((content) => {
      // Where updates come from is no secret, and may have a name in it.
      const text = content.toString("latin1").toLowerCase().replaceAll(REPOSITORY, "");
      return needles.some((needle) => text.includes(needle));
    });
  });
  if (found.length > 0) {
    throw new Error(`Personal details (a name or a path of this PC) are in:\n${found.join("\n")}`);
  }
}

const filesIn = (dir: string) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name));

async function main() {
  const test = process.argv.includes("--test");
  const release = process.argv.includes("--release");
  const as = process.argv.indexOf("--as");
  if (as > 0 && !test) throw new Error("--as is only for --test");
  const { version } =
    as > 0
      ? { version: process.argv[as + 1] ?? "" }
      : (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { version: string });
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`"${version}" isn't a version`);
  const edition: Edition = test
    ? { name: "Cairn Test", service: "cairn-test-server", port: 4280, version }
    : { name: "Cairn", service: "cairn-server", port: 4180, version };
  const binary = test ? "cairn-desktop-test.exe" : "cairn-desktop.exe";
  console.log(`${edition.name} ${version}, from commit ${git("rev-parse", "--short", "HEAD")}`);
  if (git("status", "--porcelain")) {
    console.warn("Warning: there are uncommitted changes, and they are in this installer.");
  }

  // Before anything slow: something wrong with it stops the build.
  const google = release ? null : googleFor(root, test);
  const testKey = test ? testUpdateKey(target) : undefined;
  const publicKey = testKey ? `${testKey}.pub` : PUBLIC_KEY;
  const updates = existsSync(publicKey);
  if (release && !updates) throw new Error("A release needs the update key");
  const included = () => {
    console.log(release ? "Google Calendar: people enter their own client" : googleLine(google));
    console.log(
      updates
        ? "Updates: included"
        : "Updates: NOT INCLUDED, so this Cairn never says that there's a new version. There's no update-key.pub.",
    );
  };
  included();

  // Then this, because it can ask for a password.
  const phone = path.join(target, "phone");
  const withPhone = !process.argv.includes("--no-phone");
  if (withPhone) buildPhoneApp(test, version, phone);

  const stage = path.join(target, "stage");
  await packServer({ stage, edition });
  if (withPhone) cpSync(phone, path.join(stage, "phone"), { recursive: true });
  if (google) writeGoogleClient(stage, google);
  const { text, missing } = licenses();
  writeFileSync(path.join(stage, "LICENSES.txt"), text);
  console.log(`Licences: no licence file from ${missing.length} parts: ${missing.join(", ")}`);
  const files = filesIn(stage);
  const size = files.reduce((sum, file) => sum + statSync(file).size, 0);
  console.log(`Server: ${files.length} files, ${megabytes(size)}`);
  searchFiles(files);
  console.log(`Server: answered after ${await testServer(stage)} ms with nothing around it`);

  const configs = ["src-tauri/tauri.installer.conf.json"];
  if (test) configs.push("src-tauri/tauri.installer.test.conf.json");
  // The version too: with --as it isn't the one in package.json, where Tauri looks.
  const config = path.join(target, "this-build.conf.json");
  writeJson(config, { version, ...(updates ? updaterConfig(publicKey, test) : {}) });
  configs.push(config);
  const made = tauri({ command: "build", configs, stage, service: edition.service, target });

  // The app keeps its pages compressed, so look at them where they came from too.
  const pages = filesIn(path.join(root, "apps", "web", "dist"));
  searchFiles([path.join(target, "release", binary), ...pages, made]);
  console.log("No personal details found.");

  // The owner's own server isn't from an installer: a deploy takes the app from here.
  if (withPhone && !test) {
    cpSync(phone, path.join(root, "dist", "phone"), { recursive: true });
  }

  const out = path.join(root, "dist", "installer");
  const file = `${edition.name.replaceAll(" ", "-")}-${version}.exe`;
  mkdirSync(out, { recursive: true });
  const result = path.join(out, file);
  copyFileSync(made, result);
  if (testKey) {
    // For try-update.ts. A real one is signed and announced by release.ts.
    const served = path.join(out, "test");
    mkdirSync(served, { recursive: true });
    copyFileSync(made, path.join(served, file));
    const signature = signInstaller({
      installer: path.join(served, file),
      version,
      key: testKey,
      publicKey,
      noPassword: true,
    });
    const latest = announcement({ version, file, signature, date: new Date(), test });
    writeJson(path.join(served, "latest.json"), latest);
  }
  console.log(`\n${result}\n${megabytes(statSync(result).size)}, SHA-256 ${sha256(result)}`);
  // Again where it's seen: the first line is far up by now.
  included();
}

if (import.meta.main) await main();
