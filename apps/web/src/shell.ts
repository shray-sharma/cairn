// What these pages run in: Cairn's desktop app, or a browser (SPEC 4.18). Both answer the same
// commands and send the same events; desktop.ts and pairing.ts have them.
import { invoke as invokeApp } from "@tauri-apps/api/core";
import { emit as emitApp, listen as listenApp } from "@tauri-apps/api/event";
import { announce, subscribe } from "./browser/events.ts";
import { onServersPc } from "./server-url.ts";

/** A browser opened them, from the server itself. Unit tests have no window and count as the app. */
export const inBrowser = typeof window !== "undefined" && !("__TAURI_INTERNALS__" in window);

/** What they run on, in the middle of a sentence. */
export const THIS_PC = inBrowser ? "this browser" : "this PC";
/** The same at the start of one. */
export const THIS_PC_FIRST = inBrowser ? "This browser" : "This PC";

/**
 * The server is this PC, and the app can look at it: its folders, its network, Tailscale. A browser
 * can't do that, wherever it is.
 */
export const serverIsHere = (serverUrl: string): boolean => !inBrowser && onServersPc(serverUrl);

export async function invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!inBrowser) return invokeApp<T>(command, args);
  // Loaded when it's first needed: the app never does.
  const { run } = await import("./browser/commands.ts");
  return (await run(command, args ?? {})) as T;
}

/** Calls `handler` with each of these events, from any of Cairn's windows or tabs. */
export const listen = async (event: string, handler: () => void): Promise<() => void> =>
  inBrowser ? subscribe(event, handler) : listenApp(event, handler);

export const emit = async (event: string): Promise<void> =>
  inBrowser ? announce(event) : emitApp(event);
