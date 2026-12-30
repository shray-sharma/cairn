import {
  Basic,
  MAX_CAPTURE_IMAGE_BYTES,
  type CaptureImage,
  ScheduleResponse,
  ScheduleSlot,
  type AnswerRequest,
  type BasicLogRequest,
} from "@cairn/shared";
import { invoke } from "@tauri-apps/api/core";
import { emit, listen } from "@tauri-apps/api/event";
import { z } from "zod";

/** What the shell hands a check-in view: the slot and the cached schedule's basics. */
export const CheckinContext = z.object({
  slot: ScheduleSlot,
  /** Answered once already (the 2am Yes): show the follow-up. */
  answered: z.boolean(),
  basics: z.array(Basic),
  /** Null from a schedule cached before reasons were served. */
  late_night_reasons: z.array(z.string()).nullable().optional(),
  today: ScheduleResponse.shape.today,
  /** A watched game being played, named in the 2am check-in's header. */
  game: z.string().nullable().optional(),
});
export type CheckinContext = z.infer<typeof CheckinContext>;

/**
 * The check-in to show: the popup's, or (for other windows) the one waiting for an answer. With
 * none waiting, `unanswered` (the server's latest) unless it was answered on this PC already.
 */
export async function checkinContext(
  forPopup: boolean,
  unanswered: ScheduleSlot | null = null,
): Promise<CheckinContext | null> {
  const raw = await invoke<unknown>("checkin_context", { forPopup, unanswered });
  return raw === null || raw === undefined ? null : CheckinContext.parse(raw);
}

/** Queues an answer; the shell sends it when it can. `finished` closes the popup. */
export const answerCheckin = (body: AnswerRequest, finished: boolean) =>
  invoke<void>("answer_checkin", { body, finished });

export const logBasic = (id: string, body: BasicLogRequest) =>
  invoke<void>("log_basic", { id, body });

/** Its window is over: it can still be answered, but no longer asks about now. */
export const isPast = (slot: ScheduleSlot) => Date.parse(slot.expires_at) <= Date.now();

export const fitPopup = (height: number) => invoke<void>("fit_popup", { height });
export const dismissPopup = () => invoke<void>("dismiss_popup");
/** The popup takes keyboard focus (it never does by itself), for typing a note. */
export const focusPopup = () => invoke<void>("focus_popup");

/** Settings, basics or the pairing changed: the shell refetches the schedule. */
export const scheduleChanged = () => invoke<void>("schedule_changed");

export const getAutostart = () => invoke<boolean>("get_autostart");
export const setAutostart = (enabled: boolean) => invoke<void>("set_autostart", { enabled });

/** `same_disk`: on the same physical drive as Cairn's data. */
const BackupFolder = z.object({ path: z.string(), same_disk: z.boolean() });
export type BackupFolder = z.infer<typeof BackupFolder>;

/** A folder on another drive, if this PC has one. */
export const suggestBackupFolder = async () =>
  BackupFolder.nullable().parse(await invoke("suggest_backup_folder"));
/** Opens Windows' folder window; null if it's cancelled. */
export const pickBackupFolder = async () =>
  BackupFolder.nullable().parse(await invoke("pick_backup_folder"));
/** Makes the folder and lets the server write to it. Rejects with a word for what's wrong. */
export const prepareBackupFolder = (path: string) =>
  invoke<void>("prepare_backup_folder", { path });

/** Copies `text` and keeps it out of Windows' clipboard history, and of Cairn's own capture. */
export const copySecret = (text: string) => invoke<void>("copy_secret", { text });
/** Copies `text` as usual, so it can go to the person's other devices too. */
export const copyText = (text: string) => invoke<void>("copy_text", { text });

const PhoneNetwork = z.object({ state: z.enum(["private", "public", "none"]) });
/** Whether a phone could reach this PC: Windows keeps them out on a public network. */
export const phoneNetwork = async () => PhoneNetwork.parse(await invoke("phone_network")).state;
/** Opens Windows' settings where the network is made private. */
export const openNetworkSettings = () => invoke<void>("open_network_settings");

