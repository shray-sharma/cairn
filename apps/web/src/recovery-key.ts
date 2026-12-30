// The key that opens the backups, made here and shown before the server gets it (RecoveryKey in
// packages/shared). It's never kept on this side: not in localStorage, a log or an error text.
import type { RecoveryKey } from "@cairn/shared";

/** Without the ones that are easy to misread: 0 O 1 I L U. */
const CHARS = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
/** The byte values that share out evenly over CHARS; the rest would favor the first few. */
const USABLE = 256 - (256 % CHARS.length);

function randomChar(): string {
  const byte = new Uint8Array(1);
  do crypto.getRandomValues(byte);
  while (byte[0]! >= USABLE);
  return CHARS.charAt(byte[0]! % CHARS.length);
}

/** Six groups of four, about 118 bits. */
export const newRecoveryKey = (): RecoveryKey =>
  Array.from({ length: 6 }, () => Array.from({ length: 4 }, randomChar).join("")).join("-");
