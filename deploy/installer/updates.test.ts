import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  announcement,
  makeUpdateKey,
  signatureProblem,
  signInstaller,
  updaterConfig,
} from "./updates.ts";

describe("updates", () => {
  let dir: string;
  let signature: string;
  const at = (name: string) => path.join(dir, name);
  const problem = (change: Partial<Parameters<typeof signatureProblem>[0]> = {}) =>
    signatureProblem({
      installer: readFileSync(at("Cairn-9.9.9.exe")),
      signature,
      publicKey: readFileSync(at("key.pub"), "utf8"),
      version: "9.9.9",
      ...change,
    });

  // With Tauri's own tool, so that a new version of it which signs in another way is noticed.
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "cairn-updates-"));
    writeFileSync(at("Cairn-9.9.9.exe"), "made up");
    if (![at("key"), at("other")].every((file) => makeUpdateKey(file, true))) {
      throw new Error("No keys were made");
    }
    signature = signInstaller({
      installer: at("Cairn-9.9.9.exe"),
      version: "9.9.9",
      key: at("key"),
      publicKey: at("key.pub"),
      noPassword: true,
    });
  }, 30_000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("takes a signature for this file, this version and this key only", () => {
    expect(problem()).toBeNull();
    expect(problem({ installer: Buffer.from("changed") })).toBe("it isn't for this file");
    expect(problem({ version: "9.9.10" })).toBe("it's for another version");
    expect(problem({ publicKey: readFileSync(at("other.pub"), "utf8") })).toBe(
      "it's from another key",
    );
    expect(problem({ signature: "" })).toBe("it can't be read");
    const text = Buffer.from(signature, "base64").toString("utf8");
    const changed = Buffer.from(text.replace("version:9.9.9", "version:9.9.8")).toString("base64");
    expect(problem({ signature: changed, version: "9.9.8" })).toBe("its comment was changed");
  });

  it("stops when the key doesn't belong to the public one that's built in", () => {
    const wrong = {
      installer: at("Cairn-9.9.9.exe"),
      version: "9.9.9",
      key: at("other"),
      publicKey: at("key.pub"),
      noPassword: true,
    };
    expect(() => signInstaller(wrong)).toThrow("it's from another key");
  });

  it("announces an installer at the address of its release", () => {
    const date = new Date("2027-01-02T03:04:05Z");
    const made = { version: "9.9.9", file: "Cairn-9.9.9.exe", signature, date };
    expect(announcement({ ...made, test: false })).toEqual({
      version: "9.9.9",
      pub_date: "2027-01-02T03:04:05.000Z",
      platforms: {
        "windows-x86_64": {
          signature,
          url: "https://github.com/shray-sharma/cairn/releases/download/v9.9.9/Cairn-9.9.9.exe",
        },
      },
    });
  });

  it("lets only Cairn Test use an address without https", () => {
    const real = updaterConfig(at("key.pub"), false).plugins.updater;
    expect(real).not.toHaveProperty("dangerousInsecureTransportProtocol");
    expect(real.endpoints).toEqual([
      "https://github.com/shray-sharma/cairn/releases/latest/download/latest.json",
    ]);
    expect(real.requireSignedVersion).toBe(true);
    const test = updaterConfig(at("key.pub"), true).plugins.updater;
    expect(test.endpoints).toEqual(["http://127.0.0.1:4290/latest.json"]);
  });
});
