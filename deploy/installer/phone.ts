// The Android app that goes into the installer: built with Gradle, signed, and checked. The password
// of the key is only between the person and Android's own tool, which asks for it in the terminal.
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";
import { forgetKeys, root } from "./pack.ts";

/** The key's name in its file. */
export const ALIAS = "cairn";
const android = path.join(root, "apps", "android");
/** The SHA-256 of the certificate that all of Cairn's apps so far are signed with. */
const CERTIFICATE = path.join(import.meta.dirname, "android-certificate.txt");

/** The owner's key. Never in the repo. */
export const keyFile = () =>
  process.env.CAIRN_ANDROID_KEY || path.join(homedir(), ".cairn", "android-key.p12");

/** A program of the Java that comes with Android Studio. */
export function java(name: "java" | "keytool"): string {
  const home = process.env.JAVA_HOME || "C:\\Program Files\\Android\\Android Studio\\jbr";
  const file = path.join(home, "bin", `${name}.exe`);
  if (!existsSync(file)) throw new Error(`There's no ${file}. Set JAVA_HOME to a Java.`);
  return file;
}

/** The newest installed build-tools of the Android SDK. */
function buildTools(): string {
  const sdk =
    process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA ?? "", "Android", "Sdk");
  const all = path.join(sdk, "build-tools");
  const newest = (existsSync(all) ? readdirSync(all) : [])
    .filter((name) => /^\d+\.\d+\.\d+$/.test(name))
    .toSorted((a, b) => a.localeCompare(b, "en", { numeric: true }))
    .at(-1);
  if (!newest) throw new Error(`There are no Android build-tools in ${all}.`);
  return path.join(all, newest);
}

/** Runs apksigner. What it asks and says goes to the terminal, except with `read`. */
function apksigner(args: string[], read = false): string {
  const jar = path.join(buildTools(), "lib", "apksigner.jar");
  const all = ["--enable-native-access=ALL-UNNAMED", "-jar", jar, ...args];
  const output = execFileSync(java("java"), all, {
    encoding: "utf8",
    stdio: read ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  return output ?? "";
}

/** Signs an APK again, in place of the signature it has. apksigner asks for the key's password. */
export function signApk(from: string, to: string, key: string): void {
  forgetKeys();
  console.log("Signing the Android app. Type the password of its key.");
  const signer = ["--ks", key, "--ks-type", "PKCS12", "--ks-key-alias", ALIAS];
  apksigner(["sign", ...signer, "--v4-signing-enabled", "false", "--out", to, from]);
}

/** Checks an APK's signature, and returns the SHA-256 of the one certificate it's signed with. */
export function certificateOf(apk: string): string {
  const output = apksigner(["verify", "--print-certs", apk], true);
  const found = new Set(
    [...output.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/g)].map((m) => m[1]!),
  );
  const [sha256] = found;
  if (!sha256 || found.size > 1) throw new Error(`${apk} isn't signed with one certificate`);
  return sha256;
}

/** Phones only take an update that's signed with the same key. The first one is remembered. */
export function checkCertificate(sha256: string, file = CERTIFICATE): void {
  if (!existsSync(file)) {
    writeFileSync(file, `${sha256}\n`);
    console.log(`The key's certificate is in ${file} now. Commit that file.`);
  } else if (readFileSync(file, "utf8").trim() !== sha256) {
    throw new Error(
      `The Android app is signed with another key than before, so phones couldn't update it. ${file} has the certificate it was.`,
    );
  }
}

export type About = { id: string; version_code: number; version: string };

/** What the finished APK says it is. */
export function aboutApk(apk: string): About {
  const output = execFileSync(path.join(buildTools(), "aapt2.exe"), ["dump", "badging", apk], {
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
  const found = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(output);
  if (!found) throw new Error(`${apk} has no name or version`);
  return { id: found[1]!, version_code: Number(found[2]), version: found[3]! };
}

/** What the edition's app has to be. The same as in apps/android/app/build.gradle.kts. */
export function expected(test: boolean, version: string): About {
  const [major, minor, patch] = version.split(".").map(Number) as [number, number, number];
  return {
    id: test ? "app.cairn.planner.test" : "app.cairn.planner",
    version_code: major * 1_000_000 + minor * 1_000 + patch,
    version,
  };
}

function gradle(test: boolean): string {
  const wrapper = path.join(android, "gradle", "wrapper", "gradle-wrapper.jar");
  const args = ["-jar", wrapper, "-p", android, ":app:assembleRelease", "--no-daemon"];
  execFileSync(java("java"), test ? [...args, "-Pedition=test"] : args, { stdio: "inherit" });
  return path.join(android, "app/build/outputs/apk/release/app-release.apk");
}

/**
 * Makes `to` with cairn.apk and app.json. Gradle signs with Android's debug key, which is enough for
 * Cairn Test; the real one is signed again with the owner's.
 */
export function buildPhoneApp(test: boolean, version: string, to: string): void {
  const key = keyFile();
  if (!test && !existsSync(key)) {
    throw new Error(
      `The key for the Android app isn't at ${key}. Make one with: pnpm installer:key. Or build without the app: pnpm installer --no-phone`,
    );
  }
  rmSync(to, { recursive: true, force: true });
  mkdirSync(to, { recursive: true });
  const built = gradle(test);
  const apk = path.join(to, "cairn.apk");
  if (test) cpSync(built, apk);
  else signApk(built, apk, key);

  const certificate = certificateOf(apk);
  const about = aboutApk(apk);
  const wanted = expected(test, version);
  if (JSON.stringify(about) !== JSON.stringify(wanted)) {
    throw new Error(`The app is ${JSON.stringify(about)}, not ${JSON.stringify(wanted)}`);
  }
  if (!test) checkCertificate(certificate);
  writeFileSync(path.join(to, "app.json"), `${JSON.stringify(about, null, 2)}\n`);
}

/** Every file in an APK, which is a zip, uncompressed. */
export function apkContents(apk: string): Buffer[] {
  const contents: Buffer[] = [];
  const zip = readFileSync(apk);
  const end = zip.lastIndexOf("PK\x05\x06", undefined, "latin1");
  if (end < 0) throw new Error(`${apk} isn't a zip`);
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error(`${apk} can't be read`);
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const [name, extra, comment] = [28, 30, 32].map((n) => zip.readUInt16LE(at + n)) as [
      number,
      number,
      number,
    ];
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(start, start + packed);
    const content = method === 0 ? bytes : inflateRawSync(bytes);
    if (content.length !== size) throw new Error(`${apk} can't be read`);
    contents.push(content);
    at += 46 + name + extra + comment;
  }
  return contents;
}
