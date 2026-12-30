import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readGoogleClient } from "../../apps/server/src/google-client.ts";
import { googleFor, googleLine, installerGoogle, writeGoogleClient } from "./google.ts";

// Made up, all of it.
const ID = "123-madeup.apps.googleusercontent.com";
const SECRET = "made-up-secret";
const BOTH = `INSTALLER_GOOGLE_CLIENT_ID=${ID}\nINSTALLER_GOOGLE_CLIENT_SECRET="${SECRET}"\n`;
const OWN =
  "GOOGLE_CLIENT_ID=456-own.apps.googleusercontent.com\nGOOGLE_CLIENT_SECRET=own-secret\n";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "cairn-google-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the installer's Google client", () => {
  it("is the second one in .env, and only Cairn Test's Disconnect leaves Google alone", () => {
    const client = { client_id: ID, client_secret: SECRET };
    expect(installerGoogle(OWN + BOTH, false)).toEqual({ ...client, revoke: true });
    expect(installerGoogle(OWN + BOTH, true)).toEqual({ ...client, revoke: false });
    // Without the owner's own there's nothing to mix it up with.
    expect(installerGoogle(BOTH, false)).toEqual({ ...client, revoke: true });
  });

  it("isn't there without the two, whatever else is", () => {
    for (const env of [
      "",
      OWN,
      "INSTALLER_GOOGLE_CLIENT_ID=\nINSTALLER_GOOGLE_CLIENT_SECRET=\n",
      "# INSTALLER_GOOGLE_CLIENT_ID=x\n",
    ]) {
      expect(installerGoogle(env, false)).toBeNull();
    }
  });

  it.each([
    ["only the ID", `INSTALLER_GOOGLE_CLIENT_ID=${ID}`, "but not INSTALLER_GOOGLE_CLIENT_SECRET"],
    [
      "only the secret",
      `INSTALLER_GOOGLE_CLIENT_SECRET=${SECRET}\nINSTALLER_GOOGLE_CLIENT_ID=`,
      "but not INSTALLER_GOOGLE_CLIENT_ID",
    ],
    ["the owner's own", `${BOTH}GOOGLE_CLIENT_ID=${ID}`, "are the same client"],
    [
      "something else as the ID",
      `INSTALLER_GOOGLE_CLIENT_ID=${SECRET}\nINSTALLER_GOOGLE_CLIENT_SECRET=${ID}`,
      "isn't a client ID",
    ],
  ])("stops the build with %s, naming the settings and not the values", (_, env, says) => {
    let message = "";
    try {
      installerGoogle(env, false);
    } catch (err) {
      message = String((err as Error).stack);
    }
    expect(message).toContain(says);
    expect(message).toContain("INSTALLER_GOOGLE_CLIENT_ID");
    expect(message).not.toContain("madeup");
    expect(message).not.toContain(SECRET);
  });

  it("is what the server reads", () => {
    writeFileSync(path.join(dir, ".env"), OWN + BOTH);
    const client = googleFor(dir, true)!;
    writeGoogleClient(dir, client);
    expect(readGoogleClient(path.join(dir, "google.json"))).toEqual({
      client: { clientId: ID, clientSecret: SECRET, revoke: false },
    });
    expect(googleLine(client)).toBe("Google Calendar: included");
  });

  it("says clearly that there's none, also without an .env", () => {
    expect(googleFor(dir, false)).toBeNull();
    expect(googleLine(null)).toContain("NOT INCLUDED");
  });
});
