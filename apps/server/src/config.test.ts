import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { saveGoogleClient } from "./google-client.ts";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "cairn-config-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const at = (CAIRN_ADDRESS?: string) =>
  loadConfig({ CAIRN_DATA_DIR: tempDir(), CAIRN_ADDRESS }).homeAddress;

/** The Google client a server finds, with this in the file that came with the installer. */
const googleWith = (env: NodeJS.ProcessEnv, content?: unknown) => {
  const dir = tempDir();
  const file = path.join(dir, "google.json");
  if (content !== undefined) {
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
  const config = loadConfig({ CAIRN_DATA_DIR: dir, CAIRN_GOOGLE_CLIENT: file, ...env });
  return { google: config.google, problem: config.googleProblem };
};

describe("loadConfig", () => {
  it("defaults to <repo>/data/dev inside the repo checkout", () => {
    const repo = tempDir();
    writeFileSync(path.join(repo, ".git"), "gitdir: elsewhere");
    expect(loadConfig({}, { repoRoot: repo }).dataDir).toBe(path.join(repo, "data", "dev"));
  });

  it("requires CAIRN_DATA_DIR outside the repo checkout", () => {
    // A deployed export has the workspace files but no .git.
    const notRepo = tempDir();
    writeFileSync(path.join(notRepo, "pnpm-workspace.yaml"), "");
    expect(() => loadConfig({}, { repoRoot: notRepo })).toThrow(/CAIRN_DATA_DIR/);
    expect(loadConfig({ CAIRN_DATA_DIR: notRepo }, { repoRoot: notRepo }).dataDir).toBe(notRepo);
  });

  it("allows the Vite dev origin only inside the repo checkout", () => {
    const repo = tempDir();
    writeFileSync(path.join(repo, ".git"), "gitdir: elsewhere");
    expect(loadConfig({}, { repoRoot: repo }).corsOrigins).toContain("http://localhost:5173");

    const deployed = tempDir();
    const config = loadConfig({ CAIRN_DATA_DIR: deployed }, { repoRoot: deployed });
    expect(config.corsOrigins).toEqual(["http://tauri.localhost", "https://tauri.localhost"]);
  });

  it("takes this machine's address on the home network, and nothing else", () => {
    expect(at()).toBeUndefined();
    expect(at(" ")).toBeUndefined();
    expect(at(" 192.168.1.50 ")).toBe("192.168.1.50");
    // This machine itself, Tailscale, the internet, a name, and one with more than the address.
    const wrong = ["127.0.0.1", "100.64.1.2", "8.8.8.8", "nas.local", "http://192.168.1.50", "::1"];
    for (const address of wrong) expect(() => at(address)).toThrow(/CAIRN_ADDRESS should be/);
  });

  it("stays off the home network unless it's given a port for it", () => {
    const dir = tempDir();
    expect(loadConfig({ CAIRN_DATA_DIR: dir }).homePort).toBeUndefined();
    expect(loadConfig({ CAIRN_DATA_DIR: dir, CAIRN_HOME_PORT: "4182" }).homePort).toBe(4182);
    expect(() => loadConfig({ CAIRN_DATA_DIR: dir, CAIRN_HOME_PORT: "https" })).toThrow(
      /CAIRN_HOME_PORT/,
    );
  });

  it("keeps the server's own files in the data folder unless it's given another", () => {
    const dir = tempDir();
    expect(loadConfig({ CAIRN_DATA_DIR: dir }).serverDir).toBe(dir);
    expect(loadConfig({ CAIRN_DATA_DIR: dir, CAIRN_SERVER_DIR: "" }).serverDir).toBe(dir);
    const shared = tempDir();
    const config = loadConfig({ CAIRN_DATA_DIR: dir, CAIRN_SERVER_DIR: shared });
    expect(config).toMatchObject({ dataDir: dir, serverDir: shared });
  });

  it("waits for a phone only when it's told so, and finds the Android app and the pages a deploy brought", () => {
    const dir = tempDir();
    const plain = loadConfig({ CAIRN_DATA_DIR: dir }, { repoRoot: dir });
    const phoneAppDir = path.join(dir, "dist", "phone");
    const webDir = path.join(dir, "apps", "web", "dist");
    expect(plain).toMatchObject({ homeOnDemand: false, phoneAppDir, webDir });
    const env = {
      CAIRN_DATA_DIR: dir,
      CAIRN_HOME_ON_DEMAND: "1",
      CAIRN_PHONE_APP: dir,
      CAIRN_WEB: dir,
    };
    expect(loadConfig(env)).toMatchObject({ homeOnDemand: true, phoneAppDir: dir, webDir: dir });
  });

  describe("the Google client", () => {
    const CLIENT = { client_id: "made-up.apps.googleusercontent.com", client_secret: "made-up" };

    it("is the one that came with the installer", () => {
      expect(googleWith({}, CLIENT)).toEqual({
        google: { clientId: CLIENT.client_id, clientSecret: "made-up", revoke: true },
        problem: undefined,
      });
      expect(googleWith({}, { ...CLIENT, revoke: false }).google?.revoke).toBe(false);
    });

    it("is the server's own if that's set, whole", () => {
      const own = { GOOGLE_CLIENT_ID: "own-id", GOOGLE_CLIENT_SECRET: " own-secret " };
      const google = { clientId: "own-id", clientSecret: "own-secret", revoke: true };
      expect(googleWith(own, { ...CLIENT, revoke: false }).google).toEqual(google);
      expect(googleWith({ ...own, CAIRN_GOOGLE_CLIENT: "" }).google).toEqual(google);
      // Half of it isn't filled up with half of the other.
      const half = googleWith({ GOOGLE_CLIENT_ID: "own-id" }, CLIENT);
      expect(half.google).toBeUndefined();
      expect(half.problem).toContain("only one of");
      expect(half.problem).not.toContain("own-id");
      expect(
        googleWith({ GOOGLE_CLIENT_ID: "", GOOGLE_CLIENT_SECRET: "" }, CLIENT).google,
      ).toBeDefined();
    });

    it("is the one that was entered in Settings before the one that came along", () => {
      const dir = tempDir();
      const shared = tempDir();
      const came = path.join(dir, "came.json");
      writeFileSync(came, JSON.stringify(CLIENT));
      const env = { CAIRN_DATA_DIR: dir, CAIRN_SERVER_DIR: shared, CAIRN_GOOGLE_CLIENT: came };
      expect(loadConfig(env)).toMatchObject({ googleEntered: false, googleRevoke: true });

      const { googleFile } = loadConfig(env);
      expect(googleFile).toBe(path.join(shared, "google.json"));
      const entered = { clientId: "entered-id", clientSecret: "entered-secret", revoke: false };
      saveGoogleClient(googleFile, entered);
      expect(loadConfig(env)).toMatchObject({ google: entered, googleEntered: true });
      const own = { ...env, GOOGLE_CLIENT_ID: "own-id", GOOGLE_CLIENT_SECRET: "own-secret" };
      expect(loadConfig(own).google?.clientId).toBe("own-id");
      expect(loadConfig(own).googleEntered).toBe(false);
      expect(loadConfig({ ...env, CAIRN_GOOGLE_REVOKE: "0" }).googleRevoke).toBe(false);
    });

    it("is the last one an installer brought, until one comes with an installer again", () => {
      const dir = tempDir();
      const came = path.join(dir, "came.json");
      const env = { CAIRN_DATA_DIR: dir, CAIRN_GOOGLE_CLIENT: came };
      const kept = { clientId: "kept-id", clientSecret: "kept-secret", revoke: true };
      saveGoogleClient(path.join(dir, "google-kept.json"), kept);
      expect(loadConfig(env)).toMatchObject({ google: kept, googleEntered: true });

      const next = { clientId: "next-id", clientSecret: "next-secret", revoke: true };
      saveGoogleClient(came, next);
      expect(loadConfig(env)).toMatchObject({ google: next, googleEntered: false });
    });

    it("is missing without either, or with a broken file, and says why without what's in it", () => {
      expect(googleWith({ CAIRN_GOOGLE_CLIENT: "" })).toEqual({
        google: undefined,
        problem: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET aren't set",
      });
      expect(googleWith({}).problem).toMatch(/google\.json can't be read$/);
      for (const broken of [
        "",
        "made-up-secret",
        '{"client_secret": "made-up-secret"',
        { client_secret: "made-up-secret" },
        { client_id: "", client_secret: "made-up-secret" },
        { ...CLIENT, client_secret: ["made-up-secret"] },
        { ...CLIENT, revoke: "made-up-secret" },
        null,
      ]) {
        const { google, problem } = googleWith({}, broken ?? "null");
        expect(google).toBeUndefined();
        expect(problem).toMatch(/google\.json isn't a Google client$/);
      }
    });
  });

  it("lets a container say its name, its one backup folder, and that any PC may set it up", () => {
    const env = { CAIRN_DATA_DIR: tempDir() };
    expect(loadConfig(env)).toMatchObject({
      name: undefined,
      anyPcManages: false,
      backupFolder: undefined,
    });
    const backups = tempDir();
    const container = { ...env, CAIRN_ANY_PC_MANAGES: "1", CAIRN_BACKUP_DIR: backups };
    expect(
      loadConfig({ ...container, CAIRN_NAME: " Home server ", CAIRN_BACKUP_NAME: "./backups" }),
    ).toMatchObject({
      name: "Home server",
      anyPcManages: true,
      backupFolder: { folder: backups, name: "./backups" },
    });
    expect(loadConfig(container).backupFolder?.name).toBe(backups);
  });

  it("rejects an invalid port", () => {
    expect(() => loadConfig({ CAIRN_DATA_DIR: tempDir(), CAIRN_PORT: "0" })).toThrow(/CAIRN_PORT/);
  });
});
