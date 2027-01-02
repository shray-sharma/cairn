// What Cairn's tabs and windows in one browser tell each other, as the desktop app's do.

const handlers = new Map<string, Set<{ call: () => void }>>();
let others: BroadcastChannel | undefined;

/** Tells only this page. */
export function announceHere(event: string): void {
  // All of them before anything they start goes on, in the order they subscribed.
  const now = [...(handlers.get(event) ?? [])];
  for (const handler of now) handler.call();
}

function channel(): BroadcastChannel {
  if (!others) {
    others = new BroadcastChannel("cairn");
    others.addEventListener("message", ({ data }) => announceHere(String(data)));
  }
  return others;
}

/** Tells this page and every other one. */
export function announce(event: string): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- it has none: only this site's pages hear it
  channel().postMessage(event);
  // Later, as from another page: whoever announces it may still be changing something.
  queueMicrotask(() => announceHere(event));
}

/** Calls `handler` with each of these events. Returns an unsubscribe. */
export function subscribe(event: string, handler: () => void): () => void {
  channel();
  const own = { call: handler };
  const all = handlers.get(event) ?? new Set();
  handlers.set(event, all.add(own));
  return () => void all.delete(own);
}
