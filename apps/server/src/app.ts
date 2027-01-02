import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { hostname, networkInterfaces } from "node:os";
import type { HttpBindings } from "@hono/node-server";
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { compress } from "hono/compress";
import { cors } from "hono/cors";
import { z } from "zod";
import {
  MAX_CAPTURE_IMAGE_BYTES,
  MAX_JOURNAL_BYTES,
  MAX_VOICE_BYTES,
  routes,
  type Backups,
  type ErrorResponse,
  type Leaves,
  type PairRequest,
  type RouteDef,
  type ServerInfo,
  type SettingsChanges,
} from "@cairn/shared";
import { buildOpenApiDocument } from "@cairn/shared/openapi";
import {
  gameExists,
  listGames,
  putBreak,
  putPhoneScreenTime,
  putScreenTime,
  putSession,
  setWorthIt,
  upsertGame,
} from "./activity.ts";
import type { Db } from "./db/client.ts";
import { computeAlerts } from "./alerts.ts";
import {
  basicExists,
  changeBasic,
  listBasics,
  orderBasics,
  setBasicDone,
  upsertBasic,
} from "./basics.ts";
import { Changes } from "./changes.ts";
import { confirmCapture, createCapture, discardCapture, type CaptureDeps } from "./captures.ts";
import {
  answerCheckin,
  claimCheckin,
  releaseCheckin,
  setCheckinMood,
  toCheckinPayload,
} from "./checkins.ts";
import {
  activeDevices,
  authenticate,
  createPairingCode,
  redeemPairingCode,
  revokeDevice,
  toDevicePayload,
  type DeviceRow,
} from "./devices.ts";
import {
  CALLBACK_PATH,
  EventGone,
  GoogleCalendar,
  googleTimes,
  madeEventId,
  TimeChanged,
  writeFailure,
} from "./google.ts";
import { fromOwnPage, isPrivate, signedIn, signIn, signOut, staySignedIn } from "./http/browser.ts";
import { isDirect } from "./http/direct.ts";
import { FailureLimiter } from "./http/failure-limiter.ts";
import { NO_HOME_NETWORK, type HomeAddresses } from "./home-network.ts";
import { errorFields, type Logger } from "./log.ts";
import type { Parser } from "./parser.ts";
import { apkHeaders, apkStream, phoneAppPayload, readPhoneApp } from "./phone-app.ts";
import type { PhoneLinks } from "./phone-link.ts";
import { buildSchedule, currentLogicalDate } from "./schedule.ts";
import { getNote, putNote } from "./note.ts";
import {
  changeSettings,
  checkinsOn,
  everyCheckin,
  getSettings,
  getTailscaleUrl,
  getWorkMarks,
  isSetUp,
  markWork,
  noteTailscale,
  putSettings,
  setTailscaleUrl,
  toSettingsPayload,
  usesTailscale,
} from "./settings.ts";
import { setUp } from "./setup.ts";
import {
  buildDays,
  buildToday,
  changeTask,
  getTask,
  keepTask,
  placePick,
  removePick,
  setPicks,
  skipTask,
  toEvent,
  upsertTask,
  type PicksResult,
} from "./tasks.ts";
import { isValidTimeZone } from "./time/logical-date.ts";
import { withProof } from "./tokens.ts";
import { VERSION } from "./version.ts";
import { servePages } from "./web-pages.ts";
import {
  audioFile,
  deleteAudio,
  transcribeClip,
  updateAudio,
  type ToOgg,
  type Transcriber,
} from "./voice.ts";
import {
  deleteJournal,
  listJournal,
  resumeJournal,
  resumeSummaries,
  retranscribeJournal,
  updateJournal,
  uploadJournal,
  writeJournal,
  type JournalDeps,
  type SummaryDeps,
} from "./journal.ts";
import type { PointsExtra } from "./points-extra.ts";
import type { Summarizer } from "./summary.ts";
import type { VoiceExtra } from "./voice-extra.ts";
import { journalWeek } from "./journal-week.ts";
import type { BackupService, Refusal } from "./backup.ts";
import { buildHistory, listCheckinNotes } from "./history.ts";

export type AppDeps = {
  db: Db;
  log: Logger;
  corsOrigins: string[];
  /** Without it, backups are off and can't be set up. */
  backups?: BackupService;
  /** Whether the drive with the data is encrypted; null when that's not known. */
  diskEncrypted?: () => boolean | null;
  /** The names of this computer's network interfaces. */
  interfaces?: () => string[];
  /** Calendar; without one, Calendar reports itself as not set up. */
  google?: GoogleCalendar;
  /** Capture parsing; without one (no ANTHROPIC_API_KEY), capture reports itself as not set up. */
  parser?: Parser;
  /** Where capture screenshots and voice clips are kept; both are off without it. */
  dataDir?: string;
  /** Voice that's set up on the server itself. */
  transcribe?: Transcriber | undefined;
  /** Recordings in Ogg, for a phone to play; without it they go out as they are. */
  toOgg?: ToOgg | undefined;
  /** Voice that can be downloaded. Without either, voice reports itself as not set up. */
  voice?: VoiceExtra | undefined;
  /** Journal summaries (llama.cpp); without one, entries go without. */
  summarize?: Summarizer;
  /** ... or as a download. */
  points?: PointsExtra;
  /** Where the server listens on the home network; without it, it doesn't. */
  homeNetwork?: () => HomeAddresses;
  /** Links to connect a phone with; without it, there are none. */
  phoneLinks?: PhoneLinks;
  /** The folder with the Android app; without one, phones can't get it here. */
  phoneAppDir?: string;
  /** The folder with Cairn's pages for a browser; without one, there's only the API. */
  webDir?: string;
  /** The computer's name; the real one by default. */
  name?: string | undefined;
  /** It runs in a container. */
  inContainer?: boolean;
  now?: () => Date;
};

