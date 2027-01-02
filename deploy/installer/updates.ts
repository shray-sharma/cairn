// How an installed Cairn gets the next one (apps/desktop/src-tauri/src/updates.rs): it asks one
// address for latest.json, and only takes an installer that was signed, for the version it's
// announced with, by the key whose public half is built in. This makes and checks all of that.
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { forgetKeys, root } from "./pack.ts";

/** Where the releases are. */
export const REPOSITORY = "shray-sharma/cairn";
const RELEASES = `https://github.com/${REPOSITORY}/releases`;
/** The newest release that's published and not a pre-release. */
const ENDPOINT = `${RELEASES}/latest/download/latest.json`;
/** Where Cairn Test looks (try-update.ts). */
export const TEST_PORT = 4290;
const TEST_ADDRESS = `http://127.0.0.1:${TEST_PORT}`;

/** The public half of the update key. Without it an installer's Cairn has no updates. */
export const PUBLIC_KEY = path.join(import.meta.dirname, "update-key.pub");

/** The owner's key, which signs updates. Never in the repo. */
export const updateKeyFile = () =>
  process.env.CAIRN_UPDATE_KEY || path.join(homedir(), ".cairn", "update-key");

const cli = path.join(root, "apps", "desktop", "node_modules", "@tauri-apps", "cli", "tauri.js");

/** Tauri's own tool for keys and signatures. It asks for the password in the terminal. */
const signer = (args: string[], quiet = false): boolean => {
  // A key or a password that's set for another program isn't meant for this one.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith("TAURI_SIGNING_")),
  );
  const { status } = spawnSync(process.execPath, [cli, "signer", ...args], {
    cwd: root,
    env,
    stdio: quiet ? "ignore" : "inherit",
  });
  return status === 0;
};

/** Makes a key at `file`, and its public half at `file`.pub. Without a password only for tests. */
export function makeUpdateKey(file: string, noPassword = false): boolean {
  mkdirSync(path.dirname(file), { recursive: true });
  return signer(
    ["generate", "--write-keys", file, ...(noPassword ? ["--ci", "--password", ""] : [])],
    noPassword,
  );
}

/** The key that Cairn Test's updates are signed with: made on this PC, and good for nothing else. */
export function testUpdateKey(target: string): string {
  const file = path.join(target, "test-update-key");
  if (!existsSync(file) && !makeUpdateKey(file, true)) throw new Error("No test key was made");
  return file;
}

const base64 = (text: string) => Buffer.from(text.trim(), "base64");
/** The lines of a file that Tauri's tool made: minisign's format, in base64. */
const minisign = (text: string) => base64(text).toString("utf8").trim().split(/\r?\n/);

/** What's wrong with an installer's signature, as an installed Cairn would see it; null if nothing. */
export function signatureProblem(o: {
  installer: Buffer;
  signature: string;
  publicKey: string;
  version: string;
}): string | null {
  const key = base64(minisign(o.publicKey)[1] ?? "");
  const [, line = "", comment = "", global = ""] = minisign(o.signature);
  const signature = base64(line);
  const trusted = comment.replace(/^trusted comment: /, "");
  // Two letters for the kind, eight bytes that name the key, then the key or the signature.
  if (key.length !== 42 || signature.length !== 74) return "it can't be read";
  if (!key.subarray(2, 10).equals(signature.subarray(2, 10))) return "it's from another key";
  if (signature.toString("latin1", 0, 2) !== "ED") return "it's of a kind that isn't made any more";
  const x = key.subarray(10).toString("base64url");
  const ed25519 = createPublicKey({ format: "jwk", key: { kty: "OKP", crv: "Ed25519", x } });
  const signed = signature.subarray(10);
  const hash = createHash("blake2b512").update(o.installer).digest();
  if (!verify(null, hash, ed25519, signed)) return "it isn't for this file";
  const whole = Buffer.concat([signed, Buffer.from(trusted, "utf8")]);
  if (!verify(null, whole, ed25519, base64(global))) return "its comment was changed";
  if (!trusted.split("\t").includes(`version:${o.version}`)) return "it's for another version";
  return null;
}

/** Signs an installer and checks the result with the public key that's built into Cairn. */
export function signInstaller(o: {
  installer: string;
  version: string;
  key: string;
  publicKey: string;
  noPassword?: boolean;
}): string {
  const made = `${o.installer}.sig`;
  rmSync(made, { force: true });
  const password = o.noPassword ? ["--password", ""] : [];
  const args = ["sign", "--private-key-path", o.key, "--app-version", o.version, ...password];
  // A wrong password only asks again: the build before this takes minutes.
  let signed = false;
  for (let tries = o.noPassword ? 1 : 5; tries > 0 && !signed; tries -= 1) {
    if (!o.noPassword) forgetKeys();
    signed = signer([...args, o.installer], o.noPassword) && existsSync(made);
  }
  if (!signed) throw new Error("The installer wasn't signed");
  const signature = readFileSync(made, "utf8").trim();
  rmSync(made);
  const publicKey = readFileSync(o.publicKey, "utf8");
  const installer = readFileSync(o.installer);
  const problem = signatureProblem({ installer, signature, publicKey, version: o.version });
  if (problem) throw new Error(`No Cairn would take this signature: ${problem}`);
  return signature;
}

/** What Tauri needs to build updates in. Cairn's own Rust code looks whether it's there. */
export const updaterConfig = (publicKey: string, test: boolean) => ({
  plugins: {
    updater: {
      endpoints: [test ? `${TEST_ADDRESS}/latest.json` : ENDPOINT],
      pubkey: readFileSync(publicKey, "utf8").trim(),
      requireSignedVersion: true,
      windows: { installMode: "passive" },
      ...(test ? { dangerousInsecureTransportProtocol: true } : {}),
    },
  },
});

/** latest.json: the version that's new, and where its installer is. */
export const announcement = (o: {
  version: string;
  file: string;
  signature: string;
  date: Date;
  test: boolean;
}) => ({
  version: o.version,
  pub_date: o.date.toISOString(),
  platforms: {
    "windows-x86_64": {
      signature: o.signature,
      url: `${o.test ? TEST_ADDRESS : `${RELEASES}/download/v${o.version}`}/${o.file}`,
    },
  },
});

export const writeJson = (file: string, content: unknown) =>
  writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