const Tailscale = z.object({
  installed: z.boolean(),
  /** Where this server is in Tailscale, once it's served there. */
  address: z.string().nullable(),
  /** The port to serve it on. */
  https_port: z.number(),
});
export type Tailscale = z.infer<typeof Tailscale>;
/** How Tailscale is set up on this PC for the server on `port`. */
export const tailscaleHere = async (port: number) =>
  Tailscale.parse(await invoke("tailscale", { port }));
/** Opens Tailscale's download page in the browser. */
export const getTailscale = () => invoke<void>("get_tailscale");

const Reply = z.object({ status: z.number(), body: z.string() });
/** Sends a request to a server on another machine. Rejects if it can't be reached. */
export const serverRequest = async (
  method: string,
  path: string,
  body: string | undefined,
  timeoutMs: number,
) => Reply.parse(await invoke("server_request", { method, path, body, timeoutMs }));
/** The same for a file's bytes. Rejects with "HTTP 404" and the like, too. */
export const serverFile = (path: string, timeoutMs: number) =>
  invoke<ArrayBuffer>("server_file", { path, timeoutMs });
/** Connects this PC. `certificate`: its hash, from a link. Rejects with a word for what's wrong. */
export const connectServer = (serverUrl: string, certificate: string | null, code: string) =>
  invoke<void>("connect_server", { serverUrl, certificate, code });
/** Whether the installer put a server on this PC. */
export const serverOnThisPc = () => invoke<boolean>("server_on_this_pc");
/** Whether a server on another machine was reached at its address away from home. */
export const serverIsAway = () => invoke<boolean>("server_is_away");
/** Whether the server this PC is connected to answers at `url`, and not another one. */
export const serverAnswersAt = (url: string) => invoke<boolean>("server_answers_at", { url });

/** Google sends the browser back to this PC: the port where Cairn waits for that. */
export const waitForGoogle = () => invoke<number>("wait_for_google");
/** Opens Google sign-in in the default browser. The shell only opens accounts.google.com. */
export const openSignIn = (url: string) => invoke<void>("open_sign_in", { url });
/** Opens the page about getting a Google client. */
export const openGoogleClientHelp = () => invoke<void>("open_google_client_help");
/** An event in Google Calendar, in the browser (only Google Calendar links are opened). */
export const openCalendarLink = (url: string) => invoke<void>("open_calendar_link", { url });

/** Calls `onHidden` when the popup goes out of sight for a game or a full-screen app. */
export function onPopupHidden(onHidden: () => void): () => void {
  const pending = listen("popup-hidden", onHidden);
  return () => void pending.then((unlisten) => unlisten());
}

/** Calls `onChange` when a check-in is answered, released or replaced. Returns an unsubscribe. */
export function onCheckinChanged(onChange: () => void): () => void {
  const pending = listen("checkin-changed", onChange);
  return () => void pending.then((unlisten) => unlisten());
}

const ClipboardInfo = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("image"),
    width: z.int().positive(),
    height: z.int().positive(),
    copied_secs_ago: z.int().nonnegative().nullable(),
  }),
  z.object({
    kind: z.literal("text"),
    text: z.string(),
    copied_secs_ago: z.int().nonnegative().nullable(),
  }),
  z.object({ kind: z.literal("empty") }),
]);

/** `copiedSecsAgo`: null when it was copied before Cairn started (Windows doesn't say when). */
export type ClipboardCapture =
  | { kind: "image"; image: CaptureImage; previewUrl: string; copiedSecsAgo: number | null }
  | { kind: "text"; text: string; copiedSecsAgo: number | null }
  | { kind: "empty" };