type Env = { Bindings: Partial<HttpBindings>; Variables: { device: DeviceRow } };
type AppContext = Context<Env>;

type BodyOf<R extends RouteDef> = R extends { body: infer B extends z.ZodType }
  ? z.output<B>
  : undefined;
type ParamsOf<R extends RouteDef> = R extends { params: infer P extends z.ZodType }
  ? z.output<P>
  : undefined;
type QueryOf<R extends RouteDef> = R extends { query: infer Q extends z.ZodType }
  ? z.output<Q>
  : undefined;
type Handler<R extends RouteDef> = (args: {
  c: AppContext;
  body: BodyOf<R>;
  params: ParamsOf<R>;
  query: QueryOf<R>;
}) => z.input<R["response"]> | Response | Promise<z.input<R["response"]> | Response>;

const OGG = "audio/ogg";

/** Largest JSON request body accepted. Capture and voice uploads get their own limits later. */
export const MAX_JSON_BODY_BYTES = 64 * 1024;
/** A capture carries a base64 screenshot. */
export const MAX_CAPTURE_BODY_BYTES =
  Math.ceil(MAX_CAPTURE_IMAGE_BYTES / 3) * 4 + MAX_JSON_BODY_BYTES;
/** A voice clip is base64 audio. */
const MAX_VOICE_BODY_BYTES = Math.ceil(MAX_VOICE_BYTES / 3) * 4 + MAX_JSON_BODY_BYTES;
/** A journal entry is base64 audio too, up to 30 minutes of it. */
const MAX_JOURNAL_BODY_BYTES = Math.ceil(MAX_JOURNAL_BYTES / 3) * 4 + MAX_JSON_BODY_BYTES;
/** An entry's text: 100,000 characters, up to 4 bytes each. */
const MAX_JOURNAL_TEXT_BODY_BYTES = 400_000 + MAX_JSON_BODY_BYTES;

function fail(
  c: Context,
  status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502,
  error: string,
  message: string,
) {
  return c.json({ error, message } satisfies ErrorResponse, status);
}

/** The day's picks after a change to them, or why it wasn't made. */
function picksReply(c: Context, date: string, result: PicksResult) {
  if (result.kind === "invalid") return fail(c, 400, "invalid_request", result.message);
  if (result.kind === "not_found") return fail(c, 404, "not_found", `No such task: ${result.id}`);
  if (result.kind === "not_open") {
    return fail(c, 409, "not_open", `Task isn't open: ${result.id}`);
  }
  return { logical_date: date, picks: result.picks };
}

const unknownTimeZone = (c: Context, timezone: string) =>
  fail(c, 400, "invalid_request", `Unknown time zone: ${timezone}`);

/**
 * The desktop app, or a browser, on the server's own PC. The recovery key goes to no other: unlike a device's
 * token, it can't be taken back. In a container that's nobody, and `docker exec cairn key` shows it.
 */
const onThePc = (c: AppContext) => c.get("device").kind === "desktop" && isDirect(c);
const onlyOnThePc = (c: Context) =>
  fail(c, 403, "only_on_the_pc", "That's only possible on the server's own PC");

/** Whether the device that asks may set the server up: any desktop app or browser, but no phone. */
const canManage = (c: AppContext) => c.get("device").kind === "desktop";
const onlyOnAPc = (c: Context) => fail(c, 403, "only_on_a_pc", "That's only possible on a PC");

const BACKUP_REFUSALS: Record<Refusal, [400 | 409, string]> = {
  key_missing: [400, "The recovery key is missing"],
  folder_missing: [400, "There's no such folder"],
  folder_in_cairn: [400, "That folder is part of Cairn's own data"],
  folder_not_writable: [400, "The server can't write to that folder"],
  fixed: [409, "Backups are set up on the server itself"],
  other_key: [409, "Backups already have another recovery key"],
  folder_has_backups: [409, "That folder has backups with another recovery key"],
};

const NO_BACKUPS: Backups = {
  state: "off",
  folder: null,
  running: false,
  last_at: null,
  checked_at: null,
  remind: true,
  only_folder: null,
};

const isTailscale = (url: string) => new URL(url).hostname.endsWith(".ts.net");

/** How long GET /api/changes waits: under what the clients and proxies in between allow. */
const CHANGES_WAIT_MS = 25_000;

/** Who made the change when a calendar was connected: no device's id. */
const GOOGLE_SIGN_IN = "google-sign-in";
/** ... and when an extra was turned on or off, or its download stopped. */
const EXTRA = "extra";
/** ... and when an entry gets its key points. */
const KEY_POINTS = "key points";

const noExtra = (c: Context) => fail(c, 404, "not_found", "That can't be downloaded here");

