// What this PC's server has set up (GET /api/server): its first questions, and the extras. Every
// window keeps the last answer, so one opened without the server still knows.
import { ServerInfo, type Extras } from "@cairn/shared";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { ApiError, getServer } from "./api.ts";
import { onDataChanged } from "./desktop.ts";
import { loadPairing, onPairingChanged, type Pairing } from "./pairing.ts";
import { onServersPc } from "./server-url.ts";

const KEY = "cairn.server";
/** With nothing remembered, a window waits this long at most before it shows everything. */
const TIMEOUT_MS = 3000;
/** ... and asks again this often until the server answers. */
const RETRY_MS = 5000;

/** An answer, and the pairing it's from: another server's says nothing about this one. */
const Known = z.object({ device_id: z.string(), info: ServerInfo });
type Known = z.infer<typeof Known>;

/** How a server from before this route is taken, and one that has never answered. */
const EVERYTHING: ServerInfo = {
  name: "",
  version: "",
  set_up: true,
  extras: { calendar: true, voice: true, key_points: true, unpack: true },
  phone_app: null,
};

function read(): Known | null {
  try {
    const saved = Known.safeParse(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    return saved.success ? saved.data : null;
  } catch {
    return null;
  }
}

let known: Known | null | undefined;
let started = false;
let retry: ReturnType<typeof setTimeout> | undefined;
/** Goes up with every question and answer: a slower, older answer is dropped. */
let turn = 0;
const listeners = new Set<() => void>();

const current = () => (known === undefined ? (known = read()) : known);

function show(next: Known) {
  // The same answer again changes nothing on screen.
  if (JSON.stringify(next) === JSON.stringify(current())) return;
  known = next;
  for (const listener of listeners) listener();
}

/** Keeps the server's answer, for this window now and for every window's next start. */
export function rememberServer(device_id: string, info: ServerInfo): void {
  turn++;
  clearTimeout(retry);
  localStorage.setItem(KEY, JSON.stringify({ device_id, info }));
  show({ device_id, info });
}

/** The first questions are answered, though not from here: asks for what the server has now. */
export function doneElsewhere(device_id: string): void {
  rememberServer(device_id, { ...(current()?.info ?? EVERYTHING), set_up: true });
  void refresh();
}

async function refresh(): Promise<void> {
  const asked = ++turn;
  clearTimeout(retry);
  const pairing = await loadPairing().catch(() => null);
  if (!pairing || asked !== turn) return;
  try {
    const info = await getServer(pairing, TIMEOUT_MS);
    if (asked === turn) rememberServer(pairing.device_id, info);
  } catch (err) {
    if (asked !== turn) return;
    if (err instanceof ApiError && err.status === 404) {
      localStorage.removeItem(KEY);
    } else {
      // What's remembered (by any window) still holds while the server is away.
      const kept = read();
      if (kept?.device_id === pairing.device_id) return show(kept);
      retry = setTimeout(() => void refresh(), RETRY_MS);
    }
    show({ device_id: pairing.device_id, info: EVERYTHING });
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (!started) {
    started = true;
    void refresh();
    // Extras change when the server restarts, when a calendar is connected or disconnected, and when
    // voice is turned on or removed. The shell or the window it was done in says so, so there's no
    // need to ask on a timer.
    window.addEventListener("focus", () => void refresh());
    onDataChanged(() => void refresh());
    onPairingChanged(() => void refresh());
  }
  return () => void listeners.delete(listener);
}

/** What the server with this pairing has set up; null until that's known. */
export function useServer(deviceId: string | undefined): ServerInfo | null {
  const latest = useSyncExternalStore(subscribe, current);
  return latest && latest.device_id === deviceId ? latest.info : null;
}

/**
 * Whether this PC may add phones, and set up backups, the address away from home and Google's
 * client. A server from before 1.6 doesn't say: there it's only its own PC.
 */
export const canManage = (pairing: Pairing, server: ServerInfo | null): boolean =>
  server?.can_manage ?? onServersPc(pairing.server_url);

export const useCanManage = (pairing: Pairing): boolean =>
  canManage(pairing, useServer(pairing.device_id));

/**
 * Whether a Google Calendar can be connected at this server, or is. A server from before that was
 * told apart says only whether there can be events.
 */
export const canConnectCalendar = ({ calendar_available, extras }: ServerInfo): boolean =>
  calendar_available ?? extras.calendar;

/** The same for any part of any window: true until it's known. */
export const useCanConnectCalendar = (): boolean =>
  canConnectCalendar(useSyncExternalStore(subscribe, current)?.info ?? EVERYTHING);

/** Whether voice or key points can be downloaded at this server, or were. One from before 1.3 doesn't say. */
export const canDownload = (server: ServerInfo) => ({
  voice: server.voice_available ?? false,
  key_points: server.key_points_available ?? false,
});

/** The same for any part of any window: neither until it's known. */
export const useCanDownload = () =>
  canDownload(useSyncExternalStore(subscribe, current)?.info ?? EVERYTHING);

/** The extras, for any part of any window: all of them until it's known. */
export function useExtras(): Extras {
  return (useSyncExternalStore(subscribe, current)?.info ?? EVERYTHING).extras;
}
