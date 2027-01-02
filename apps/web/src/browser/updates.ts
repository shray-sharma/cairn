// A newer Cairn for a server in a container, when there's no desktop app to notice it (SPEC 4.18).
// The browser asks GitHub itself, once a day, as the app does (updates.rs).
import { z } from "zod";
import { getServer } from "../api.ts";
import type { Updates } from "../desktop.ts";
import { newer } from "../versions.ts";
import { announce } from "./events.ts";
import { HERE } from "./here.ts";

const KEY = "cairn.browser.updates";
const DAY_MS = 24 * 60 * 60 * 1000;
/** The newest release that's out. */
const RELEASE = "https://api.github.com/repos/shray-sharma/cairn/releases/latest";
const Release = z.object({ tag_name: z.string() });

const Saved = z.object({
  daily: z.boolean(),
  /** When GitHub last answered (ms). */
  checked_at: z.number().nullable(),
  /** The newest version then. */
  latest: z.string().nullable(),
});
type Saved = z.infer<typeof Saved>;

const FIRST: Saved = { daily: true, checked_at: null, latest: null };

function read(): Saved {
  try {
    return Saved.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null")).data ?? FIRST;
  } catch {
    return FIRST;
  }
}

function change(changes: Partial<Saved>): void {
  localStorage.setItem(KEY, JSON.stringify({ ...read(), ...changes }));
  announce("updates-changed");
}

/** Only for a server that someone updates by hand, and only where it's managed. */
async function serverVersion(): Promise<string | null> {
  const { version, in_container, can_manage } = await getServer(HERE, 10_000);
  return in_container && can_manage ? version : null;
}

/** Null where the desktop app sees to updates. */
export async function readUpdates(): Promise<Updates | null> {
  const version = await serverVersion();
  if (version === null) return null;
  const { daily, checked_at, latest } = read();
  return {
    version,
    daily,
    checked_at,
    found: latest !== null && newer(latest, version) ? latest : null,
    // The line over the pages keeps that itself for a server's (Updates.tsx).
    later: false,
    progress: null,
  };
}

/** Rejects if GitHub can't be reached. */
export async function checkForUpdate(): Promise<void> {
  const answer = await fetch(RELEASE, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(10_000),
  });
  // Nothing has been released yet.
  if (!answer.ok && answer.status !== 404) throw new Error(`HTTP ${answer.status}`);
  const release = answer.ok ? Release.parse(await answer.json()) : null;
  change({ checked_at: Date.now(), latest: release?.tag_name.replace(/^v/, "") ?? null });
}

/** Once a day, unless that's turned off. */
export async function lookForUpdate(): Promise<void> {
  const { daily, checked_at } = read();
  if (!daily || (checked_at !== null && Math.abs(Date.now() - checked_at) < DAY_MS)) return;
  if ((await serverVersion()) !== null) await checkForUpdate();
}

export const setDaily = (daily: boolean): void => change({ daily });
