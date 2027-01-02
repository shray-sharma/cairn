import {
  ErrorResponse,
  routes,
  type AnswerRequest,
  type BackupsInput,
  type BasicChanges,
  type BasicInput,
  type BasicLogRequest,
  type CalendarChanges,
  type CalendarClient,
  type CaptureItem,
  type CaptureRequest,
  type ClaimRequest,
  type EventInput,
  type ExtraId,
  type GameInput,
  type JournalChanges,
  type JournalTyped,
  type JournalUpload,
  type NewEventInput,
  type NoteInput,
  type TaskChanges,
  type TaskInput,
  type VoiceRequest,
  type RouteDef,
  type SettingsChanges,
  type SetupRequest,
} from "@cairn/shared";
import type { z } from "zod";
import { serverFile, serverRequest } from "./desktop.ts";
import { onServersPc, viaTailscale } from "./server-url.ts";
import { emit, inBrowser } from "./shell.ts";

/** A request failed. `status` is 0 when the server couldn't be reached at all. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Fills `{name}` segments of a route path, e.g. `/api/basics/{id}`. */
export function fillPath(path: string, params: Record<string, string> = {}): string {
  return path.replace(/\{(\w+)\}/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined) throw new Error(`Missing path parameter: ${name}`);
    return encodeURIComponent(value);
  });
}

/**
 * This window may ask a server on this PC, or in Tailscale, itself. The shell asks any other: at
 * home the server has a certificate that no browser accepts.
 */
const viaShell = (serverUrl: string) =>
  !inBrowser && !onServersPc(serverUrl) && !viaTailscale(serverUrl);

/** In the app, each request says who it's from. In a browser, the cookie does. */
const signedBy = ({ token }: Auth): Record<string, string> =>
  inBrowser ? {} : { Authorization: `Bearer ${token}` };

/** These answer 401 to a browser that isn't connected, and whoever asks sees to that. */
const ABOUT_THE_SIGN_IN: string[] = [routes.me.path, routes.connectBrowser.path];

type Reply = { status: number; body: string };

async function ask(
  auth: Auth,
  method: string,
  path: string,
  body: string | undefined,
  timeoutMs: number,
): Promise<Reply> {
  const { server_url } = auth;
  if (viaShell(server_url)) return serverRequest(method, path, body, timeoutMs);
  const headers = signedBy(auth);
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const signal = AbortSignal.timeout(timeoutMs);
  const res = await fetch(`${server_url}${path}`, { method, headers, body, signal });
  // Removed on another device. The app's shell notices that by itself.
  if (inBrowser && res.status === 401 && !ABOUT_THE_SIGN_IN.includes(path)) {
    void emit("pairing-changed");
  }
  return { status: res.status, body: await res.text() };
}

/** Why isn't said: it's the browser's or Rust's own word for it, such as "Failed to fetch". */
const unreachable = (cause: unknown) => {
  const err = new ApiError(0, "unreachable", "the server can't be reached");
  err.cause = cause;
  return err;
};

function parsed(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

async function call<R extends RouteDef>(
  auth: Auth,
  route: R,
  options: {
    body?: unknown;
    params?: Record<string, string>;
    query?: Record<string, string | undefined>;
    /** Most requests are quick; a capture waits for Claude. */
    timeoutMs?: number;
  } = {},
): Promise<z.output<R["response"]>> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value !== undefined) query.set(key, value);
  }
  const search = query.size > 0 ? `?${query.toString()}` : "";
  const path = `${fillPath(route.path, options.params)}${search}`;
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const method = route.method.toUpperCase();
  const reply = await ask(auth, method, path, body, options.timeoutMs ?? 10_000).catch(
    (err: unknown) => {
      throw unreachable(err);
    },
  );

  const json = parsed(reply.body);
  if (reply.status < 200 || reply.status >= 300) {
    const error = ErrorResponse.safeParse(json);
    throw error.success
      ? new ApiError(reply.status, error.data.error, error.data.message)
      : new ApiError(reply.status, "unknown", `HTTP ${reply.status}`);
  }
  return route.response.parse(json) as z.output<R["response"]>;
}

export type Auth = { server_url: string; token: string };

export const getMe = (p: Auth) => call(p, routes.me);

/** Connects this browser. The answer's cookie is the sign-in. */
export const connectBrowser = (p: Auth, code: string, name: string) =>
  call(p, routes.connectBrowser, { body: { code, name } });

/** Takes this browser off the server's list, and its sign-in with it. */
export const disconnectBrowser = (p: Auth) => call(p, routes.disconnectBrowser);

/** Waits for another device to change something, 25 s at most. */
export const getChanges = (p: Auth, since: string) =>
  call(p, routes.changes, { query: { since }, timeoutMs: 40_000 });

export const getSchedule = (p: Auth) => call(p, routes.schedule);