const unauthorized = (c: Context) =>
  fail(c, 401, "unauthorized", "Missing, invalid or revoked token");

const tooLarge = (c: Context) => fail(c, 413, "payload_too_large", "Request body is too large");

const noAuth: MiddlewareHandler<Env> = async (_c, next) => {
  await next();
};

export function createApp(deps: AppDeps) {
  const { db, log } = deps;
  const now = deps.now ?? (() => new Date());
  const pairFailures = new FailureLimiter(10, 10 * 60 * 1000);
  const openApiDocument = buildOpenApiDocument();
  const changes = new Changes();
  const google = deps.google ?? new GoogleCalendar({ db, log, client: undefined, redirectUri: "" });

  /** What writes key points right now, if anything does. */
  const summarizer = (): Summarizer | undefined =>
    deps.points ? (deps.points.extra.on ? deps.points.summarize : undefined) : deps.summarize;
  /** What turns speech into text right now, if anything does. */
  const transcriber = (): Transcriber | undefined =>
    deps.transcribe ?? (deps.voice?.extra.on ? deps.voice.transcribe : undefined);
  const toOgg = () => (deps.voice?.extra.on ? deps.voice.toOgg : deps.toOgg);

  const app = new Hono<Env>();

  // On every path, not just /api: the desktop app also reads /healthz.
  app.use(
    "*",
    cors({
      origin: deps.corsOrigins,
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
      maxAge: 600,
    }),
  );
  // For clients that ask for it, as the phone does: its syncs are mostly calendar, on mobile data.
  app.use("*", compress());

  const jsonLimit = bodyLimit({ maxSize: MAX_JSON_BODY_BYTES, onError: tooLarge });
  const captureLimit = bodyLimit({ maxSize: MAX_CAPTURE_BODY_BYTES, onError: tooLarge });
  const voiceLimit = bodyLimit({ maxSize: MAX_VOICE_BODY_BYTES, onError: tooLarge });
  const journalLimit = bodyLimit({ maxSize: MAX_JOURNAL_BODY_BYTES, onError: tooLarge });
  const journalTextLimit = bodyLimit({ maxSize: MAX_JOURNAL_TEXT_BODY_BYTES, onError: tooLarge });
  app.use("/api/*", (c, next) => {
    if (c.req.path === routes.capture.path) return captureLimit(c, next);
    if (c.req.path === routes.voice.path) return voiceLimit(c, next);
    if (c.req.path === routes.uploadJournal.path && c.req.method === "POST") {
      return journalLimit(c, next);
    }
    if (c.req.path.startsWith(`${routes.uploadJournal.path}/`)) return journalTextLimit(c, next);
    return jsonLimit(c, next);
  });

  app.onError((err, c) => {
    log.error("unhandled error", { path: c.req.path, ...errorFields(err) });
    return c.json({ error: "internal", message: "Internal error" } satisfies ErrorResponse, 500);
  });
  app.notFound((c) => fail(c, 404, "not_found", "Not found"));

  /** The device that sent a request, or null: no token, a wrong one, or a removed device's. */
  const deviceOf = (c: Context) => {
    const match = /^Bearer\s+(\S+)$/i.exec(c.req.header("Authorization") ?? "");
    const token = match?.[1] ?? signedIn(c)?.token;
    return token ? authenticate(db, token, now()) : null;
  };

  const requireDevice: MiddlewareHandler<Env> = async (c, next) => {
    const device = deviceOf(c);
    if (!device) return unauthorized(c);
    if (isTailscale(c.req.url)) noteTailscale(db, now());
    c.set("device", device);
    await next();
  };

  /** Registers a handler for a shared route: auth, body validation and response validation. */
  function handle<R extends RouteDef>(route: R, handler: Handler<R>) {
    const path = route.path.replace(/\{(\w+)\}/g, ":$1");
    const auth = route.auth ? requireDevice : noAuth;
    app.on(route.method.toUpperCase(), path, auth, async (c) => {
      let params: unknown;
      if (route.params) {
        const parsed = route.params.safeParse(c.req.param());
        if (!parsed.success) return fail(c, 400, "invalid_request", z.prettifyError(parsed.error));
        params = parsed.data;
      }
      let query: unknown;
      if (route.query) {
        const parsed = route.query.safeParse(c.req.query());
        if (!parsed.success) return fail(c, 400, "invalid_request", z.prettifyError(parsed.error));
        query = parsed.data;
      }
      let body: unknown;
      if (route.body) {
        const raw: unknown = await c.req.json().catch(() => undefined);
        const parsed = route.body.safeParse(raw);
        if (!parsed.success) return fail(c, 400, "invalid_request", z.prettifyError(parsed.error));
        body = parsed.data;
      }
      const result = await handler({
        c,
        body: body as BodyOf<R>,
        params: params as ParamsOf<R>,
        query: query as QueryOf<R>,
      });
      const saved = !(result instanceof Response) || result.ok;
      if (route.auth && route.method !== "get" && saved) changes.add(c.get("device").id);
      if (result instanceof Response) return result;
      return c.json(route.response.parse(result) as object);
    });
  }

  const run = randomUUID();
  handle(routes.health, () => ({ status: "ok" as const, run }));

  app.get("/openapi.json", (c) => c.json(openApiDocument));

  /** Trades a code for a device, or answers why not. */
  const pairWith = (c: Context, body: PairRequest) => {
    const at = now();
    if (pairFailures.isBlocked(at)) {
      log.warn("pairing blocked after repeated failures");
      return fail(
        c,
        429,
        "too_many_attempts",
        "Too many failed pairing attempts. Try again later.",
      );
    }
    const result = redeemPairingCode(db, body, at);
    if (!result) {
      pairFailures.recordFailure(at);
      log.warn("pairing failed: invalid, used or expired code");
      return fail(c, 401, "invalid_code", "Invalid, used or expired pairing code");
    }
    log.info("device paired", { device_id: result.deviceId, kind: body.kind });
    // So the device that showed the code lists the new one at once.
    changes.add(result.deviceId);
    return result;
  };

  handle(routes.pair, ({ c, body }) => {
    const result = pairWith(c, body);
    if (result instanceof Response) return result;
    return { device_id: result.deviceId, token: result.token };
  });

  handle(routes.connectBrowser, ({ c, body }) => {
    if (!fromOwnPage(c)) return fail(c, 403, "other_page", "That's only for Cairn's own pages");
    if (!isPrivate(c)) {
      return fail(c, 403, "not_encrypted", "Cairn only opens over an encrypted connection");
    }
    const result = pairWith(c, { ...body, kind: "desktop" });
    if (result instanceof Response) return result;
    signIn(c, result.token);
    return { device_id: result.deviceId };
  });

  handle(routes.disconnectBrowser, ({ c }) => {
    revokeDevice(db, c.get("device").id, now());
    log.info("device removed", { device_id: c.get("device").id, by: c.get("device").id });
    signOut(c);
    return { deleted: true as const };
  });

  handle(routes.me, ({ c }) => {
    // Asked each time Cairn is opened, so a browser that's used stays signed in.
    if (!c.req.header("Authorization")) staySignedIn(c);
    return toDevicePayload(c.get("device"));
  });

  handle(routes.listDevices, () => ({ devices: activeDevices(db).map(toDevicePayload) }));

  handle(routes.deleteDevice, ({ c, params }) => {
    if (!revokeDevice(db, params.id, now())) return fail(c, 404, "not_found", "No such device");
    log.info("device removed", { device_id: params.id, by: c.get("device").id });
    return { deleted: true as const };
  });

  handle(routes.createPairingCode, () => {
    const { code, expiresAt } = createPairingCode(db, now());
    const certificate = deps.homeNetwork?.().certificate_sha256;
    return { code: certificate ? withProof(code, certificate) : code, expires_at: expiresAt };
  });

  handle(routes.createPhoneLink, async ({ c }) => {
    if (!canManage(c)) return onlyOnAPc(c);
    const link = (await deps.phoneLinks?.create()) ?? "no_network";
    if (link === "no_network") return fail(c, 409, link, "This PC isn't on a home network");
    if (link === "port_taken") {
      return fail(c, 409, link, "Another program uses the port for the home network");
    }
    return link;
  });

  handle(routes.phoneApp, ({ c }) => {
    const found = readPhoneApp(deps.phoneAppDir);
    if (!found) return fail(c, 404, "not_found", "This server doesn't have the Android app");
    return c.body(apkStream(found), 200, apkHeaders(found));
  });

  handle(routes.homeNetwork, () => ({
    ...(deps.homeNetwork?.() ?? NO_HOME_NETWORK),
    tailscale_url: getTailscaleUrl(db),
  }));

  handle(routes.setTailscale, ({ c, body }) => {
    if (!canManage(c)) return onlyOnAPc(c);
    setTailscaleUrl(db, body.url);
    return { url: getTailscaleUrl(db) };
  });

  handle(routes.changes, async ({ c, query }) => {
    const answer = await changes.wait(c.get("device").id, query.since, CHANGES_WAIT_MS);
    // Removed while it waited: it hears that, and signs out.
    return deviceOf(c) ? answer : unauthorized(c);
  });

  handle(routes.schedule, () => buildSchedule(db, now()));

  handle(routes.getSettings, () => toSettingsPayload(getSettings(db)));

  const saveSettings = (c: Context, wanted: SettingsChanges) => {
    if (wanted.timezone !== undefined && !isValidTimeZone(wanted.timezone)) {
      return unknownTimeZone(c, wanted.timezone);
    }
    return toSettingsPayload(putSettings(db, changeSettings(getSettings(db), wanted, now())));
  };

  handle(routes.patchSettings, ({ c, body }) => saveSettings(c, body));

  handle(routes.putSettings, ({ c, body }) => {
    const { checkins_from: from, day_boundary_next: _, ...rest } = body;
    // Its one switch says whether any check-in is on. Changed, it's for all of them.
    const same = checkinsOn(getSettings(db)) === (from !== null);
    return saveSettings(c, same ? rest : { ...rest, checkins_on: everyCheckin(from !== null) });
  });

  const serverInfo = (c: AppContext): ServerInfo => ({
    name: deps.name ?? hostname(),
    version: VERSION,
    set_up: isSetUp(db),
    extras: {
      calendar: google.connected,
      voice: Boolean(transcriber() && deps.dataDir),
      key_points: summarizer() !== undefined,
      unpack: deps.parser !== undefined,
    },
    calendar_available: google.configured,
    voice_available: deps.voice !== undefined,
    key_points_available: deps.points !== undefined,
    can_manage: canManage(c),
    in_container: deps.inContainer ?? false,
    phone_app: phoneAppPayload(readPhoneApp(deps.phoneAppDir)),
  });

  handle(routes.serverInfo, ({ c }) => serverInfo(c));

  handle(routes.setUp, ({ c, body }) => {
    if (!isValidTimeZone(body.timezone)) return unknownTimeZone(c, body.timezone);
    if (!setUp(db, body, now())) {
      return fail(c, 409, "already_set_up", "This server is already set up");
    }
    log.info("server set up", { device_id: c.get("device").id });
    return serverInfo(c);
  });

  /** What sends data out of this computer, or could: only what it has. */
  const leaves = (): Leaves[] => {
    const list: Leaves[] = [];
    if (google.configured) {
      list.push({ id: "google_calendar", on: google.connected });
    }
    if (deps.parser) list.push({ id: "claude", on: true });
    const interfaces = deps.interfaces ?? (() => Object.keys(networkInterfaces()));
    const away = getTailscaleUrl(db);
    if (usesTailscale(db, now()) || (away !== null && isTailscale(away))) {
      list.push({ id: "tailscale", on: true });
    } else if (interfaces().includes("Tailscale")) {
      list.push({ id: "tailscale", on: false });
    }
    const offsite = deps.backups?.offsite()?.();
    if (offsite) list.push({ id: "offsite_backup", on: offsite.lastOkAt !== null });
    return list;
  };

  handle(routes.serverStatus, () => ({
    home_network: (deps.homeNetwork?.() ?? NO_HOME_NETWORK).urls.length > 0,
    disk_encrypted: deps.diskEncrypted?.() ?? null,
    backups: deps.backups?.status() ?? NO_BACKUPS,
    leaves: leaves(),
  }));

  const extras = [deps.voice?.extra, deps.points?.extra].filter((extra) => extra !== undefined);

  handle(routes.listExtras, () => ({ extras: extras.map((extra) => extra.status()) }));

  handle(routes.downloadExtra, ({ c, params }) => {
    const extra = extras.find(({ id }) => id === params.id);
    if (!extra) return noExtra(c);
    extra.start();
    return extra.status();
  });

  handle(routes.removeExtra, ({ c, params }) => {
    const extra = extras.find(({ id }) => id === params.id);
    if (!extra) return noExtra(c);
    extra.remove();
    return extra.status();
  });

  handle(routes.setBackups, async ({ c, body }) => {
    // The folder is one on the server's own PC, so it's picked there. A container has only the one.
    if (!(deps.inContainer ? canManage(c) : onThePc(c))) return onlyOnThePc(c);
    if (!deps.backups) throw new Error("This server has no backups");
    const refusal = await deps.backups.setUp(body, now);
    if (refusal === null) return deps.backups.status();
    const [status, message] = BACKUP_REFUSALS[refusal];
    return fail(c, status, refusal, message);
  });

  handle(routes.changeBackups, ({ body }) => {
    if (!deps.backups) throw new Error("This server has no backups");
    deps.backups.setRemind(body.remind);
    return deps.backups.status();
  });

  handle(routes.recoveryKey, ({ c }) => {
    if (!onThePc(c)) return onlyOnThePc(c);
    const key = deps.backups?.key();
    return key ? { key } : fail(c, 404, "not_found", "There's no recovery key here");
  });

  handle(routes.getNote, () => getNote(db));

  handle(routes.putNote, ({ body }) => putNote(db, body, now()));

  handle(routes.listBasics, () => ({ basics: listBasics(db) }));

  handle(routes.orderBasics, ({ body }) => {
    orderBasics(db, body.ids);
    return { basics: listBasics(db) };
  });

  handle(routes.putBasic, ({ body, params }) => upsertBasic(db, params.id, body, now()));

  handle(
    routes.patchBasic,
    ({ c, body, params }) =>
      changeBasic(db, params.id, body, now()) ?? fail(c, 404, "not_found", "No such basic"),
  );

  handle(routes.logBasic, ({ c, body, params }) => {
    if (!basicExists(db, params.id)) return fail(c, 404, "not_found", "No such basic");
    const today = currentLogicalDate(getSettings(db), now());
    if (body.logical_date > today) {
      return fail(c, 400, "invalid_request", "logical_date is in the future");
    }
    setBasicDone(db, {
      basicId: params.id,
      logicalDate: body.logical_date,
      done: body.done,
      at: body.at,
      deviceId: c.get("device").id,
    });
    return { basic_id: params.id, logical_date: body.logical_date, done: body.done };
  });

  handle(routes.claimCheckin, ({ c, body }) => {
    const result = claimCheckin(
      db,
      { slot: body.slot, logicalDate: body.logical_date, deviceId: c.get("device").id },
      now(),
    );
    if (result.kind === "not_due") return fail(c, 409, "not_due", "That check-in isn't due");
    return { claimed: result.claimed, checkin: toCheckinPayload(result.row) };
  });

  handle(routes.answerCheckin, ({ c, body }) => {
    const result = answerCheckin(db, { request: body, deviceId: c.get("device").id }, now());
    if (result.kind === "not_due") return fail(c, 409, "not_due", "That check-in isn't due");
    if (result.kind === "invalid") return fail(c, 400, "invalid_request", result.message);
    return { accepted: result.accepted, checkin: toCheckinPayload(result.row) };
  });

  handle(routes.putCheckinMood, ({ c, params, body }) => {
    const result = setCheckinMood(db, params.id, body.mood);
    if (result.kind === "not_found") return fail(c, 404, "not_found", "No such check-in");
    if (result.kind === "no_mood") return fail(c, 409, "no_mood", "That check-in has no mood");
    return toCheckinPayload(result.row);
  });

  handle(routes.today, ({ query }) => buildToday(db, now(), query.date));

  handle(routes.days, ({ query }) => buildDays(db, now(), query.start, query.count));

  handle(routes.putTask, ({ c, body, params }) => {
    const result = upsertTask(db, params.id, body, now());
    if (result.kind === "invalid") return fail(c, 400, "invalid_request", result.message);
    return result.task;
  });

  handle(
    routes.patchTask,
    ({ c, body, params }) =>
      changeTask(db, params.id, body, now()) ?? fail(c, 404, "not_found", "No such task"),
  );

  handle(
    routes.putTaskStatus,
    ({ c, body, params }) =>
      changeTask(db, params.id, body, now()) ?? fail(c, 404, "not_found", "No such task"),
  );

  handle(routes.keepTask, ({ c, params }) => {
    if (!getTask(db, params.id)) return fail(c, 404, "not_found", "No such task");
    return keepTask(db, params.id) ?? fail(c, 404, "not_found", "No such task");
  });

  handle(
    routes.skipTask,
    ({ c, body, params }) =>
      skipTask(db, params.id, body, now()) ?? fail(c, 404, "not_found", "No such task"),
  );

  handle(routes.putPicks, ({ c, body, params }) =>
    picksReply(c, params.date, setPicks(db, params.date, body.task_ids, now())),
  );

  handle(routes.putPick, ({ c, body, params }) =>
    picksReply(c, params.date, placePick(db, params.date, params.id, body.before, now())),
  );

  handle(routes.deletePick, ({ c, params }) =>
    picksReply(c, params.date, removePick(db, params.date, params.id, now())),
  );

  handle(routes.getCalendar, () => google.status());

  handle(routes.putCalendarClient, ({ c, body }) => {
    if (!canManage(c)) return onlyOnAPc(c);
    if (!google.enterClient({ clientId: body.client_id, clientSecret: body.client_secret })) {
      return fail(c, 409, "client_in_use", "This server's Google client can't be changed now");
    }
    log.info("google client entered");
    return google.status();
  });

  handle(routes.connectCalendar, ({ c, query }) => {
    if (!google.configured) {
      return fail(c, 409, "not_configured", "Google Calendar isn't set up on this server");
    }
    return { auth_url: google.authUrl(query.port) };
  });

  handle(routes.patchCalendar, ({ c, params, body }) => {
    const { calendars } = google.status();
    if (!calendars.some((s) => s.id === params.id)) {
      return fail(c, 404, "not_found", "No such calendar");
    }
    if (body.work !== undefined) markWork(db, params.id, body.work);
    if (body.selected !== undefined) {
      const shown = calendars.filter((s) => (s.id === params.id ? body.selected : s.selected));
      google.setSelection(shown.map((s) => s.id));
    }
    return google.status();
  });

  handle(routes.putCalendarSelection, ({ c, body }) => {
    if (!google.status().connected)
      return fail(c, 409, "not_connected", "Calendar isn't connected");
    google.setSelection(body.calendar_ids);
    return google.status();
  });

  handle(routes.disconnectCalendar, async () => {
    await google.disconnect();
    return google.status();
  });

  // Events made and changed in Cairn (SPEC 4.3). Google is written first; the cache follows.
  const calendarFailed = (c: Context, err: unknown) => {
    if (err instanceof EventGone) return fail(c, 404, "not_found", "No such event");
    if (err instanceof TimeChanged) {
      return fail(c, 409, "time_changed", "The event's time was changed elsewhere");
    }
    log.warn("calendar write failed", errorFields(err));
    switch (writeFailure(err)) {
      case "reconnect":
        return fail(c, 409, "calendar_reauth", "Calendar needs to be reconnected in Settings");
      case "refused":
        return fail(c, 409, "calendar_refused", "Google Calendar didn't accept this");
      case "later":
        return fail(c, 502, "calendar_failed", "Couldn't reach Google Calendar");
    }
  };

  handle(routes.createEvent, async ({ c, body }) => {
    const calendar = google.status();
    if (!calendar.connected) return fail(c, 409, "not_connected", "Calendar isn't connected");
    const calendarId =
      body.calendar_id ?? calendar.calendars.find((s) => s.selected && s.writable)?.id;
    if (!calendarId || !google.writableSource(calendarId)) {
      return fail(c, 404, "not_found", "No synced calendar you can add to with that id");
    }
    const { id, once = false } = body;
    // It may have been changed or moved since the try whose answer was lost.
    const made = once && id ? google.cachedEvent(calendarId, madeEventId(id)) : undefined;
    if (made) return toEvent(made, getWorkMarks(db));
    const { timezone } = getSettings(db);
    try {
      const created = await google.createEvent(
        { title: body.title, description: null, ...googleTimes(body, timezone) },
        { id, calendarId, once },
      );
      if (!created.event) throw new Error("created event wasn't cached");
      return created.event;
    } catch (err) {
      return calendarFailed(c, err);
    }
  });

  handle(routes.updateEvent, async ({ c, params, body }) => {
    const row = google.cachedEvent(params.calendar_id, params.event_id);
    if (!row) return fail(c, 404, "not_found", "No such event");
    if (!row.editable) return fail(c, 409, "not_editable", "Change this event in Google Calendar");
    if (body.calendar_id !== undefined && body.calendar_id !== row.calendarId) {
      if (!google.writableSource(body.calendar_id)) {
        return fail(c, 404, "not_found", "No synced calendar you can add to with that id");
      }
      if (row.recurring) {
        return fail(c, 409, "recurring_calendar", "A repeating event's calendar can't change here");
      }
    }
    try {
      return await google.updateEvent(row, body, getSettings(db).timezone);
    } catch (err) {
      return calendarFailed(c, err);
    }
  });

  handle(routes.deleteEvent, async ({ c, params }) => {
    const row = google.cachedEvent(params.calendar_id, params.event_id);
    if (!row) return fail(c, 404, "not_found", "No such event");
    if (!row.editable) return fail(c, 409, "not_editable", "Delete this event in Google Calendar");
    try {
      await google.deleteEvent(row);
      return { deleted: true as const };
    } catch (err) {
      return calendarFailed(c, err);
    }
  });

  // Google sends the browser here after sign-in. Not an API route: no token, plain HTML back.
  app.get(CALLBACK_PATH, async (c) => {
    const result = await google.handleCallback(c.req.query());
    // No device sent this, so every one hears of it, the one waiting for the sign-in too: with a
    // calendar connected, events show everywhere.
    if (result.ok) changes.add(GOOGLE_SIGN_IN);
    const page = `<!doctype html><meta charset="utf-8"><title>Cairn</title>
<body style="font-family:system-ui,sans-serif;margin:48px"><p>${result.message}</p></body>`;
    return c.html(page, result.ok ? 200 : 400);
  });

  const captureDeps = (): CaptureDeps | null =>
    deps.dataDir
      ? { db, log, dataDir: deps.dataDir, parser: deps.parser, google, now: now() }
      : null;

  handle(routes.capture, async ({ c, body }) => {
    const ctx = captureDeps();
    if (!ctx) return fail(c, 409, "not_configured", "Capture isn't set up");
    const result = await createCapture(ctx, body, c.get("device").id);
    if (result.kind === "not_configured") {
      return fail(c, 409, "not_configured", "ANTHROPIC_API_KEY isn't set");
    }
    if (result.kind === "parse_failed") return fail(c, 502, "parse_failed", result.message);
    return result.capture;
  });

  handle(routes.voice, async ({ c, body }) => {
    const transcribe = transcriber();
    if (!transcribe || !deps.dataDir) {
      return fail(c, 409, "not_configured", "Voice isn't set up on the server");
    }
    const result = await transcribeClip({ db, dataDir: deps.dataDir, transcribe, now }, body);
    if (result.kind === "failed") {
      log.error("transcription failed", { message: result.message });
      return fail(c, 502, "transcribe_failed", "Couldn't transcribe the clip");
    }
    return result.response;
  });

  // The journal (SPEC 4.9e): saved at once, a recording transcribed in the background.
  const summaryDeps: SummaryDeps = {
    db,
    log,
    summarizer,
    // On a slow PC that's a minute after the entry, in windows that already show it.
    onPoints: () => changes.add(KEY_POINTS),
  };
  const journalDeps = (): JournalDeps | null =>
    deps.dataDir
      ? {
          ...summaryDeps,
          dataDir: deps.dataDir,
          transcribe: transcriber() ?? null,
          coming: deps.voice?.extra.coming ?? false,
          now,
        }
      : null;
  const resume = (all: boolean) => {
    const ctx = journalDeps();
    const resumed = ctx ? resumeJournal(ctx, all) : 0;
    if (resumed > 0) log.info("journal transcriptions resumed", { count: resumed });
  };
  resume(false);
  deps.voice?.extra.onChange(() => {
    resume(deps.voice?.extra.on ?? false);
    changes.add(EXTRA);
  });
  const summarizeRest = () => {
    const count = resumeSummaries(summaryDeps);
    if (count > 0) log.info("journal summaries to write", { count });
  };
  summarizeRest();
  deps.points?.extra.onChange(() => {
    summarizeRest();
    changes.add(EXTRA);
  });

  handle(routes.uploadJournal, ({ body }) => {
    const ctx = journalDeps();
    if (!ctx) throw new Error("This server has no data folder");
    return uploadJournal(ctx, body);
  });

  handle(routes.writeJournal, ({ body }) => writeJournal(summaryDeps, body, now()));

  handle(routes.listJournal, () => ({ entries: listJournal(db) }));

  handle(routes.journalWeek, ({ query }) => journalWeek(summaryDeps, query.start, now()));

  handle(routes.updateJournal, ({ c, params, body }) => {
    const result = updateJournal(summaryDeps, params.id, body);
    if (result.kind === "missing") return fail(c, 404, "not_found", "No such entry");
    if (result.kind === "busy") return fail(c, 409, "transcribing", "It's still being transcribed");
    return result.entry;
  });

  handle(routes.retranscribeJournal, ({ c, params }) => {
    const ctx = journalDeps();
    if (!ctx?.transcribe) {
      return fail(c, 409, "not_configured", "Voice isn't set up on the server");
    }
    const result = retranscribeJournal(ctx, params.id);
    if (result.kind === "missing") return fail(c, 404, "not_found", "No such entry");
    if (result.kind === "typed")
      return fail(c, 409, "typed", "It was typed, so there's no recording");
    if (result.kind === "busy") return fail(c, 409, "transcribing", "It's still being transcribed");
    return result.entry;
  });

  handle(routes.deleteJournal, ({ c, params }) => {
    if (!deleteJournal(db, deps.dataDir ?? "", params.id)) {
      return fail(c, 404, "not_found", "No such entry");
    }
    return { deleted: true as const };
  });

  handle(routes.updateAudio, ({ c, body, params }) => {
    return updateAudio(db, params.id, body) ?? fail(c, 404, "not_found", "No such clip");
  });

  handle(routes.listCheckinNotes, () => ({ notes: listCheckinNotes(db) }));

  handle(routes.getAudio, async ({ c, params, query }) => {
    const file = deps.dataDir ? audioFile(db, deps.dataDir, params.id) : null;
    if (!file) return fail(c, 404, "not_found", "No such clip");
    let ogg: Buffer | null = null;
    const convert = toOgg();
    if (query.format === "ogg" && file.mediaType !== OGG && convert) {
      try {
        ogg = await convert(file.path);
      } catch (err) {
        // It still plays as it is.
        log.warn("audio not converted to Ogg", { id: params.id, ...errorFields(err) });
      }
    }
    return new Response(ogg ?? (await readFile(file.path)), {
      headers: {
        "Content-Type": ogg ? OGG : file.mediaType,
        "Cache-Control": "private, no-store",
      },
    });
  });

  handle(routes.deleteAudio, ({ c, params }) => {
    if (!deleteAudio(db, deps.dataDir ?? "", params.id)) {
      return fail(c, 404, "not_found", "No such clip");
    }
    return { deleted: true as const };
  });

  handle(routes.history, ({ query }) => buildHistory(db, now(), query.days, query.to));

  handle(routes.confirmCapture, async ({ c, body, params }) => {
    const ctx = captureDeps();
    if (!ctx) return fail(c, 409, "not_configured", "Capture isn't set up");
    const result = await confirmCapture(ctx, params.id, body.items, c.get("device").id);
    switch (result.kind) {
      case "ok":
        return result.capture;
      case "discarded":
        return fail(c, 409, "discarded", "That capture was discarded");
      case "calendar_not_connected":
        return fail(c, 409, "calendar_not_connected", "Calendar isn't connected");
      case "calendar_failed":
        // Trying again doesn't help here: only signing in does.
        return writeFailure(result.error) === "reconnect"
          ? fail(c, 409, "calendar_reauth", "Calendar needs to be reconnected in Settings")
          : fail(c, 502, "calendar_failed", "Couldn't reach Google Calendar");
    }
  });

  handle(routes.discardCapture, ({ c, params }) => {
    const result = discardCapture(db, params.id, now());
    if (result.kind === "not_found") return fail(c, 404, "not_found", "No such capture");
    if (result.kind === "confirmed") return fail(c, 409, "confirmed", "That capture was saved");
    return result.capture;
  });

  handle(routes.listGames, () => ({ games: listGames(db) }));

  handle(routes.putGame, ({ body, params }) => upsertGame(db, params.id, body, now()));

  handle(routes.putGameSession, ({ c, body, params }) => {
    if (!gameExists(db, body.game_id)) return fail(c, 404, "not_found", "No such game");
    return putSession(db, params.id, body);
  });

  handle(routes.worthIt, ({ c, body, params }) => {
    const session = setWorthIt(db, params.id, body.worth_it);
    return session ?? fail(c, 404, "not_found", "No such session");
  });

  handle(routes.putScreenTime, ({ body, params }) => putScreenTime(db, params.date, body));
  handle(routes.putPhoneScreenTime, ({ body, params }) =>
    putPhoneScreenTime(db, params.date, body),
  );

  handle(routes.putBreak, ({ body, params }) => putBreak(db, params.id, body));

  handle(routes.alerts, () => ({
    alerts: computeAlerts(db, {
      backups: deps.backups?.forAlerts() ?? { configured: false, remind: true, since: null },
      offsite: deps.backups?.offsite(),
      googleRefusedSince: google.notAcceptedSince,
      now: now(),
    }),
  }));

  handle(routes.releaseCheckin, ({ c, params }) => {
    const result = releaseCheckin(db, params.id, c.get("device").id, now());
    if (result.kind === "not_found") return fail(c, 404, "not_found", "No such check-in");
    if (result.kind === "not_holder") {
      return fail(c, 409, "not_holder", "Another device has this check-in");
    }
    return toCheckinPayload(result.row);
  });

  if (deps.webDir) servePages(app, deps.webDir);

  return app;
}
