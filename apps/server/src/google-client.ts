import { readFileSync } from "node:fs";
import { z } from "zod";
import { writeFileSafely } from "./install/databases.ts";

/** Its name, next to a server that came with one and in the server's own folder. */
export const GOOGLE_CLIENT_FILE = "google.json";
/**
 * The last one that an installer brought, in the server's own folder, for when the next installer
 * comes without. One that comes with the installer goes first: it may replace this one.
 */
export const KEPT_CLIENT_FILE = "google-kept.json";

/**
 * A Google client: one that came with the installer (deploy/installer/google.ts writes it), or one
 * that was entered in Settings. Its secret isn't much of one: Google expects anybody who has the
 * app to be able to read it.
 */
export const GoogleClientFile = z.object({
  client_id: z.string().trim().min(1),
  client_secret: z.string().trim().min(1),
  /** False in Cairn Test: see `revoke` below. */
  revoke: z.boolean().default(true),
});
export type GoogleClientFile = z.infer<typeof GoogleClientFile>;

export type GoogleClient = {
  clientId: string;
  clientSecret: string;
  /**
   * Whether Disconnect also ends the sign-in at Google. That ends every sign-in of the account with
   * the project, so Cairn Test, which shares both with the owner's own Cairn, only forgets its own.
   */
  revoke: boolean;
};

/** Keeps the one that was entered in Settings, for the next start. */
export function saveGoogleClient(file: string, client: GoogleClient): void {
  const content: GoogleClientFile = {
    client_id: client.clientId,
    client_secret: client.clientSecret,
    revoke: client.revoke,
  };
  writeFileSafely(file, `${JSON.stringify(content, null, 2)}\n`);
}

/**
 * Undefined with a `problem` when there's none that can be used. The problem never has anything
 * from the file in it: what JSON.parse says about a broken one quotes it.
 */
export function readGoogleClient(file: string): { client?: GoogleClient; problem?: string } {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { problem: `${file} can't be read` };
  }
  let content: unknown;
  try {
    content = JSON.parse(text);
  } catch {
    content = null;
  }
  const found = GoogleClientFile.safeParse(content);
  if (!found.success) return { problem: `${file} isn't a Google client` };
  const { client_id, client_secret, revoke } = found.data;
  return { client: { clientId: client_id, clientSecret: client_secret, revoke } };
}