/** Claude scales larger images down to about this long edge, so sending more only costs upload. */
const MAX_IMAGE_EDGE = 1568;

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** What the clipboard holds, with an image scaled down and encoded as PNG (JPEG if too large). */
export async function readClipboard(): Promise<ClipboardCapture> {
  const info = ClipboardInfo.parse(await invoke("read_clipboard"));
  if (info.kind === "empty") return info;
  if (info.kind === "text") {
    return { kind: "text", text: info.text, copiedSecsAgo: info.copied_secs_ago };
  }
  const rgba = new Uint8ClampedArray(await invoke<ArrayBuffer>("clipboard_image"));
  const full = new OffscreenCanvas(info.width, info.height);
  full.getContext("2d")?.putImageData(new ImageData(rgba, info.width, info.height), 0, 0);

  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(info.width, info.height));
  const out = new OffscreenCanvas(Math.round(info.width * scale), Math.round(info.height * scale));
  const ctx = out.getContext("2d");
  if (!ctx) throw new Error("Couldn't draw the image");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(full, 0, 0, out.width, out.height);

  let blob = await out.convertToBlob({ type: "image/png" });
  if (blob.size > MAX_CAPTURE_IMAGE_BYTES) {
    blob = await out.convertToBlob({ type: "image/jpeg", quality: 0.9 });
  }
  const mediaType = blob.type === "image/jpeg" ? "image/jpeg" : "image/png";
  return {
    kind: "image",
    image: { media_type: mediaType, data: await toBase64(blob) },
    previewUrl: URL.createObjectURL(blob),
    copiedSecsAgo: info.copied_secs_ago,
  };
}

export const closeCapture = () => invoke<void>("close_capture");

// ---- Journal (SPEC 4.9e) ----

/**
 * Opens the journal window near the cursor, or brings it forward as it is. `write`: to type an
 * entry, also with voice set up.
 */
export const openJournal = (write = false) => invoke<void>("open_journal", { write });
/** The window's two sizes: small to record, larger to write. */
export const sizeJournal = (writing: boolean) => invoke<void>("size_journal", { writing });
export const showJournal = () => invoke<void>("show_journal");
export const closeJournal = () => invoke<void>("close_journal");
/** Calls `onChange` when the journal window opens and when it's gone. Returns an unsubscribe. */
export function onJournalWindow(onChange: (open: boolean) => void): () => void {
  const pending = [
    listen("journal-opened", () => onChange(true)),
    listen("journal-closed", () => onChange(false)),
  ];
  return () => {
    for (const p of pending) void p.then((unlisten) => unlisten());
  };
}

const DATA_CHANGED = "data-changed";

/** Tells the other windows that tasks or events changed (a capture was saved). */
export const announceDataChanged = () => emit(DATA_CHANGED);

/** Calls `onChange` when another window or device changed data. Returns an unsubscribe. */
export function onDataChanged(onChange: () => void): () => void {
  const pending = listen(DATA_CHANGED, onChange);
  return () => void pending.then((unlisten) => unlisten());
}
export const fitCapture = (height: number) => invoke<void>("fit_capture", { height });

/** Today's logical date from the shell's copy of the server schedule; null before the first fetch. */
export const logicalToday = () => invoke<string | null>("logical_today");

// ---- Day start (SPEC 4.9d) ----

/** The logical date the popup's day start is for, or null when it shows a check-in. */
export const dayStartDate = () => invoke<string | null>("day_start_date");
/** Hides the day start for a while (the Later interval). */
export const dayStartLater = () => invoke<void>("day_start_later");
/** Done for today, without opening anything. */
export const dayStartDone = () => invoke<void>("day_start_done");
/** Opens the main window; the day start is done for today. */
export const dayStartOpen = () => invoke<void>("day_start_open");

export const DayStartPrefs = z.object({
  enabled: z.boolean(),
  later_minutes: z.int().positive(),
  repeats: z.int().nonnegative(),
});
export type DayStartPrefs = z.infer<typeof DayStartPrefs>;

// ---- A page of Settings, opened from any window ----

