import { createHash, randomBytes, randomInt } from "node:crypto";

/** 256-bit random bearer token. */
export function newToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

// Pairing codes avoid characters that are easy to misread: 0 O 1 I L U.
const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const SETUP_KEY_LENGTH = 24;

function randomCode(length: number): string {
  let raw = "";
  for (let i = 0; i < length; i++) raw += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return raw;
}

/** Returns a code like "K7QM-3XRD". */
export function newPairingCode(): string {
  const raw = randomCode(CODE_LENGTH);
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

/** How much of a typed code is about the certificate. */
const PROOF_LENGTH = 4;

/**
 * A pairing code to type at home, with a third group: "K7QM-3XRD-9WPT". The app gets a certificate
 * there that the server signed itself, and works the group out from the code and that certificate.
 * Only with the right one is it the same, and only then does the app send the code. Whoever sits in
 * between knows neither, so they can only guess: once, at one in 810,000.
 *
 * The app does the same in apps/desktop/src-tauri/src/pinned.rs.
 */
export function withProof(code: string, certificateSha256: string): string {
  const hash = createHash("sha256")
    .update(`${normalizePairingCode(code)} ${certificateSha256}`)
    .digest();
  let proof = "";
  for (let i = 0; i < PROOF_LENGTH; i++) {
    proof += CODE_ALPHABET[hash.readUInt32BE(4 * i) % CODE_ALPHABET.length];
  }
  return `${code}-${proof}`;
}

/** What the server knows a code by: without the group for the app. */
export function codeItself(input: string): string {
  const code = normalizePairingCode(input);
  return code.length === CODE_LENGTH + PROOF_LENGTH ? code.slice(0, CODE_LENGTH) : code;
}

/** A pairing code that's read from a file, not typed: longer, because it's valid for longer. */
export const newSetupKey = (): string => randomCode(SETUP_KEY_LENGTH);

/** Uppercases and drops spaces and dashes, so "k7qm 3xrd" matches "K7QM-3XRD". */
export function normalizePairingCode(input: string): string {
  return input.toUpperCase().replace(/[\s-]/g, "");
}
