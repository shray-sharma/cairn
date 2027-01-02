// What's a window of its own in the desktop app (SPEC 4.18). Capture and the journal are panels over
// the page, each with its own page in a frame, so they stay while other pages are looked at. Glance
// is a small window of the browser.
import { useSyncExternalStore } from "react";
import { z } from "zod";
import { SettingsPage } from "../desktop.ts";
import { announce, announceHere } from "./events.ts";

// ---- The panels, on the page that has them ----

export type PanelKind = "capture" | "journal";
export type Panel = {
  kind: PanelKind;
  /** Another one each time it's opened. */
  id: number;
  /** The address of what's in it. */
  src: string;
  width: number;
  height: number;
  /** Measured, so it can be seen. */
  ready: boolean;
  /** Goes up when it's asked for while it's open: then it only takes the keyboard. */
  asked: number;
};

/** As the desktop app's windows are (capture.rs, journal.rs). */
const CAPTURE = { width: 460, height: 320 };
const RECORDING = { width: 360, height: 150 };
const WRITING = { width: 480, height: 360 };

let panels: Panel[] = [];
let opened = 0;
/** The tab was opened for this panel, by a shortcut of the person's own: it goes with it. */
let tabFor: PanelKind | null = null;
const listeners = new Set<() => void>();

function show(next: Panel[]): void {
  panels = next;
  for (const listener of listeners) listener();
}

const change = (kind: PanelKind, changes: Partial<Panel>) =>
  show(panels.map((p) => (p.kind === kind ? { ...p, ...changes } : p)));

function onPanels(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export const usePanels = (): Panel[] => useSyncExternalStore(onPanels, () => panels);

/** Opens it, or brings it forward as it is. `write`: the journal, to type. */
export function openPanel(kind: PanelKind, write = false): void {
  const open = panels.find((p) => p.kind === kind);
  if (open) {
    change(kind, { asked: open.asked + 1 });
    return;
  }
  opened += 1;
  const panel = {
    kind,
    id: opened,
    src: `/#${kind}${write ? "-write" : ""}`,
    ...(kind === "capture" ? CAPTURE : write ? WRITING : RECORDING),
    ready: false,
    asked: 0,
  };
  // The journal first, so that it doesn't move when capture grows.
  show([...panels, panel].toSorted((a, b) => b.kind.localeCompare(a.kind)));
  if (kind === "journal") announce("journal-opened");
}

function closePanel(kind: PanelKind): void {
  show(panels.filter((p) => p.kind !== kind));
  if (kind === "journal") announce("journal-closed");
  // Where the browser doesn't allow it, Cairn stays open.
  if (tabFor === kind) window.close();
}

/** What a page in a panel asks of the page around it. */
const Asked = z.discriminatedUnion("ask", [
  z.object({ ask: z.literal("close") }),
  z.object({ ask: z.literal("fit"), height: z.number() }),
  z.object({ ask: z.literal("size"), writing: z.boolean() }),
  z.object({ ask: z.literal("show") }),
  z.object({ ask: z.literal("main"), page: SettingsPage.nullable() }),
]);
type Asked = z.infer<typeof Asked>;

/** For the page around it: one of its panels said something. */
export function hearPanel(kind: PanelKind, said: unknown): void {
  const asked = Asked.safeParse(said).data;
  switch (asked?.ask) {
    case "close":
      return closePanel(kind);
    case "fit":
      return change(kind, { height: asked.height, ready: true });
    case "size":
      return change(kind, asked.writing ? WRITING : RECORDING);
    case "show":
      return change(kind, { ready: true });
    case "main":
      return openMain(asked.page);
  }
}

/** For a page in a panel. */
export const askAround = (asked: Asked): void => window.parent.postMessage(asked, location.origin);

export const inPanel = (): boolean => window.parent !== window;

// ---- The main page and Glance ----

/** The names their windows have for each other. */
const MAIN = "cairn";
const GLANCE = "cairn-glance";
const GLANCE_SIZE = "width=360,height=760";
/** In the address of a new main page, before the page of Settings it opens on. */
const SETTINGS = "settings/";

/** The page of Settings that was asked for, until the main page takes it. */
let settingsPage: SettingsPage | null = null;

export function takeSettingsPage(): SettingsPage | null {
  const page = settingsPage;
  settingsPage = null;
  return page;
}

function showSettings(page: SettingsPage): void {
  settingsPage = page;
  announceHere("settings-page");
}

/** Glance's, if the main page that opened it is still there. */
function opener(): Window | null {
  try {
    const from = window.opener as Window | null;
    return from && !from.closed && from.location.origin === location.origin ? from : null;
  } catch {
    // It's at another site by now.
    return null;
  }
}

const isGlance = () => location.hash === "#glance";

/** Brings the main page up, at this page of Settings if there's one. */
export function openMain(page: SettingsPage | null = null): void {
  if (inPanel()) {
    askAround({ ask: "main", page });
  } else if (!isGlance()) {
    if (page) showSettings(page);
  } else if (opener()) {
    if (page) opener()?.postMessage(page, location.origin);
    window.open("", MAIN);
  } else {
    window.open(page ? `/#${SETTINGS}${page}` : "/", MAIN);
  }
}

/** Shows Glance's window, or brings it forward. */
export function openGlance(): void {
  window.open("/#glance", GLANCE, `popup,${GLANCE_SIZE}`)?.focus();
}

/** For the main page, before it's shown: what its address asks for, and Glance later. */
export function startMain(): void {
  window.name = MAIN;
  window.addEventListener("message", (e) => {
    if (e.origin !== location.origin || e.source === null || e.source === window) return;
    const page = SettingsPage.safeParse(e.data).data;
    if (page) showSettings(page);
  });
  const asked = location.hash.slice(1);
  if (asked === "capture" || asked === "journal" || asked === "journal-write") {
    const kind = asked === "capture" ? "capture" : "journal";
    tabFor = kind;
    openPanel(kind, asked === "journal-write");
  } else if (asked.startsWith(SETTINGS)) {
    settingsPage = SettingsPage.safeParse(asked.slice(SETTINGS.length)).data ?? null;
  } else {
    return;
  }
  // So that loading the page again doesn't ask again.
  history.replaceState(null, "", "/");
}
