// What the desktop app's shell answers (src-tauri/src/main.rs), for a browser (SPEC 4.18). Here it's
// the server, this browser's own storage, or nothing, for what only a desktop app can do. As from
// the shell, a promise is rejected with a word or a sentence.
import type { AnswerRequest, BasicLogRequest, ScheduleSlot } from "@cairn/shared";
import { ApiError, connectBrowser, disconnectBrowser, getMe, logBasic } from "../api.ts";
import type { SettingsPage } from "../desktop.ts";
import type { Pairing, Removal } from "../pairing.ts";
import { answer, checkinContext, forgetCheckins, logicalToday } from "./checkins.ts";
import { announce, subscribe } from "./events.ts";
import { HERE } from "./here.ts";
import { forgetLink } from "./link.ts";
import { browserName } from "./name.ts";
import { checkForUpdate, readUpdates, setDaily } from "./updates.ts";
import {
  askAround,
  inPanel,
  openGlance,
  openMain,
  openPanel,
  takeSettingsPage,
} from "./windows.ts";

// ---- The sign-in ----

/** This browser's device. Kept after another device removed it, to say so. */
const DEVICE = "cairn.browser.device";

const pairingOf = (device_id: string): Pairing => ({ ...HERE, device_id, token: "" });

/** As the server said; asked for once, and again when it changes. */
let asked: Promise<Pairing | null> | undefined;
subscribe("pairing-changed", () => {
  asked = undefined;
});

async function askPairing(): Promise<Pairing | null> {
  try {
    const { id } = await getMe(HERE);
    localStorage.setItem(DEVICE, id);
    forgetLink();
    return pairingOf(id);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    // It can't be reached: asked again the next time.
    asked = undefined;
    const device = localStorage.getItem(DEVICE);
    if (device) return pairingOf(device);
    throw err;
  }
}

/** Takes what it kept about one server with it. */
function forget(): void {
  localStorage.removeItem(DEVICE);
  forgetCheckins();
}

const word = (err: unknown) => (err instanceof ApiError ? err.code : String(err));
const sentence = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Runs `work`, and rejects as the shell would. */
async function or(say: (err: unknown) => string, work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch (err) {
    // oxlint-disable-next-line no-throw-literal -- as Tauri does
    throw say(err);
  }
}

async function connect({ code }: { code: string }): Promise<void> {
  const name = browserName(navigator.userAgent);
  await or(
    word,
    connectBrowser(HERE, code, name).then(({ device_id }) => {
      forget();
      localStorage.setItem(DEVICE, device_id);
      announce("pairing-changed");
    }),
  );
}

async function disconnect(): Promise<void> {
  await or(
    sentence,
    disconnectBrowser(HERE).catch((err: unknown) => {
      // Removed on another device meanwhile.
      if (!(err instanceof ApiError && err.status === 401)) throw err;
    }),
  );
  forget();
  announce("pairing-changed");
}

function removal(): Removal | null {
  const was = localStorage.getItem(DEVICE);
  return was === null ? null : { server_url: location.origin, unsent: false };
}

// ---- The pages it opens ----

/** In a tab of its own, which can't reach back. Asked for that way, it wouldn't say if it's blocked. */
function openPage(url: string): void {
  const tab = window.open(url, "_blank");
  if (!tab) throw new Error("The browser didn't open it");
  tab.opener = null;
}

/** Only pages of the sites it's for, as in the shell. */
function openPageOf(sites: string[], url: string): void {
  if (!sites.some((site) => url.startsWith(site))) throw new Error("Not a page of that site");
  openPage(url);
}

const GOOGLE_CLIENT_HELP =
  "https://github.com/shray-sharma/cairn/blob/main/docs/google-calendar.md";

const WINDOWS = {
  open: () => openMain(),
  capture: () => openPanel("capture"),
  journal: () => openPanel("journal"),
  glance: openGlance,
};

// ---- All of them ----

const COMMANDS = {
  load_pairing: () => (asked ??= askPairing()),
  clear_pairing: disconnect,
  removal,
  connect_server: connect,
  server_on_this_pc: () => false,

  checkin_context: ({ unanswered }: { unanswered: ScheduleSlot | null }) =>
    checkinContext(unanswered),
  answer_checkin: ({ body }: { body: AnswerRequest }) => or(sentence, answer(body)),
  log_basic: ({ id, body }: { id: string; body: BasicLogRequest }) =>
    or(
      sentence,
      logBasic(HERE, id, body).then(() => announce("schedule-stale")),
    ),
  schedule_changed: () => announce("schedule-stale"),
  logical_today: () => logicalToday(),

  tray_action: ({ action }: { action: keyof typeof WINDOWS }) => WINDOWS[action](),
  open_journal: ({ write }: { write: boolean }) => openPanel("journal", write),
  open_settings: ({ page }: { page: SettingsPage }) => openMain(page),
  take_settings_page: takeSettingsPage,
  // From the pages in the panels.
  size_journal: ({ writing }: { writing: boolean }) => askAround({ ask: "size", writing }),
  show_journal: () => askAround({ ask: "show" }),
  close_journal: () => askAround({ ask: "close" }),
  fit_capture: ({ height }: { height: number }) => askAround({ ask: "fit", height }),
  close_capture: () => askAround({ ask: "close" }),

  // Reading it would make the browser ask first, each time.
  read_clipboard: () => ({ kind: "empty" }),
  copy_text: ({ text }: { text: string }) => navigator.clipboard.writeText(text),
  // There's no way to keep it out of the system's own history here.
  copy_secret: ({ text }: { text: string }) => navigator.clipboard.writeText(text),

  get_tailscale: () => openPage("https://tailscale.com/download"),
  // Whether it's on this machine can't be told.
  tailscale: () => ({ installed: false, address: null, https_port: 443 }),
  // Nor what's at another address: pages may only ask their own server.
  server_answers_at: () => true,
  open_sign_in: ({ url }: { url: string }) => openPageOf(["https://accounts.google.com/"], url),
  open_google_client_help: () => openPage(GOOGLE_CLIENT_HELP),
  open_calendar_link: ({ url }: { url: string }) =>
    openPageOf(["https://www.google.com/calendar/", "https://calendar.google.com/"], url),

  updates: readUpdates,
  check_updates: checkForUpdate,
  set_update_checks: ({ daily }: { daily: boolean }) => setDaily(daily),
  set_unsaved: () => undefined,

  // No break reminders, no screen time and no shortcuts of Cairn's own.
  glance_state: () => ({
    break: null,
    screen: null,
    stretch_minutes: 0,
    break_minutes: null,
    paused_until: null,
    offline: false,
  }),
  get_glance_prefs: () => ({ open: true, on_top: false }),
  set_activity_prefs: () => undefined,
  shortcuts: () => ({ capture: NO_KEYS, glance: NO_KEYS }),
};

const NO_KEYS = { keys: "", taken: true };

/** Most windows open from the page around a panel, not from the panel. */
const AROUND: Partial<Record<string, () => void>> = {
  tray_action: () => openMain(),
};

export async function run(command: string, args: object): Promise<unknown> {
  const around = inPanel() ? AROUND[command] : undefined;
  if (around) return around();
  const answerIt = (COMMANDS as Record<string, ((args: never) => unknown) | undefined>)[command];
  if (!answerIt) throw new Error(`Not in a browser: ${command}`);
  return answerIt(args as never);
}
