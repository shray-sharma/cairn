// What a browser's page of Cairn sets up before it shows anything; the desktop app's shell does the
// same before it opens a window.
import { used } from "./checkins.ts";
import icon from "./icon.ts";
import { readLink } from "./link.ts";
import { watchView } from "./notifications.ts";
import { inPanel, startMain } from "./windows.ts";

/** How often being at it is written down. */
const USED_EVERY_MS = 10_000;

function watchUse(): void {
  let last = 0;
  const now = () => {
    if (Date.now() - last < USED_EVERY_MS) return;
    last = Date.now();
    used();
  };
  for (const type of ["focus", "pointerdown", "pointermove", "keydown", "wheel"] as const) {
    window.addEventListener(type, now, { capture: true, passive: true });
  }
  // Opening Cairn is using it: a check-in that's due shows at once.
  if (document.hasFocus()) now();
}

/**
 * The browser keeps the keys of a page to itself unless it's over an encrypted connection, or on the
 * same machine: no microphone, no notifications, and the sign-in would be readable on the way.
 */
export const isEncrypted = () => window.isSecureContext;

/** `main`: the page with the day, not Glance. */
export function startBrowser(main: boolean): void {
  // oxlint-disable-next-line no-underscore-dangle -- the shell's name for it
  globalThis.__CAIRN_HOUR12__ ??= new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
  }).resolvedOptions().hour12;
  document.documentElement.classList.add("in-browser");
  const link = document.createElement("link");
  link.rel = "icon";
  link.href = icon;
  document.head.append(link);
  if (!isEncrypted()) return;
  watchUse();
  if (inPanel()) return;
  watchView();
  // A link that's opened in a tab where Cairn is already changes only what's after the #.
  window.addEventListener("hashchange", () => location.reload());
  if (!main) return;
  readLink();
  startMain();
}
