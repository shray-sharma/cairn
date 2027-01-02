// Google's sign-in from a browser (SPEC 4.18). Google only sends people back to 127.0.0.1, which is
// the server when it's on the same machine. On another one that page doesn't load, and its address,
// which has all that the server needs, is pasted into Cairn.

const CALLBACK_PATH = "/oauth/google";
/** Something has to be named, also where nothing answers. Ports below 1024 aren't taken. */
const PORT = 4180;

export const onServersMachine = () => /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);

/** The port that Google sends the browser to. */
export const googlePort = () => (Number(location.port) >= 1024 ? Number(location.port) : PORT);

/** What's in the address that was pasted. Null: it's another one. */
export function answerIn(address: string): string | null {
  const text = address.trim();
  const url = URL.parse(/^https?:/.test(text) ? text : `http://${text}`);
  return url?.pathname === CALLBACK_PATH && url.searchParams.has("state") ? url.search : null;
}

/** Gives it to the server, as Google would have. Resolves to what's wrong, or null. */
export async function passOn(address: string): Promise<string | null> {
  const answer = answerIn(address);
  if (!answer) return `Its address starts with http://127.0.0.1:${googlePort()}${CALLBACK_PATH}`;
  try {
    const res = await fetch(`${CALLBACK_PATH}${answer}`, { signal: AbortSignal.timeout(30_000) });
    // What Google said no to is in the calendar's status.
    return res.ok || res.status === 400 ? null : `Couldn't connect: HTTP ${res.status}`;
  } catch {
    return "Can't reach the server";
  }
}