export const claimCheckin = (p: Auth, body: ClaimRequest) => call(p, routes.claimCheckin, { body });

export const answerCheckin = (p: Auth, body: AnswerRequest) =>
  call(p, routes.answerCheckin, { body });

export const releaseCheckin = (p: Auth, id: string) =>
  call(p, routes.releaseCheckin, { params: { id } });

export const logBasic = (p: Auth, id: string, body: BasicLogRequest) =>
  call(p, routes.logBasic, { params: { id }, body });

/** What the server has set up. One from before M18 answers 404. */
export const getServer = (p: Auth, timeoutMs: number) => call(p, routes.serverInfo, { timeoutMs });

/** A new server's first questions, answered all at once. */
export const setUp = (p: Auth, body: SetupRequest) => call(p, routes.setUp, { body });

/** What the server's computer does with the data. One from before M18 answers 404. */
export const getServerStatus = (p: Auth) => call(p, routes.serverStatus);

/** Takes seconds, and longer on a drive that has to wake up: the server gives restic minutes. */
export const setBackups = (p: Auth, body: BackupsInput) =>
  call(p, routes.setBackups, { body, timeoutMs: 250_000 });

/** Whether an alert mentions that backups are off. */
export const remindOfBackups = (p: Auth, remind: boolean) =>
  call(p, routes.changeBackups, { body: { remind } });

/** Only on the server's own PC. */
export const getRecoveryKey = (p: Auth) => call(p, routes.recoveryKey);

export const listDevices = (p: Auth) => call(p, routes.listDevices);

/** Where phones find the server, at home and away. */
export const getHomeNetwork = (p: Auth) => call(p, routes.homeNetwork);

/** Only on a PC that may manage the server. Null: its devices only sync at home. */
export const setTailscale = (p: Auth, url: string | null) =>
  call(p, routes.setTailscale, { body: { url } });

/** Removes a device, this one or another. */
export const deleteDevice = (p: Auth, id: string) =>
  call(p, routes.deleteDevice, { params: { id } });

/** A one-time code that connects another device. */
export const createPairingCode = (p: Auth) => call(p, routes.createPairingCode);

/** Opens a page on the home network that connects a phone. Only on a PC that may manage the server. */
export const createPhoneLink = (p: Auth) => call(p, routes.createPhoneLink);

export const listGames = (p: Auth) => call(p, routes.listGames);

export const putGame = (p: Auth, id: string, body: GameInput) =>
  call(p, routes.putGame, { params: { id }, body });

export const getAlerts = (p: Auth) => call(p, routes.alerts);

export const getSettings = (p: Auth) => call(p, routes.getSettings);

export const patchSettings = (p: Auth, body: SettingsChanges) =>
  call(p, routes.patchSettings, { body });

/** Google Calendar writes wait for Google. */
export const createEvent = (p: Auth, body: NewEventInput) =>
  call(p, routes.createEvent, { body, timeoutMs: 30_000 });

export const updateEvent = (p: Auth, e: { calendar_id: string; id: string }, body: EventInput) =>
  call(p, routes.updateEvent, {
    params: { calendar_id: e.calendar_id, event_id: e.id },
    body,
    timeoutMs: 30_000,
  });

export const deleteEvent = (p: Auth, e: { calendar_id: string; id: string }) =>
  call(p, routes.deleteEvent, {
    params: { calendar_id: e.calendar_id, event_id: e.id },
    timeoutMs: 30_000,
  });

export const getNote = (p: Auth) => call(p, routes.getNote);

export const putNote = (p: Auth, body: NoteInput) => call(p, routes.putNote, { body });

/** What can be downloaded onto the server's PC. One from before 1.3 answers 404. */
export const listExtras = (p: Auth) => call(p, routes.listExtras);

/** Starts it, or goes on with it. The server answers at once. */
export const downloadExtra = (p: Auth, id: ExtraId) =>
  call(p, routes.downloadExtra, { params: { id } });

/** Stops the download, or turns it off. What was downloaded is deleted. */
export const removeExtra = (p: Auth, id: ExtraId) =>
  call(p, routes.removeExtra, { params: { id } });

/** Transcribing takes a moment; a queued clip can wait for the one before it. */
export const postVoice = (p: Auth, body: VoiceRequest) =>
  call(p, routes.voice, { body, timeoutMs: 120_000 });

/** Uploading up to 30 minutes of audio; the server answers before transcribing. */
export const uploadJournal = (p: Auth, body: JournalUpload) =>
  call(p, routes.uploadJournal, { body, timeoutMs: 120_000 });

export const writeJournal = (p: Auth, body: JournalTyped) => call(p, routes.writeJournal, { body });

export const listJournal = (p: Auth) => call(p, routes.listJournal);