/** Settings' pages. The shell has the same list (settings.rs). */
export const SettingsPage = z.enum([
  "day",
  "basics",
  "breaks",
  "games",
  "calendar",
  "journal",
  "desktop",
  "devices",
  "server",
]);
export type SettingsPage = z.infer<typeof SettingsPage>;

/** Opens the main window on this page of Settings. */
export const openSettings = (page: SettingsPage) => invoke<void>("open_settings", { page });

/**
 * For the main window: calls `onPage` with the page another window asked for before this one was
 * there (null: none), then with each one asked for while it's open. The shell gives a page once.
 */
export function onSettingsPage(onPage: (page: SettingsPage | null) => void): () => void {
  let live = true;
  const take = () => {
    if (!live) return;
    invoke("take_settings_page").then(
      (page) => onPage(SettingsPage.nullable().catch(null).parse(page)),
      () => onPage(null),
    );
  };
  const pending = listen("settings-page", take);
  // Only once it's listening, so a page asked for in between isn't missed.
  void pending.then(take, take);
  return () => {
    live = false;
    void pending.then((unlisten) => unlisten());
  };
}

// ---- Glance window and tray panel (SPEC 4.9) ----

export const GlancePrefs = z.object({ open: z.boolean(), on_top: z.boolean() });
export type GlancePrefs = z.infer<typeof GlancePrefs>;

export const getGlancePrefs = async () => GlancePrefs.parse(await invoke("get_glance_prefs"));
export const setGlancePrefs = (prefs: GlancePrefs) => invoke<void>("set_glance_prefs", { prefs });
export const hideGlance = () => invoke<void>("hide_glance");
/** Open and not behind other windows. If not, the shortcut and the tray's item bring it up. */
export const glanceInView = async () => z.boolean().parse(await invoke("glance_in_view"));

/** What only the desktop knows: a break to answer, screen time (minutes), a pause, offline. */
export const GlanceState = z.object({
  break: z.object({ minutes: z.int().nonnegative() }).nullable(),
  screen: z
    .object({
      games: z.int().nonnegative(),
      youtube: z.int().nonnegative(),
      reddit: z.int().nonnegative(),
      other: z.int().nonnegative(),
    })
    .nullable(),
  stretch_minutes: z.int().nonnegative(),
  /** Null when break reminders are off. */
  break_minutes: z.int().positive().nullable(),
  paused_until: z.string().nullable(),
  offline: z.boolean(),
});
export type GlanceState = z.infer<typeof GlanceState>;

export const glanceState = async () => GlanceState.parse(await invoke("glance_state"));

/** Settings' game search (SPEC 4.6a): programs seen full screen lately, then those running now. */
const Candidate = z.object({ exe: z.string(), title: z.string() });
export const GameCandidates = z.object({
  recent: z.array(Candidate),
  running: z.array(Candidate),
});
export type GameCandidate = z.infer<typeof Candidate>;
export type GameCandidates = z.infer<typeof GameCandidates>;

export const gameCandidates = async () => GameCandidates.parse(await invoke("game_candidates"));

/** "Pause reminders 1h" (60), or Resume (null). */
export const pauseReminders = (minutes: number | null) =>
  invoke<void>("pause_reminders", { minutes });

export const fitTray = (height: number) => invoke<void>("fit_tray", { height });
export const closeTray = () => invoke<void>("close_tray");
export const trayAction = (action: "open" | "capture" | "journal" | "glance" | "quit") =>
  invoke<void>("tray_action", { action });

/** What Settings and the line over the pages say about updates (src-tauri/src/updates.rs). */
export const Updates = z.object({
  /** The Cairn that runs here. */
  version: z.string(),
  /** Whether it asks once a day. */
  daily: z.boolean(),
  /** When GitHub last answered (ms). */
  checked_at: z.number().nullable(),
  /** A newer version, if there is one. */
  found: z.string().nullable(),
  /** Later was chosen, less than a week ago. */
  later: z.boolean(),
  /** Percent of the download; null while there's none. */
  progress: z.number().nullable(),
});
export type Updates = z.infer<typeof Updates>;

