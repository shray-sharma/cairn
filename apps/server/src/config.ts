import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isPrivateAddress } from "./home-network.ts";
import {
  GOOGLE_CLIENT_FILE,
  KEPT_CLIENT_FILE,
  readGoogleClient,
  type GoogleClient,
} from "./google-client.ts";

export type Config = {
  /** Holds cairn.db and backups. The service sets this; in the repo it defaults to <repo>/data/dev. */
  dataDir: string;
  /** What belongs to the whole server, not to one person: its certificate. The data folder by default. */
  serverDir: string;
  /** Where extras are downloaded to (SPEC 4.15). Not in backups. */
  extrasDir: string;
  host: string;
  port: number;
  /** HTTPS port for the home network (SPEC §6); the server doesn't listen there without it. */
  homePort: number | undefined;
  /** Listens there only from when a phone is first connected (an installed server). */
  homeOnDemand: boolean;
  /**
   * This machine's address on the home network, for a server that can't see it: in a container
   * there's only the container's own (deploy/docker).
   */
  homeAddress: string | undefined;
  /** The name that devices show; the computer's own by default. */
  name: string | undefined;
  /**
   * Any connected PC may set the server up: add phones, backups, the address for away from home and
   * the Google client. For a server without a screen (deploy/docker). Otherwise only its own PC.
   */
  anyPcManages: boolean;
  /**
   * The only folder backups can go to, and what it's called outside of the container; without it,
   * any folder on this machine.
   */
  backupFolder: { folder: string; name: string } | undefined;
  /**
   * The folder with the Android app (cairn.apk, app.json), for phones to get it here, if there is
   * one. By default where `pnpm installer` leaves it; a deploy copies it along.
   */
  phoneAppDir: string;
  /**
   * The folder with Cairn's pages for a browser. By default where `pnpm --filter @cairn/web build`
   * leaves them.
   */
  webDir: string;
  /** Origins allowed to call the API from a browser context (the Tauri app). */
  corsOrigins: string[];
  /** Google OAuth client ("Desktop app" type); Calendar is off without it. */
  google: GoogleClient | undefined;
  /** Why there's none, for the log. */
  googleProblem: string | undefined;
  /** It was entered in Settings, or kept from an installer before: it can be changed there. */
  googleEntered: boolean;
  /** Where one that's entered in Settings is kept. */
  googleFile: string;
  /** False in Cairn Test: see `revoke` in google-client.ts. For one that's entered there. */
  googleRevoke: boolean;
  /** Claude API key for capture parsing; capture is off without it. */
  anthropicApiKey: string | undefined;
};

const defaultRepoRoot = fileURLToPath(new URL("../../../", import.meta.url));

function parsePort(name: string, value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} is not a valid port: ${value}`);
  }
  return port;
}

function parseAddress(name: string, value: string | undefined): string | undefined {
  const address = value?.trim();
  if (!address) return undefined;
  if (!/^[\d.]+$/.test(address) || !isPrivateAddress(address) || address.startsWith("127.")) {
    throw new Error(
      `${name} should be this machine's address on the home network, such as 192.168.1.50: ${address}`,
    );
  }
  return address;
}

/**
 * GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, as on the owner's own server; without either, the
 * client that was entered in Settings, or else the one that came with the installer, or else the last
 * one that did. Never one half from each: they belong together.
 */
function googleClient(
  env: NodeJS.ProcessEnv,
  serverDir: string,
): { client?: GoogleClient; problem?: string; entered?: boolean } {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (clientId && clientSecret) return { client: { clientId, clientSecret, revoke: true } };
  if (clientId || clientSecret) {
    return { problem: "only one of GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET is set" };
  }
  const entered = path.join(serverDir, GOOGLE_CLIENT_FILE);
  if (existsSync(entered)) return { ...readGoogleClient(entered), entered: true };
  const came = env.CAIRN_GOOGLE_CLIENT;
  const kept = path.join(serverDir, KEPT_CLIENT_FILE);
  // It can be changed in Settings like an entered one: no installer looks after it any more.
  if (!(came && existsSync(path.resolve(came))) && existsSync(kept)) {
    return { ...readGoogleClient(kept), entered: true };
  }
  if (env.CAIRN_GOOGLE_CLIENT) return readGoogleClient(path.resolve(env.CAIRN_GOOGLE_CLIENT));
  return { problem: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET aren't set" };
}

/**
 * The dev data folder is only a default when running from the repo checkout.
 * Anywhere else (the deployed service) CAIRN_DATA_DIR is required, so a lost
 * setting fails loudly instead of starting on a new, empty database.
 */
export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { repoRoot?: string } = {},
): Config {
  const repoRoot = options.repoRoot ?? defaultRepoRoot;
  const port = parsePort("CAIRN_PORT", env.CAIRN_PORT ?? "4181");
  const homePort = env.CAIRN_HOME_PORT
    ? parsePort("CAIRN_HOME_PORT", env.CAIRN_HOME_PORT)
    : undefined;

  // A git checkout has .git (a folder, or a file in a worktree); a deployed export does not.
  const inRepo = existsSync(path.join(repoRoot, ".git"));

  let dataDir = env.CAIRN_DATA_DIR;
  if (!dataDir) {
    if (!inRepo) {
      throw new Error("CAIRN_DATA_DIR is not set. It is required outside the repo checkout.");
    }
    dataDir = path.join(repoRoot, "data", "dev");
  }

  // The Tauri app's origin. From the repo, also the Vite dev server used by `tauri dev`.
  const defaultOrigins = ["http://tauri.localhost", "https://tauri.localhost"];
  if (inRepo) defaultOrigins.push("http://localhost:5173");

  const serverDir = path.resolve(env.CAIRN_SERVER_DIR || dataDir);
  const backupDir = env.CAIRN_BACKUP_DIR && path.resolve(env.CAIRN_BACKUP_DIR);
  const googleFile = path.join(serverDir, GOOGLE_CLIENT_FILE);
  const google = googleClient(env, serverDir);

  return {
    dataDir: path.resolve(dataDir),
    serverDir,
    extrasDir: path.resolve(env.CAIRN_EXTRAS_DIR || path.join(dataDir, "extras")),
    host: env.CAIRN_HOST ?? "127.0.0.1",
    port,
    homePort,
    homeOnDemand: env.CAIRN_HOME_ON_DEMAND === "1",
    homeAddress: parseAddress("CAIRN_ADDRESS", env.CAIRN_ADDRESS),
    name: env.CAIRN_NAME?.trim().slice(0, 64) || undefined,
    anyPcManages: env.CAIRN_ANY_PC_MANAGES === "1",
    backupFolder: backupDir
      ? { folder: backupDir, name: env.CAIRN_BACKUP_NAME?.trim() || backupDir }
      : undefined,
    phoneAppDir: path.resolve(env.CAIRN_PHONE_APP || path.join(repoRoot, "dist", "phone")),
    webDir: path.resolve(env.CAIRN_WEB || path.join(repoRoot, "apps", "web", "dist")),
    corsOrigins: (env.CAIRN_CORS_ORIGINS ?? defaultOrigins.join(","))
      .split(",")
      .map((origin) => origin.trim())
      .filter(Boolean),
    google: google.client,
    googleProblem: google.problem,
    googleEntered: google.entered ?? false,
    googleFile,
    googleRevoke: env.CAIRN_GOOGLE_REVOKE !== "0",
    anthropicApiKey: env.ANTHROPIC_API_KEY?.trim() || undefined,
  };
}

export function databasePath(config: Config): string {
  return path.join(config.dataDir, "cairn.db");
}
