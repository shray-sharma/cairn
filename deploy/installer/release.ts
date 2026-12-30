// Makes a release on GitHub, as a draft: `pnpm release`. It builds the installer, signs it, and
// uploads it with latest.json, which is what an installed Cairn asks for. GitHub then builds the
// server's image from the same commit, tries it, and keeps it under its version. Nobody hears of
// either: publishing the draft, on GitHub, is what offers the update to everyone. See README.md.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildImage, canBeDownloaded } from "../docker/publish.ts";
import { root } from "./pack.ts";
import {
  announcement,
  PUBLIC_KEY,
  REPOSITORY,
  signInstaller,
  updateKeyFile,
  writeJson,
} from "./updates.ts";

/** Runs a program and returns what it says; null if it fails. */
const ask = (program: string, ...args: string[]): string | null => {
  const { status, stdout } = spawnSync(program, args, { cwd: root, encoding: "utf8" });
  return status === 0 ? stdout.trim() : null;
};
const must = (program: string, ...args: string[]): string => {
  const answer = ask(program, ...args);
  if (answer === null) throw new Error(`This failed: ${program} ${args.join(" ")}`);
  return answer;
};

/** The first thing that's in the way, before anything slow; null if nothing is. */
function problem(tag: string): string | null {
  if (!existsSync(PUBLIC_KEY)) return "There's no update key. Make one: pnpm installer:update-key";
  if (!existsSync(updateKeyFile())) return `The update key isn't at ${updateKeyFile()}.`;
  if (must("git", "status", "--porcelain")) return "There are uncommitted changes.";
  const repo = ask("gh", "repo", "view", REPOSITORY, "--json", "visibility");
  if (repo === null) return `gh can't open ${REPOSITORY}. Is it installed and signed in?`;
  if ((JSON.parse(repo) as { visibility: string }).visibility !== "PUBLIC") {
    return `${REPOSITORY} is private, so nobody could download the release.`;
  }
  const releases = must("gh", "release", "list", "-R", REPOSITORY, "--json", "tagName");
  if ((JSON.parse(releases) as { tagName: string }[]).some((r) => r.tagName === tag)) {
    return `There's a release ${tag} already. Raise the version in package.json.`;
  }
  const head = must("git", "rev-parse", "HEAD");
  if (ask("gh", "api", `repos/${REPOSITORY}/commits/${head}`, "--jq", ".sha") !== head) {
    return `The newest commit isn't in ${REPOSITORY}. Push it first.`;
  }
  return null;
}

/** What's new, from the commits since the last release. It's there to be edited on GitHub. */
function notes(): string {
  const last = ask("git", "describe", "--tags", "--abbrev=0", "--match", "v*");
  if (!last) return "";
  return must("git", "log", "--reverse", "--format=%s", `${last}..HEAD`)
    .split("\n")
    .filter((line) => line && !/^\d+\.\d+\.\d+$/.test(line))
    .map((line) => `- ${line}`)
    .join("\n");
}

const { version } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
  version: string;
};
const tag = `v${version}`;
// Tags that were made on GitHub, by the releases before.
ask("git", "fetch", "--tags", "--quiet");
const wrong = problem(tag);
if (wrong) {
  console.error(wrong);
  process.exit(1);
}

const build = spawnSync(
  process.execPath,
  [path.join(import.meta.dirname, "build.ts"), "--release"],
  { cwd: root, stdio: "inherit" },
);
if (build.status !== 0) process.exit(1);

// For the image: only this PC can sign the Android app.
const phone = ["cairn.apk", "app.json"].map((name) => path.join(root, "dist", "phone", name));
const { version: phoneVersion } = JSON.parse(readFileSync(phone[1]!, "utf8")) as {
  version: string;
};
if (phoneVersion !== version) {
  console.error(`The Android app in dist/phone is ${phoneVersion}, not ${version}.`);
  process.exit(1);
}

const out = path.join(root, "dist", "installer");
const file = `Cairn-${version}.exe`;
const installer = path.join(out, file);
console.log("\nSigning the update. Type the password of the update key.");
const signature = signInstaller({
  installer,
  version,
  key: updateKeyFile(),
  publicKey: PUBLIC_KEY,
});
const latest = path.join(out, "latest.json");
writeJson(latest, announcement({ version, file, signature, date: new Date(), test: false }));
const notesFile = path.join(out, "notes.md");
writeFileSync(notesFile, notes());

const head = must("git", "rev-parse", "HEAD");
const where = ["-R", REPOSITORY, "--draft", "--target", head];
const what = ["--title", `Cairn ${version}`, "--notes-file", notesFile];
const files = [installer, latest, ...phone];
const url = must("gh", "release", "create", tag, ...files, ...where, ...what);
console.log(`\nThe draft is there: ${url}`);

console.log("GitHub now builds the server's image and tries it. That takes a few minutes.");
const { works, run } = buildImage(tag);
if (!works) {
  console.error(`
The image isn't ready, so don't publish the draft yet. See how it went: ${run}
If it failed, choose Re-run failed jobs there. If something has to change in the code, delete the
draft first, and run pnpm release again after that.`);
  process.exit(1);
}
if (!(await canBeDownloaded(version))) {
  console.log(`
The image works, but only you can download it. Before you publish, make it public here, once for
all versions, with Change visibility:
https://github.com/users/${REPOSITORY.replace("/", "/packages/container/")}/settings`);
}
console.log(`
Check what's new, then choose Publish release: ${url}
That offers it to everyone, the image too.`);
