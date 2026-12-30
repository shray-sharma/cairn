import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

/** This device's pairing, kept by the desktop shell in Windows Credential Manager. */
export type Pairing = {
  server_url: string;
  device_id: string;
  token: string;
  /** Connected on the home network: the shell finds the way to it, at home and away. */
  certificate?: string;
};

export const loadPairing = () => invoke<Pairing | null>("load_pairing");
/** Forgets the server, and what the shell hasn't sent it yet. */
export const clearPairing = () => invoke<void>("clear_pairing");

/** This PC was removed from `server_url`; `unsent`: the shell still has something to send. */
export type Removal = { server_url: string; unsent: boolean };
/** Null unless this PC was removed and hasn't been paired since. */
export const loadRemoval = () => invoke<Removal | null>("removal");

/** Calls `onChange` when this PC is paired, unpaired or removed. Returns an unsubscribe. */
export function onPairingChanged(onChange: () => void): () => void {
  const pending = listen("pairing-changed", onChange);
  return () => void pending.then((unlisten) => unlisten());
}
