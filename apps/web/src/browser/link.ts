/** `XXXX-XXXX-XXXX`, or the phones' form: eight of it, a dot, and the certificate's hash. */
const CODE = /^(?:(\w{4}-\w{4}-\w{4})|(\w{8})\.[\w-]{43})$/;

/**
 * The code in what was opened or pasted: a whole link, the part after its #, or only the code. Null
 * for any other text.
 */
export function codeIn(text: string): string | null {
  const [, typed, scanned] = CODE.exec(text.trim().replace(/^.*#/, "")) ?? [];
  return typed ?? scanned ?? null;
}

/** From the link that opened this page, until it's used. */
let linked: string | null = null;

/** Takes the code out of the address: it works once, and the address stays in the history. */
export function readLink(): void {
  linked = codeIn(location.hash);
  if (linked) history.replaceState(null, "", "/");
}

export const linkedCode = (): string | null => linked;

/** It was tried, or this browser is connected already. */
export function forgetLink(): void {
  linked = null;
}
