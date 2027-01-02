// What the desktop app does in the background, for as long as Cairn is open in a tab (SPEC 4.18): it
// hears of other devices' changes, asks the check-ins, sends what was kept here, and looks for
// updates. One page does it for all: browsers allow a server only a few connections at a time. The
// lock for that also keeps them from putting the page to sleep.
import { useEffect } from "react";
import { ApiError, getChanges } from "../api.ts";
import { sendKept } from "../journal-upload.ts";
import type { Pairing } from "../pairing.ts";
import { inBrowser } from "../shell.ts";
import { giveBack, look } from "./checkins.ts";
import { announce, subscribe } from "./events.ts";
import { lookForUpdate } from "./updates.ts";

const LOCK = "cairn-background";
const TICK_MS = 15_000;
/** After another device's change, the ones right behind it are shown together. */
const SETTLE_MS = 300;
const UPDATES_MS = 60 * 60_000;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

/** Loads everything again when another device changes something. */
async function followChanges(pairing: Pairing, signal: AbortSignal): Promise<void> {
  let since = "";
  while (!signal.aborted) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one after another is the point
      const { version, changed } = await getChanges(pairing, since);
      if (signal.aborted) return;
      since = version;
      if (!changed) continue;
      announce("schedule-stale");
      announce("data-changed");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await pause(SETTLE_MS, signal);
    } catch (err) {
      // Removed on another device: whoever shows that stops this.
      if (err instanceof ApiError && err.status === 401) return;
      // Anything may have changed by the time it answers again.
      since = "";
      // oxlint-disable-next-line no-await-in-loop -- as above
      await pause(TICK_MS, signal);
    }
  }
}

/** Calls `work` now, every `ms` and when told to, never twice at once. Returns what tells it to. */
function repeat(once: (told: boolean) => Promise<void>, ms: number, signal: AbortSignal) {
  let last = Promise.resolve();
  const run = (told: boolean) => {
    last = last.then(async () => {
      // The server is away, or said no: the next time.
      if (!signal.aborted) await once(told).catch(() => undefined);
    });
  };
  const timer = setInterval(() => run(false), ms);
  signal.addEventListener("abort", () => clearInterval(timer), { once: true });
  run(true);
  return () => run(true);
}

function work(pairing: Pairing, signal: AbortSignal): Promise<void> {
  const lookNow = repeat((stale) => look(pairing, stale), TICK_MS, signal);
  const off = subscribe("schedule-stale", lookNow);
  signal.addEventListener("abort", off, { once: true });
  repeat(lookForUpdate, UPDATES_MS, signal);
  signal.addEventListener("abort", sendKept(), { once: true });
  void followChanges(pairing, signal);
  window.addEventListener("pagehide", giveBack, { signal });
  // Until this page is left, or the browser isn't connected any more.
  return new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(), { once: true });
  });
}

/** For the main page and Glance. In the desktop app, the shell does it. */
export function useBackground(pairing: Pairing | null): void {
  useEffect(() => {
    if (!inBrowser || !pairing) return;
    const stop = new AbortController();
    navigator.locks
      .request(LOCK, { signal: stop.signal }, () => work(pairing, stop.signal))
      .catch((err: unknown) => {
        // It was left before its turn came.
        if (!stop.signal.aborted) throw err;
      });
    return () => stop.abort();
  }, [pairing]);
}