/** Null in a Cairn that isn't from an installer: it has no updates. */
export const getUpdates = async () => Updates.nullable().parse(await invoke("updates"));
/** Rejects if GitHub can't be reached. */
export const checkUpdates = () => invoke<unknown>("check_updates");
export const setUpdateChecks = (daily: boolean) => invoke<void>("set_update_checks", { daily });
export const updateLater = () => invoke<void>("update_later");
/** Cairn closes when it works. Rejects with a word: "writing", "refused" or "failed". */
export const installUpdate = () => invoke<void>("install_update");
/** Whether this window has something that would be lost if Cairn closed: see unsaved.ts. */
export const setUnsaved = (unsaved: boolean) => invoke<void>("set_unsaved", { unsaved });
export function onUpdatesChanged(onChange: () => void): () => void {
  const pending = listen("updates-changed", onChange);
  return () => void pending.then((unlisten) => unlisten());
}

/** The two global shortcuts. `taken`: another app has the keys, so they do nothing. */
const Shortcut = z.object({ keys: z.string(), taken: z.boolean() });
export const Shortcuts = z.object({ capture: Shortcut, glance: Shortcut });
export type Shortcuts = z.infer<typeof Shortcuts>;
export type ShortcutName = keyof Shortcuts;

export const getShortcuts = async () => Shortcuts.parse(await invoke("shortcuts"));
/** Rejects with a word: "taken" (by another app), "used" (by the other one) or "invalid". */
export const setShortcut = (which: ShortcutName, keys: string) =>
  invoke<void>("set_shortcut", { which, keys });
/** While on, Cairn's own shortcuts are let go, so their keys reach the page. */
export const recordShortcut = (on: boolean) => invoke<void>("record_shortcut", { on });
/** Calls `onChange` when a shortcut or whether it's taken changes. Returns an unsubscribe. */
export function onShortcutsChanged(onChange: () => void): () => void {
  const pending = listen("shortcuts-changed", onChange);
  return () => void pending.then((unlisten) => unlisten());
}

/** Break reminders (SPEC 4.6), kept on this PC. */
export const ActivityPrefs = z.object({
  breaks: z.boolean(),
  minutes: z.int().positive(),
});
export type ActivityPrefs = z.infer<typeof ActivityPrefs>;

export const getActivityPrefs = async () => ActivityPrefs.parse(await invoke("get_activity_prefs"));
export const setActivityPrefs = (prefs: ActivityPrefs) =>
  invoke<void>("set_activity_prefs", { prefs });

/** A break or a question about a game, when the popup shows one. */
export const ActivityPopup = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("break"), minutes: z.int().nonnegative() }),
  z.object({ kind: z.literal("worth_it"), session_id: z.string(), game: z.string() }),
  /** `breaks`: break reminders are on, so it asks about them too. */
  z.object({ kind: z.literal("add_game"), exe: z.string(), breaks: z.boolean() }),
]);
export type ActivityPopup = z.infer<typeof ActivityPopup>;

export async function activityPopup(): Promise<ActivityPopup | null> {
  const raw = await invoke<unknown>("activity_popup");
  return raw === null || raw === undefined ? null : ActivityPopup.parse(raw);
}

export const answerBreak = (outcome: "done" | "snoozed" | "dismissed") =>
  invoke<void>("answer_break", { outcome });

/**
 * Worth it? (yes / meh / no) or adding a game (yes / no). Null closes without an answer.
 * `breaksDuring`: for an added game, whether break reminders come up while it's played.
 */
export const answerAsk = (answer: string | null, breaksDuring?: boolean) =>
  invoke<void>("answer_ask", { answer, breaksDuring });

export const getDayStartPrefs = async () =>
  DayStartPrefs.parse(await invoke("get_day_start_prefs"));
export const setDayStartPrefs = (prefs: DayStartPrefs) =>
  invoke<void>("set_day_start_prefs", { prefs });
