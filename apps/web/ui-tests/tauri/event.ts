// Stands in for @tauri-apps/api/event in UI tests: no other windows, so something from one arrives
// only if a test sends it, as a "tauri:<event>" event on the page's window. What the page sends
// comes back to it, as in Tauri, and is recorded with the commands as "emit:<event>", so a test can
// check it.
export async function listen(event: string, handler: () => void): Promise<() => void> {
  const type = `tauri:${event}`;
  // Each call is its own subscription, as in Tauri, even with the same handler.
  const on = () => handler();
  window.addEventListener(type, on);
  return () => window.removeEventListener(type, on);
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  window.cairnTauri?.calls.push({ cmd: `emit:${event}`, args: payload });
  window.dispatchEvent(new Event(`tauri:${event}`));
}
