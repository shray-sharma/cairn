// The Google client that goes into an installer, so that friends can connect their calendar. It's
// from the repo's .env, and nothing here ever puts it in a message or on the screen.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import type { GoogleClientFile } from "../../apps/server/src/google-client.ts";

const ID = "INSTALLER_GOOGLE_CLIENT_ID";
const SECRET = "INSTALLER_GOOGLE_CLIENT_SECRET";
/** The client of the owner's own server. */
const OWN_ID = "GOOGLE_CLIENT_ID";
const ID_ENDS_IN = ".apps.googleusercontent.com";

/**
 * What google.json will say, from the text of an .env file; null if neither value is there. Throws
 * if there's something wrong with them. Nothing else in the file is looked at.
 */
export function installerGoogle(env: string, test: boolean): GoogleClientFile | null {
  const values = parseEnv(env);
  const [id, secret, ownId] = [ID, SECRET, OWN_ID].map((name) => values[name]?.trim() ?? "");
  if (!id && !secret) return null;
  if (!id || !secret) {
    throw new Error(
      `.env has ${id ? ID : SECRET} but not ${id ? SECRET : ID}. Set both, or neither.`,
    );
  }
  if (!id.endsWith(ID_ENDS_IN)) {
    throw new Error(`${ID} in .env isn't a client ID: those end in ${ID_ENDS_IN}.`);
  }
  if (id === ownId) {
    throw new Error(
      `${ID} and ${OWN_ID} in .env are the same client. Make a second one for the installer: everybody who has it can read its secret.`,
    );
  }
  // Cairn Test is signed in with the owner's account in the same project as their own Cairn, and
  // Google would end both sign-ins at once.
  return { client_id: id, client_secret: secret, revoke: !test };
}

/** The same from the repo's .env. */
export function googleFor(root: string, test: boolean): GoogleClientFile | null {
  const file = path.join(root, ".env");
  return installerGoogle(existsSync(file) ? readFileSync(file, "utf8") : "", test);
}

/** Next to edition.json, where the service is told to look (install.ts). */
export const writeGoogleClient = (stage: string, client: GoogleClientFile) =>
  writeFileSync(path.join(stage, "google.json"), `${JSON.stringify(client, null, 2)}\n`);

export const googleLine = (client: GoogleClientFile | null): string =>
  client
    ? "Google Calendar: included"
    : `Google Calendar: NOT INCLUDED, so nobody can connect one with this installer. ${ID} and ${SECRET} aren't in .env.`;
