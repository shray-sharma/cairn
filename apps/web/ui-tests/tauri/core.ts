// Stands in for @tauri-apps/api/core in UI tests: the desktop shell isn't there, so each command
// answers from the defaults below or from window.cairnTauri.overrides, set by a test before load.
// Every call is recorded in window.cairnTauri.calls so a test can check what the UI asked the shell.

type TauriMock = {
  calls: { cmd: string; args: unknown }[];
  overrides: Record<string, unknown>;
  /** What a command rejects with, as the shell's do: a word. */
  failures?: Record<string, string>;
};

declare global {
  interface Window {
    cairnTauri?: TauriMock;
  }
}

const defaults: Record<string, unknown> = {
  load_pairing: { server_url: "http://mock", device_id: "desktop-0001", token: "test-token" },
  logical_today: "2026-12-14",
  shortcuts: {
    capture: { keys: "Ctrl+Alt+Space", taken: false },
    glance: { keys: "Ctrl+Alt+G", taken: false },
  },
  get_autostart: true,
  get_glance_prefs: { open: true, on_top: false },
  glance_in_view: true,
  glance_state: {
    break: null,
    screen: { games: 95, youtube: 40, reddit: 12, other: 180 },
    stretch_minutes: 22,
    break_minutes: 50,
    paused_until: null,
    offline: false,
  },
  game_candidates: { recent: [], running: [] },
  get_activity_prefs: { breaks: true, minutes: 50 },
  get_day_start_prefs: { enabled: true, later_minutes: 120, repeats: 2 },
  phone_network: { state: "private" },
  tailscale: { installed: false, address: null, https_port: 443 },
  // Not from an installer, so there are none.
  updates: null,
  server_on_this_pc: false,
  server_is_away: false,
  server_answers_at: true,
  wait_for_google: 50123,
  suggest_backup_folder: { path: "D:\\Cairn backup", same_disk: false },
};

function mock(): TauriMock {
  window.cairnTauri ??= { calls: [], overrides: {} };
  return window.cairnTauri;
}

type SlotRef = { slot: string; logical_date: string };
const sameSlot = (a: SlotRef, b: SlotRef) => a.slot === b.slot && a.logical_date === b.logical_date;

/** As the shell does with none waiting: the server's unanswered one, until it's answered here. */
function offered(tauri: TauriMock, args: unknown): unknown {
  const slot = (args as { unanswered?: SlotRef | null } | undefined)?.unanswered;
  if (!slot) return null;
  const answered = tauri.calls.some(
    (c) => c.cmd === "answer_checkin" && sameSlot((c.args as { body: SlotRef }).body, slot),
  );
  if (answered) return null;
  return {
    slot,
    answered: false,
    basics: [{ id: "b1", label: "Stretch", active: true, sort: 0 }],
    late_night_reasons: null,
    today: { logical_date: slot.logical_date, done_basic_ids: [] },
    game: null,
  };
}

/** As the shell does: keeps the pairing, and tells every window. */
function setPairing(tauri: TauriMock, pairing: unknown): void {
  Object.assign(tauri.overrides, { load_pairing: pairing, removal: null });
  window.dispatchEvent(new Event("tauri:pairing-changed"));
}

/** As the shell does: connects this PC to the server at that address. */
function connected(tauri: TauriMock, args: unknown): void {
  const { serverUrl, certificate } = args as { serverUrl: string; certificate: string | null };
  setPairing(tauri, {
    server_url: serverUrl,
    device_id: "desktop-0002",
    token: "test-token-2",
    ...(serverUrl.startsWith("https://192.") && { certificate: certificate ?? "ab".repeat(32) }),
  });
}

type Request = { method: string; path: string; body?: string };

/** As the shell does: asks the server that this PC is connected to. */
async function ask(tauri: TauriMock, request: Request): Promise<Response> {
  const pairing = (tauri.overrides.load_pairing ?? defaults.load_pairing) as {
    server_url: string;
    token: string;
  };
  const headers: Record<string, string> = { Authorization: `Bearer ${pairing.token}` };
  if (request.body !== undefined) headers["Content-Type"] = "application/json";
  return fetch(`${pairing.server_url}${request.path}`, { ...request, headers });
}

/** As the shell does: the new keys are the shortcut's, and every window hears of it. */
function setShortcut(tauri: TauriMock, args: unknown): void {
  const { which, keys } = args as { which: string; keys: string };
  const now = (tauri.overrides.shortcuts ?? defaults.shortcuts) as object;
  tauri.overrides.shortcuts = { ...now, [which]: { keys, taken: false } };
  window.dispatchEvent(new Event("tauri:shortcuts-changed"));
}

/** As the shell does: every window hears of it. */
function changeUpdates(tauri: TauriMock, changes: object): void {
  tauri.overrides.updates = { ...(tauri.overrides.updates as object), ...changes };
  window.dispatchEvent(new Event("tauri:updates-changed"));
}

export async function invoke<T>(cmd: string, args?: unknown): Promise<T> {
  const tauri = mock();
  tauri.calls.push({ cmd, args: args ?? null });
  if (cmd === "clear_pairing") setPairing(tauri, null);
  const failure = tauri.failures?.[cmd];
  // oxlint-disable-next-line no-throw-literal -- as Tauri does
  if (failure !== undefined) throw failure;
  if (cmd === "connect_server") connected(tauri, args);
  if (cmd === "server_request") {
    const res = await ask(tauri, args as Request);
    return { status: res.status, body: await res.text() } as T;
  }
  if (cmd === "server_file") {
    const res = await ask(tauri, { ...(args as Request), method: "GET" });
    // oxlint-disable-next-line no-throw-literal -- as Tauri does
    if (!res.ok) throw `HTTP ${res.status}`;
    return (await res.arrayBuffer()) as T;
  }
  if (cmd === "set_shortcut") setShortcut(tauri, args);
  if (cmd === "set_update_checks") changeUpdates(tauri, args as { daily: boolean });
  if (cmd === "update_later") changeUpdates(tauri, { later: true });
  const value =
    cmd in tauri.overrides
      ? tauri.overrides[cmd]
      : cmd === "checkin_context"
        ? offered(tauri, args)
        : (defaults[cmd] ?? null);
  // Given once, as the shell does.
  if (cmd === "take_settings_page") tauri.overrides[cmd] = null;
  return structuredClone(value) as T;
}
