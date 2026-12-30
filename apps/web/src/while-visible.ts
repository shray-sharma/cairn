const AGAIN_MS = 2000;

/** Runs `ask` now, and again `againMs` after it's done, while the window can be seen. */
export function whileVisible(
  ask: (signal: AbortSignal) => Promise<void>,
  againMs = AGAIN_MS,
): () => void {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running = false;
  const run = async () => {
    clearTimeout(timer);
    if (running || document.hidden) return;
    running = true;
    await ask(stop.signal);
    running = false;
    if (!stop.signal.aborted) timer = setTimeout(() => void run(), againMs);
  };
  document.addEventListener("visibilitychange", () => void run(), { signal: stop.signal });
  void run();
  return () => {
    stop.abort();
    clearTimeout(timer);
  };
}