export const updateJournal = (p: Auth, id: string, body: JournalChanges) =>
  call(p, routes.updateJournal, { params: { id }, body });

export const retranscribeJournal = (p: Auth, id: string) =>
  call(p, routes.retranscribeJournal, { params: { id } });

export const deleteJournal = (p: Auth, id: string) =>
  call(p, routes.deleteJournal, { params: { id } });

export const updateAudio = (p: Auth, id: string, keep: boolean) =>
  call(p, routes.updateAudio, { params: { id }, body: { keep } });

export const putCheckinMood = (p: Auth, id: string, mood: number) =>
  call(p, routes.putCheckinMood, { params: { id }, body: { mood } });

/** The `days` logical days ending with `to` (default: today). */
export const getHistory = (p: Auth, days: number | "all", to?: string) =>
  call(p, routes.history, {
    query: { days: String(days), ...(to && { to }) },
  });

/** The key points of a week's journal (start: its Monday). */
export const getJournalWeek = (p: Auth, start: string) =>
  call(p, routes.journalWeek, { query: { start } });

export const listCheckinNotes = (p: Auth) => call(p, routes.listCheckinNotes);

export const deleteAudio = (p: Auth, id: string) => call(p, routes.deleteAudio, { params: { id } });

/** The clip itself, for playback (a file, not JSON). */
export async function fetchAudio(p: Auth, id: string): Promise<Blob> {
  const path = fillPath(routes.getAudio.path, { id });
  if (viaShell(p.server_url)) {
    return serverFile(path, 30_000).then(
      (bytes) => new Blob([bytes]),
      (err: unknown) => {
        const status = /^HTTP (\d+)$/.exec(String(err))?.[1];
        throw status ? new ApiError(Number(status), "unknown", String(err)) : unreachable(err);
      },
    );
  }
  let res: Response;
  try {
    res = await fetch(`${p.server_url}${path}`, {
      headers: signedBy(p),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    throw unreachable(err);
  }
  if (!res.ok) throw new ApiError(res.status, "unknown", `HTTP ${res.status}`);
  return res.blob();
}

export const listBasics = (p: Auth) => call(p, routes.listBasics);

export const getCalendar = (p: Auth) => call(p, routes.getCalendar);

export const putCalendarClient = (p: Auth, body: CalendarClient) =>
  call(p, routes.putCalendarClient, { body });

/** `port`: where this PC waits for Google's answer, for a server on another machine. */
export const connectCalendar = (p: Auth, port?: number) =>
  call(p, routes.connectCalendar, { query: { port: port?.toString() } });

export const patchCalendar = (p: Auth, id: string, body: CalendarChanges) =>
  call(p, routes.patchCalendar, { params: { id }, body });

export const disconnectCalendar = (p: Auth) => call(p, routes.disconnectCalendar);

export const putBasic = (p: Auth, id: string, body: BasicInput) =>
  call(p, routes.putBasic, { body, params: { id } });

export const patchBasic = (p: Auth, id: string, body: BasicChanges) =>
  call(p, routes.patchBasic, { body, params: { id } });

/** Lists basics in this order. */
export const orderBasics = (p: Auth, ids: string[]) =>
  call(p, routes.orderBasics, { body: { ids } });

export const getToday = (p: Auth, date?: string) => call(p, routes.today, { query: { date } });

export const getDays = (p: Auth, start: string | undefined, count: number) =>
  call(p, routes.days, { query: { start, count: String(count) } });

export const putTask = (p: Auth, id: string, body: TaskInput) =>
  call(p, routes.putTask, { body, params: { id } });

export const patchTask = (p: Auth, id: string, body: TaskChanges) =>
  call(p, routes.patchTask, { body, params: { id } });

/** Skip this time. `date` is the day the task showed, so a replay changes nothing. */
export const skipTask = (p: Auth, id: string, date: string | null) =>
  call(p, routes.skipTask, { body: { date }, params: { id } });

export const keepTask = (p: Auth, id: string) => call(p, routes.keepTask, { params: { id } });

export const putPicks = (p: Auth, date: string, taskIds: string[]) =>
  call(p, routes.putPicks, {
    body: { task_ids: taskIds },
    params: { date },
  });

/** Parsing waits for Claude, and a screenshot takes a moment to upload. */
const CAPTURE_TIMEOUT_MS = 90_000;

export const capture = (p: Auth, body: CaptureRequest) =>
  call(p, routes.capture, { body, timeoutMs: CAPTURE_TIMEOUT_MS });

export const confirmCapture = (p: Auth, id: string, items: CaptureItem[]) =>
  call(p, routes.confirmCapture, {
    params: { id },
    body: { items },
    timeoutMs: CAPTURE_TIMEOUT_MS,
  });

export const discardCapture = (p: Auth, id: string) =>
  call(p, routes.discardCapture, { params: { id } });
