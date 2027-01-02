// Notifications for check-ins: what stands in for the desktop app's popup while Cairn is open in a
// tab (SPEC 4.18). Off until it's asked for.
import type { ScheduleSlot } from "@cairn/shared";
import { useSyncExternalStore } from "react";
import { QUESTIONS } from "../slots.ts";
import { clock } from "../time-text.ts";
import { announce, subscribe } from "./events.ts";
import icon from "./icon.ts";

const KEY = "cairn.browser.notifications";
const CHANGED = "notifications-changed";

const supported = () => "Notification" in window;

/**
 * `new`: never asked for or turned down here. `blocked`: the browser doesn't let Cairn send any, and
 * only its own settings can change that.
 */
export type NotificationState = "new" | "on" | "off" | "blocked";

export function notificationState(): NotificationState {
  if (!supported() || Notification.permission === "denied") return "blocked";
  const chosen = localStorage.getItem(KEY);
  // Taken back in the browser's settings, it has to ask again.
  if (chosen === "on") return Notification.permission === "granted" ? "on" : "off";
  return chosen === "off" ? "off" : "new";
}

export const notificationsOn = () => notificationState() === "on";

/** Turns them on or off. The browser asks the person once, so this has to come from a click. */
export async function setNotifications(on: boolean): Promise<void> {
  const allowed = on && supported() && (await Notification.requestPermission()) === "granted";
  localStorage.setItem(KEY, allowed ? "on" : "off");
  announce(CHANGED);
}

function onChange(change: () => void): () => void {
  const off = subscribe(CHANGED, change);
  // It may have been changed in the browser's settings.
  window.addEventListener("focus", change);
  return () => {
    off();
    window.removeEventListener("focus", change);
  };
}

export const useNotifications = (): NotificationState =>
  useSyncExternalStore(onChange, notificationState);

/** Held by every page of Cairn that someone is looking at. */
const IN_VIEW = "cairn-in-view";

/** Lets the other pages know while this one has the keyboard. */
export function watchView(): void {
  let gone: (() => void) | null = null;
  const look = () => {
    const here = document.hasFocus();
    if (here && !gone) {
      const left = Promise.withResolvers<void>();
      gone = left.resolve;
      void navigator.locks.request(IN_VIEW, { mode: "shared" }, () => left.promise);
    } else if (!here && gone) {
      gone();
      gone = null;
    }
  };
  // After the event: a panel that takes the keyboard is still this page.
  const later = () => void setTimeout(look);
  window.addEventListener("focus", later);
  window.addEventListener("blur", later);
  look();
}

const inView = async () =>
  (await navigator.locks.query()).held?.some((lock) => lock.name === IN_VIEW) ?? false;

const shown = new Map<string, Notification>();

/** Says that a check-in is due, unless Cairn is being looked at: it's on the page too. */
export async function notify(key: string, { slot, at }: ScheduleSlot): Promise<void> {
  if (!notificationsOn() || (await inView())) return;
  const notification = new Notification(QUESTIONS[slot], {
    body: `${clock(at)} check-in`,
    icon,
    tag: key,
  });
  notification.addEventListener("click", () => {
    window.focus();
    window.scrollTo(0, 0);
    notification.close();
  });
  shown.set(key, notification);
}

/** It was answered, or isn't asked any more. */
export function closeNotification(key: string): void {
  shown.get(key)?.close();
  shown.delete(key);
}
