import { createHash, randomBytes } from "node:crypto";
import { and, eq, notInArray } from "drizzle-orm";
import type { CalendarEvent, CalendarStatus, EventChanges, EventTime } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { calendarCache, calendarSources, googleAccount } from "./db/schema.ts";
import type { GoogleClient } from "./google-client.ts";
import { errorFields, type Logger } from "./log.ts";
import { getWorkMarks, isWork } from "./settings.ts";
import { toEvent, type EventRow } from "./tasks.ts";

/** Google Calendar (SPEC §4.10): OAuth with a loopback redirect, then polling with syncToken. */

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const API = "https://www.googleapis.com/calendar/v3";

/** Read for listing calendars and events; events for writing them in M3. A sign-in needs both. */
export const SCOPES = [
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/calendar.events",
];

export const SYNC_INTERVAL_MS = 5 * 60 * 1000;
/** A full sync starts this far back, so the week view and late events are covered. */
const FULL_SYNC_LOOKBACK_MS = 7 * 24 * 3600_000;
const STATE_TTL_MS = 10 * 60 * 1000;
/** How long the apps are told why a sign-in didn't work. Later nobody remembers trying. */
const PROBLEM_TTL_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_PAGES = 50;

export const CALLBACK_PATH = "/oauth/google";

export type GoogleDeps = {
  db: Db;
  log: Logger;
  /** Calendar is off without it. */
  client: GoogleClient | undefined;
  /** The client was entered in Settings: it's the person's to change. */
  clientEntered?: boolean;
  /** Keeps one that's entered now. Without it, none can be. */
  saveClient?: (client: { clientId: string; clientSecret: string }) => GoogleClient;
  /** Where Google sends the browser back: this server on 127.0.0.1. */
  redirectUri: string;
  fetch?: typeof fetch;
  now?: () => Date;
};

/** Google refused the refresh token: the user has to connect again. */
export class ReauthNeeded extends Error {}

export class GoogleHttpError extends Error {
  readonly status: number;
  /** Google's own word for it, such as `rateLimitExceeded`. */
  readonly reason: string | undefined;
  constructor(status: number, message: string, reason?: string) {
    super(message);
    this.status = status;
    this.reason = reason;
  }
}

/** The event is no longer on the calendar: deleted, here or in Google. */
export class EventGone extends Error {}

/** The event isn't at the time the change was made from. */
export class TimeChanged extends Error {}

/** 403s about Google's limits, not about the event or the sign-in. */
const NOT_NOW = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"]);

/**
 * Google doesn't accept Cairn itself: its client is gone or refused (from the token endpoint), or
 * its project may not use the Calendar API. Nobody can fix that by signing in again.
 */
const NOT_ACCEPTED = new Set([
  "invalid_client",
  "unauthorized_client",
  "deleted_client",
  "disabled_client",
  "accessNotConfigured",
]);

/**
 * What a failed write to Google means: worth another try later, needs connecting again, or refused
 * for good. A phone keeps the first two in its queue, so what can't work has to be told apart.
 */
export function writeFailure(err: unknown): "later" | "reconnect" | "refused" {
  if (err instanceof ReauthNeeded) return "reconnect";
  if (!(err instanceof GoogleHttpError)) return "later";
  const { status, reason } = err;
  // Before the status: some of these are 401s.
  if (reason !== undefined && NOT_ACCEPTED.has(reason)) return "later";
  if (status === 401) return "reconnect";
  if (status === 403) {
    if (reason === undefined || reason === "insufficientPermissions") return "reconnect";
    return NOT_NOW.has(reason) ? "later" : "refused";
  }
  return status >= 400 && status < 500 && status !== 408 && status !== 429 ? "refused" : "later";
}

type TokenResponse = {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
};

type SignInProblem = NonNullable<CalendarStatus["sign_in_problem"]>;

type GoogleEvent = {
  id?: string;
  status?: string;
  summary?: string;
  htmlLink?: string;
  recurringEventId?: string;
  organizer?: { self?: boolean };
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; resource?: boolean; responseStatus?: string }[];
};

/** Calendars Cairn can add events to. */
export const isWritable = (accessRole: string) => accessRole === "owner" || accessRole === "writer";

/** An event to create: `date` for all-day (end exclusive), `dateTime` with an offset otherwise. */
export type NewEvent = {
  title: string;
  description: string | null;
  start: { date: string } | { dateTime: string; timeZone: string };
  end: { date: string } | { dateTime: string; timeZone: string };
};

type GoogleErrorBody = { error?: { errors?: { reason?: string }[] } };

type EventsPage = { items?: GoogleEvent[]; nextPageToken?: string; nextSyncToken?: string };

type CalendarListPage = {
  items?: {
    id?: string;
    summary?: string;
    summaryOverride?: string;
    primary?: boolean;
    /** `freeBusyReader` means events come without titles or details. */
    accessRole?: string;
  }[];
  nextPageToken?: string;
};

/** Google's start and end for an event's time: dates for all day, instants in the user's zone. */
export function googleTimes(time: EventTime, timeZone: string) {
  return time.all_day
    ? { start: { date: time.start }, end: { date: time.end } }
    : {
        start: { dateTime: new Date(time.start).toISOString(), timeZone },
        end: { dateTime: new Date(time.end).toISOString(), timeZone },
      };
}

/**
 * The same for an event that has a time already. Google merges a change into what's there, so an
 * all-day event that gets times has its dates cleared, and the other way round.
 */
function changedTimes(time: EventTime, wasAllDay: boolean, timeZone: string) {
  const { start, end } = googleTimes(time, timeZone);
  if (time.all_day === wasAllDay) return { start, end };
  const old = time.all_day ? { dateTime: null, timeZone: null } : { date: null };
  return { start: { ...old, ...start }, end: { ...old, ...end } };
}

const sameTime = (a: EventTime, b: EventTime) =>
  a.all_day === b.all_day &&
  Date.parse(a.start) === Date.parse(b.start) &&
  Date.parse(a.end) === Date.parse(b.end);

/**
 * Google's id for an event Cairn makes, from Cairn's own id for it. Google refuses an id it already
 * has, which is how a retry finds the event instead of making a second one. (Its ids are a–v and
 * 0–9; hex fits.) The phone works it out too, to change an event it hasn't sent yet: keep it the same.
 */
export const madeEventId = (id: string) => createHash("sha256").update(id).digest("hex");

const newEventBody = (event: NewEvent) => ({
  summary: event.title,
  ...(event.description ? { description: event.description } : {}),
  start: event.start,
  end: event.end,
});

const base64url = (buf: Buffer) => buf.toString("base64url");

/**
 * The cache row for an event, or null if it should not be shown (cancelled, declined). Events of
 * a free/busy-only calendar have no title: they're stored as "Busy". Editable in Cairn (SPEC 4.3):
 * on a calendar you can write to, organized by you, with no other guests (moving a meeting is
 * left to Google Calendar, which asks about the guests).
 */
export function toCacheRow(calendarId: string, e: GoogleEvent, at: string, accessRole = "owner") {
  const busyOnly = accessRole === "freeBusyReader";
  if (!e.id || e.status === "cancelled") return null;
  if (e.attendees?.some((a) => a.self && a.responseStatus === "declined")) return null;
  const allDay = Boolean(e.start?.date);
  const start = allDay ? e.start?.date : e.start?.dateTime;
  const end = allDay ? e.end?.date : e.end?.dateTime;
  if (!start || !end) return null;
  return {
    googleEventId: e.id,
    calendarId,
    title: busyOnly ? "Busy" : e.summary?.trim() || "(No title)",
    start: allDay ? start : new Date(start).toISOString(),
    end: allDay ? end : new Date(end).toISOString(),
    allDay,
    busyOnly,
    htmlLink: e.htmlLink ?? null,
    editable:
      isWritable(accessRole) &&
      e.organizer?.self !== false &&
      !(e.attendees ?? []).some((a) => !a.self && !a.resource),
    recurring: Boolean(e.recurringEventId),
    updatedAt: at,
  };
}

export class GoogleCalendar {
  private readonly deps: GoogleDeps;
  private readonly fetch: typeof fetch;
  private readonly now: () => Date;
  private client: GoogleClient | undefined;
  private clientEntered: boolean;
  /** Sign-ins in progress: state → PKCE verifier. Only this process can finish them. */
  private readonly pending = new Map<
    string,
    { verifier: string; redirectUri: string; expiresAt: number }
  >();
  /** The state of the last one started. What becomes of an older one isn't what's waited for. */
  private newest: string | null = null;
  private problem: { why: SignInProblem; until: number } | null = null;
  /** Since when Google hasn't accepted Cairn itself (NOT_ACCEPTED); null once a call works. */
  private refusedSince: string | null = null;
  private access: { token: string; expiresAt: number } | null = null;
  private syncing: Promise<void> | null = null;
  private lastSyncStart = 0;

  constructor(deps: GoogleDeps) {
    this.deps = deps;
    this.fetch = deps.fetch ?? fetch;
    this.now = deps.now ?? (() => new Date());
    this.client = deps.client;
    this.clientEntered = deps.clientEntered ?? false;
  }

  get configured(): boolean {
    return this.client !== undefined;
  }

  /**
   * Signs in with this client from now on. False if it isn't the person's to change, or if a
   * calendar is connected: its sign-in is only good with the client it was made with.
   */
  enterClient(entered: { clientId: string; clientSecret: string }): boolean {
    const { saveClient } = this.deps;
    const account = this.account();
    if (!saveClient) return false;
    // Without a client there can still be a sign-in, from a backup of another PC. It works again if
    // this is the client it was made with.
    if (this.configured && (!this.clientEntered || (account && !account.needsReauthAt))) {
      return false;
    }
    this.client = saveClient(entered);
    this.clientEntered = true;
    // One that was started with the old client can't end well.
    this.pending.clear();
    this.newest = null;
    this.problem = null;
    this.refusedSince = null;
    this.access = null;
    return true;
  }

  /** There can be events. An expired sign-in still counts: signing in again brings them back. */
  get connected(): boolean {
    return this.configured && this.account() !== undefined;
  }

  /** For GET /api/alerts. Without a calendar connected there's nothing that isn't up to date. */
  get notAcceptedSince(): string | null {
    return this.connected ? this.refusedSince : null;
  }

  private account() {
    return this.deps.db.select().from(googleAccount).where(eq(googleAccount.id, 1)).get();
  }

  status(): CalendarStatus {
    const account = this.account();
    const marks = getWorkMarks(this.deps.db);
    const calendars = this.deps.db
      .select()
      .from(calendarSources)
      .all()
      .map((c) => ({
        id: c.calendarId,
        name: c.name,
        primary: c.isPrimary,
        busy_only: c.accessRole === "freeBusyReader",
        writable: isWritable(c.accessRole),
        selected: c.selected,
        work: isWork(marks, c.calendarId, c.accessRole === "freeBusyReader"),
      }))
      .toSorted((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name));
    return {
      configured: this.configured,
      client_entered: this.clientEntered,
      connected: this.connected,
      needs_reauth: Boolean(account?.needsReauthAt),
      ...(this.problem && this.now().getTime() < this.problem.until
        ? { sign_in_problem: this.problem.why }
        : {}),
      last_synced_at: account?.lastSyncedAt ?? null,
      calendars: account ? calendars : [],
    };
  }

  /**
   * Starts a sign-in: the URL to open in a browser on this machine. Or on a PC where the app waits
   * for Google's answer, at a port of its own, and passes it on.
   */
  authUrl(port?: number): string {
    const at = this.now().getTime();
    for (const [key, value] of this.pending) if (value.expiresAt < at) this.pending.delete(key);
    const state = base64url(randomBytes(24));
    const verifier = base64url(randomBytes(48));
    const redirectUri =
      port === undefined ? this.deps.redirectUri : `http://127.0.0.1:${port}${CALLBACK_PATH}`;
    this.pending.set(state, { verifier, redirectUri, expiresAt: at + STATE_TTL_MS });
    this.newest = state;
    this.problem = null;
    const params = new URLSearchParams({
      client_id: this.client?.clientId ?? "",
      redirect_uri: redirectUri,
      response_type: "code",
      scope: SCOPES.join(" "),
      access_type: "offline",
      // Always ask, so Google sends a new refresh token even if one was issued before.
      prompt: "consent",
      include_granted_scopes: "true",
      state,
      code_challenge: base64url(createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
    });
    return `${AUTH_URL}?${params.toString()}`;
  }

  /**
   * Finishes a sign-in from Google's redirect. Returns plain text for the browser tab; never
   * throws for a bad request.
   */
  async handleCallback(query: Record<string, string>): Promise<{ ok: boolean; message: string }> {
    const state = query.state ?? "";
    const entry = this.pending.get(state);
    if (!entry || entry.expiresAt < this.now().getTime()) {
      return { ok: false, message: "This sign-in link has expired. Connect again in Cairn." };
    }
    this.pending.delete(state);
    const failed = (why: SignInProblem, message: string) => {
      if (state === this.newest)
        this.problem = { why, until: this.now().getTime() + PROBLEM_TTL_MS };
      return { ok: false, message };
    };
    const didntWork = () => failed("failed", "Google sign-in failed. Try again in Cairn.");
    if (query.error === "access_denied") {
      return failed("cancelled", "The sign-in was cancelled. You can close this tab.");
    }
    if (query.error || !query.code) {
      this.deps.log.error("google sign-in failed", { error: query.error?.slice(0, 100) });
      return didntWork();
    }

    let tokens: TokenResponse;
    try {
      tokens = await this.tokenRequest({
        grant_type: "authorization_code",
        code: query.code,
        code_verifier: entry.verifier,
        redirect_uri: entry.redirectUri,
      });
    } catch (err) {
      this.deps.log.error("google sign-in failed", errorFields(err));
      return didntWork();
    }
    const scope = tokens.scope ?? "";
    const granted = scope.split(" ");
    if (!SCOPES.every((needed) => granted.includes(needed))) {
      // Not ended at Google: that would end the sign-in that's stored too, if there is one.
      this.deps.log.warn("google sign-in without both permissions");
      return failed(
        "missing_permission",
        "Google needs both boxes ticked. Connect again in Cairn.",
      );
    }
    if (!tokens.refresh_token) {
      this.deps.log.error("google sign-in failed", { error: "no refresh token" });
      return didntWork();
    }

    const at = this.now().toISOString();
    const db = this.deps.db;
    db.insert(googleAccount)
      .values({ id: 1, refreshToken: tokens.refresh_token, scope, connectedAt: at })
      .onConflictDoUpdate({
        target: googleAccount.id,
        set: { refreshToken: tokens.refresh_token, scope, connectedAt: at, needsReauthAt: null },
      })
      .run();
    if (tokens.access_token) {
      this.access = {
        token: tokens.access_token,
        expiresAt: this.now().getTime() + (tokens.expires_in ?? 3600) * 1000,
      };
    }
    this.problem = null;
    this.deps.log.info("google calendar connected");

    try {
      await this.refreshCalendarList();
      await this.syncNow();
    } catch (err) {
      this.deps.log.error("first calendar sync failed", errorFields(err));
    }
    return { ok: true, message: "Google Calendar is connected. You can close this tab." };
  }

  /**
   * Ends the sign-in at Google (best effort), unless the client says not to, and forgets the
   * account and its events.
   */
  async disconnect(): Promise<void> {
    const account = this.account();
    if (account && this.client?.revoke !== false) {
      try {
        await this.fetch(REVOKE_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ token: account.refreshToken }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        this.deps.log.warn("google revoke failed", errorFields(err));
      }
    }
    const db = this.deps.db;
    db.transaction((tx) => {
      tx.delete(calendarCache).run();
      tx.delete(calendarSources).run();
      tx.delete(googleAccount).run();
    });
    this.access = null;
    this.refusedSince = null;
    this.deps.log.info("google calendar disconnected");
  }

  /**
   * Selects exactly these calendars. Unselected ones leave the cache. Newly selected ones sync in
   * the background: a first sync of a busy calendar can take a while, and the answer shouldn't wait.
   */
  setSelection(ids: string[]): void {
    const db = this.deps.db;
    db.transaction((tx) => {
      for (const source of tx.select().from(calendarSources).all()) {
        const selected = ids.includes(source.calendarId);
        if (selected === source.selected) continue;
        tx.update(calendarSources)
          .set({ selected, syncToken: null })
          .where(eq(calendarSources.calendarId, source.calendarId))
          .run();
        if (!selected) {
          tx.delete(calendarCache).where(eq(calendarCache.calendarId, source.calendarId)).run();
        }
      }
    });
    void this.syncNow();
  }

  /** The scheduler calls this every minute; it syncs every 5 minutes. */
  async tick(): Promise<void> {
    if (this.now().getTime() - this.lastSyncStart < SYNC_INTERVAL_MS) return;
    await this.syncNow();
  }

  /** Syncs now, or waits for a sync already running. Never throws. */
  syncNow(): Promise<void> {
    this.syncing ??= this.sync().finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  private async sync(): Promise<void> {
    this.lastSyncStart = this.now().getTime();
    const account = this.account();
    if (!this.configured || !account || account.needsReauthAt) return;
    try {
      // One cheap request; a calendar shared with you shows up in Settings within 5 min.
      await this.refreshCalendarList();
    } catch (err) {
      if (err instanceof ReauthNeeded) return;
      this.deps.log.warn("calendar list refresh failed", errorFields(err));
    }

    let failed = 0;
    for (const source of this.deps.db
      .select()
      .from(calendarSources)
      .where(eq(calendarSources.selected, true))
      .all()) {
      try {
        await this.syncCalendar(source.calendarId, source.syncToken, source.accessRole);
      } catch (err) {
        if (err instanceof ReauthNeeded) return;
        // One calendar failing (e.g. sharing removed) doesn't stop the others.
        failed++;
        this.deps.log.warn("calendar sync failed", {
          // Not its name: the main one's is often the person's email address.
          primary: source.isPrimary,
          access: source.accessRole,
          ...errorFields(err),
        });
      }
    }
    if (failed === 0) {
      this.deps.db
        .update(googleAccount)
        .set({ lastSyncedAt: this.now().toISOString() })
        .where(eq(googleAccount.id, 1))
        .run();
    }
  }

  private async refreshCalendarList(): Promise<void> {
    const items: NonNullable<CalendarListPage["items"]> = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ maxResults: "250" });
      if (pageToken) params.set("pageToken", pageToken);
      const body = (await this.api(
        `/users/me/calendarList?${params.toString()}`,
      )) as CalendarListPage;
      items.push(...(body.items ?? []));
      pageToken = body.nextPageToken;
      if (!pageToken) break;
    }

    const db = this.deps.db;
    db.transaction((tx) => {
      const firstTime = tx.select().from(calendarSources).all().length === 0;
      const ids: string[] = [];
      for (const item of items) {
        if (!item.id) continue;
        ids.push(item.id);
        const name = item.summaryOverride ?? item.summary ?? item.id;
        const isPrimary = item.primary === true;
        const accessRole = item.accessRole ?? "reader";
        tx.insert(calendarSources)
          // The primary calendar starts selected; others are opt-in.
          .values({
            calendarId: item.id,
            name,
            isPrimary,
            accessRole,
            selected: firstTime && isPrimary,
          })
          .onConflictDoUpdate({
            target: calendarSources.calendarId,
            set: { name, isPrimary, accessRole },
          })
          .run();
      }
      // An empty list is more likely a glitch than every calendar gone: keep what we have.
      if (ids.length === 0) return;
      // Calendars that went away take their events with them.
      const gone = tx
        .select({ id: calendarSources.calendarId })
        .from(calendarSources)
        .where(ids.length > 0 ? notInArray(calendarSources.calendarId, ids) : undefined)
        .all()
        .map((r) => r.id);
      for (const id of gone) {
        tx.delete(calendarCache).where(eq(calendarCache.calendarId, id)).run();
        tx.delete(calendarSources).where(eq(calendarSources.calendarId, id)).run();
      }
    });
  }

  private async syncCalendar(
    calendarId: string,
    syncToken: string | null,
    accessRole: string,
  ): Promise<void> {
    const at = this.now().toISOString();
    const full = syncToken === null;
    const seen: NonNullable<ReturnType<typeof toCacheRow>>[] = [];
    const removed: string[] = [];
    let pageToken: string | undefined;
    let nextSyncToken: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
      const params = new URLSearchParams({ singleEvents: "true", maxResults: "250" });
      if (syncToken) params.set("syncToken", syncToken);
      else {
        params.set("timeMin", new Date(this.now().getTime() - FULL_SYNC_LOOKBACK_MS).toISOString());
      }
      if (pageToken) params.set("pageToken", pageToken);
      let body: EventsPage;
      try {
        body = (await this.api(
          `/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`,
        )) as EventsPage;
      } catch (err) {
        if (err instanceof GoogleHttpError && err.status === 410 && syncToken) {
          // The sync token expired: start over with a full sync.
          this.setSyncToken(calendarId, null);
          return this.syncCalendar(calendarId, null, accessRole);
        }
        throw err;
      }
      for (const event of body.items ?? []) {
        const row = toCacheRow(calendarId, event, at, accessRole);
        if (row) seen.push(row);
        else if (event.id) removed.push(event.id);
      }
      pageToken = body.nextPageToken;
      nextSyncToken = body.nextSyncToken;
      if (!pageToken) break;
    }
    if (!nextSyncToken) throw new Error(`calendar sync of ${calendarId} didn't finish`);

    const db = this.deps.db;
    db.transaction((tx) => {
      // A full sync replaces the calendar's events; an incremental one applies changes.
      if (full) tx.delete(calendarCache).where(eq(calendarCache.calendarId, calendarId)).run();
      for (const id of removed) {
        tx.delete(calendarCache)
          .where(and(eq(calendarCache.calendarId, calendarId), eq(calendarCache.googleEventId, id)))
          .run();
      }
      for (const row of seen) {
        tx.insert(calendarCache)
          .values(row)
          .onConflictDoUpdate({
            target: [calendarCache.calendarId, calendarCache.googleEventId],
            set: row,
          })
          .run();
      }
      tx.update(calendarSources)
        .set({ syncToken: nextSyncToken })
        .where(eq(calendarSources.calendarId, calendarId))
        .run();
    });
  }

  private setSyncToken(calendarId: string, token: string | null) {
    this.deps.db
      .update(calendarSources)
      .set({ syncToken: token })
      .where(eq(calendarSources.calendarId, calendarId))
      .run();
  }

  private async tokenRequest(fields: Record<string, string>): Promise<TokenResponse> {
    const res = await this.fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: this.client?.clientId ?? "",
        client_secret: this.client?.clientSecret ?? "",
        ...fields,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as TokenResponse;
    if (!res.ok) {
      if (body.error === "invalid_grant") {
        // It looks at the client first, so that was fine.
        this.refusedSince = null;
        throw new ReauthNeeded("refresh token refused");
      }
      this.noteRefusal(body.error);
      const what = `token request failed: ${body.error ?? res.status}`;
      throw new GoogleHttpError(res.status, what, body.error);
    }
    // That Cairn is accepted takes a call to the calendar too: `api` says so.
    return body;
  }

  private noteRefusal(reason: string | undefined): void {
    if (reason === undefined || !NOT_ACCEPTED.has(reason) || this.refusedSince !== null) return;
    this.refusedSince = this.now().toISOString();
    this.deps.log.error("google doesn't accept cairn", { reason });
  }

  private async accessToken(): Promise<string> {
    if (this.access && this.access.expiresAt - 60_000 > this.now().getTime()) {
      return this.access.token;
    }
    const account = this.account();
    if (!account) throw new ReauthNeeded("not connected");
    try {
      const tokens = await this.tokenRequest({
        grant_type: "refresh_token",
        refresh_token: account.refreshToken,
      });
      if (!tokens.access_token) throw new Error("token response had no access_token");
      this.access = {
        token: tokens.access_token,
        expiresAt: this.now().getTime() + (tokens.expires_in ?? 3600) * 1000,
      };
      return tokens.access_token;
    } catch (err) {
      if (err instanceof ReauthNeeded) {
        // SPEC §4.10: never fail silently. GET /api/alerts reports it until the user reconnects.
        this.deps.db
          .update(googleAccount)
          .set({ needsReauthAt: this.now().toISOString() })
          .where(eq(googleAccount.id, 1))
          .run();
        this.access = null;
        this.deps.log.warn("google calendar needs re-auth");
      }
      throw err;
    }
  }

  /**
   * Creates an event (SPEC §4.10): on the primary calendar for capture, or the one given, and
   * caches it, so it shows before the next sync. With an `id`, calling again after a lost answer
   * gives the same event, with what's sent now, or as it is by now with `once`.
   */
  async createEvent(
    event: NewEvent,
    { id, calendarId, once }: { id?: string | undefined; calendarId?: string; once?: boolean } = {},
  ): Promise<{ calendarId: string; googleEventId: string; event: CalendarEvent | null }> {
    const source = calendarId
      ? this.source(calendarId)
      : this.deps.db
          .select()
          .from(calendarSources)
          .where(eq(calendarSources.isPrimary, true))
          .get();
    const target = source?.calendarId ?? calendarId ?? "primary";
    const googleId = id === undefined ? undefined : madeEventId(id);
    let created: GoogleEvent;
    try {
      created = (await this.api(`/calendars/${encodeURIComponent(target)}/events`, {
        method: "POST",
        body: { ...(googleId ? { id: googleId } : {}), ...newEventBody(event) },
      })) as GoogleEvent;
    } catch (err) {
      if (!googleId || !(err instanceof GoogleHttpError && err.status === 409)) throw err;
      created = once
        ? await this.readEvent(target, googleId)
        : await this.replaceEvent(target, googleId, event);
    }
    if (!created.id) throw new GoogleHttpError(502, "created event has no id");
    const row = source?.selected
      ? toCacheRow(target, created, this.now().toISOString(), source.accessRole)
      : null;
    if (row) this.cache(row);
    return { calendarId: target, googleEventId: created.id, event: row ? this.event(row) : null };
  }

  private event(row: EventRow): CalendarEvent {
    return toEvent(row, getWorkMarks(this.deps.db));
  }

  /** An event as Google has it now. Throws EventGone if it was deleted or moved away. */
  private async readEvent(calendarId: string, eventId: string): Promise<GoogleEvent> {
    const event = await this.eventApi(calendarId, eventId, { method: "GET" });
    // Google keeps deleted events, and leaves one behind where an event was moved from.
    if (event.status === "cancelled") throw new EventGone("event was deleted");
    return event;
  }

  /** A request about one event. Throws EventGone if Google doesn't have it. */
  private async eventApi(
    calendarId: string,
    eventId: string,
    init: Parameters<GoogleCalendar["api"]>[1],
    action = "",
  ): Promise<GoogleEvent> {
    try {
      return (await this.api(
        `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}${action}`,
        init,
      )) as GoogleEvent;
    } catch (err) {
      const gone = err instanceof GoogleHttpError && (err.status === 404 || err.status === 410);
      throw gone ? new EventGone("no such event") : err;
    }
  }

  /** Writes an event Cairn already made over again, whole. */
  private async replaceEvent(
    calendarId: string,
    eventId: string,
    event: NewEvent,
  ): Promise<GoogleEvent> {
    // Confirmed: if it was deleted in Google meanwhile, adding it again brings it back.
    const body = { ...newEventBody(event), status: "confirmed" };
    return this.eventApi(calendarId, eventId, { method: "PUT", body });
  }

  /** Where a Cairn-made or Cairn-changed event may go: a synced calendar you can write to. */
  writableSource(calendarId: string) {
    const source = this.source(calendarId);
    return source?.selected && isWritable(source.accessRole) ? source : null;
  }

  /**
   * An event as Cairn knows it. One that was moved meanwhile is found on its new calendar: what
   * Cairn may change has no guests, so it's on one calendar only.
   */
  cachedEvent(calendarId: string, eventId: string): EventRow | undefined {
    const rows = this.deps.db
      .select()
      .from(calendarCache)
      .where(eq(calendarCache.googleEventId, eventId))
      .all();
    return rows.find((r) => r.calendarId === calendarId) ?? rows.find((r) => r.editable);
  }

  /**
   * Changes an event's title, time or calendar, whichever are given. The caller checks the event is
   * editable and the target writable. Google is asked first where the cache, up to 5 minutes old,
   * isn't enough: before a move, which a try whose answer was lost may have made already, and to
   * change the time only if it's still the one that was seen.
   */
  async updateEvent(row: EventRow, changes: EventChanges, timeZone: string) {
    const { title, all_day, start, end, seen } = changes;
    const time =
      all_day === undefined || start === undefined || end === undefined
        ? null
        : { all_day, start, end };
    const target = changes.calendar_id ?? row.calendarId;
    let event = row;
    try {
      if (target !== event.calendarId || (time && seen)) event = await this.refresh(event, target);
      const now = { all_day: event.allDay, start: event.start, end: event.end };
      if (time && seen && !sameTime(now, seen) && !sameTime(now, time)) {
        throw new TimeChanged("the event's time was changed elsewhere");
      }
      if (target !== event.calendarId) {
        const move = `/move?destination=${encodeURIComponent(target)}`;
        const moved = await this.eventApi(
          event.calendarId,
          event.googleEventId,
          { method: "POST" },
          move,
        );
        // Known here before the rest is changed: if that fails, the next try doesn't move it again.
        event = this.recache(event, target, moved);
      }
      if (title !== undefined || time) {
        const body = {
          ...(title === undefined ? {} : { summary: title }),
          ...(time ? changedTimes(time, event.allDay, timeZone) : {}),
        };
        const changed = await this.eventApi(target, event.googleEventId, { method: "PATCH", body });
        event = this.recache(event, target, changed);
      }
    } catch (err) {
      if (err instanceof EventGone) this.forget(event);
      throw err;
    }
    return this.event(event);
  }

  /** The event as Google has it now, on its calendar or already on `target`, and caches that. */
  private async refresh(row: EventRow, target: string): Promise<EventRow> {
    for (const calendarId of new Set([row.calendarId, target])) {
      try {
        return this.recache(row, calendarId, await this.readEvent(calendarId, row.googleEventId));
      } catch (err) {
        if (!(err instanceof EventGone)) throw err;
      }
    }
    throw new EventGone("no such event");
  }

  /** Deletes an event (a repeating one's occurrence only). Already gone counts as deleted. */
  async deleteEvent(row: EventRow): Promise<void> {
    try {
      await this.eventApi(row.calendarId, row.googleEventId, { method: "DELETE" });
    } catch (err) {
      if (!(err instanceof EventGone)) throw err;
    }
    this.forget(row);
  }

  private source(calendarId: string) {
    return this.deps.db
      .select()
      .from(calendarSources)
      .where(eq(calendarSources.calendarId, calendarId))
      .get();
  }

  /** Puts an event, as Google just answered, in the cache in place of `old`. */
  private recache(old: EventRow, calendarId: string, event: GoogleEvent): EventRow {
    const accessRole = this.source(calendarId)?.accessRole ?? "owner";
    const row = toCacheRow(calendarId, event, this.now().toISOString(), accessRole);
    if (!row) throw new EventGone("event was deleted");
    this.deps.db.transaction(() => {
      this.forget(old);
      this.cache(row);
    });
    return row;
  }

  private forget({ calendarId, googleEventId }: EventRow): void {
    this.deps.db
      .delete(calendarCache)
      .where(
        and(
          eq(calendarCache.calendarId, calendarId),
          eq(calendarCache.googleEventId, googleEventId),
        ),
      )
      .run();
  }

  private cache(row: EventRow): void {
    this.deps.db
      .insert(calendarCache)
      .values(row)
      .onConflictDoUpdate({
        target: [calendarCache.calendarId, calendarCache.googleEventId],
        set: row,
      })
      .run();
  }

  private async api(
    pathAndQuery: string,
    init: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown } = {
      method: "GET",
    },
  ): Promise<unknown> {
    const token = await this.accessToken();
    const res = await this.fetch(`${API}${pathAndQuery}`, {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (res.status === 401) {
      // The access token was revoked or expired early: refresh once on the next call.
      this.access = null;
    }
    if (!res.ok) {
      const answer = (await res.json().catch(() => null)) as GoogleErrorBody | null;
      const reason = answer?.error?.errors?.[0]?.reason;
      this.noteRefusal(reason);
      const what = `calendar API ${res.status}${reason ? ` ${reason}` : ""}`;
      throw new GoogleHttpError(res.status, what, reason);
    }
    this.refusedSince = null;
    // DELETE answers 204 with no body.
    if (res.status === 204) return null;
    return res.json();
  }
}

/** For GET /api/alerts. */
export function calendarNeedsReauthSince(db: Db): string | null {
  const row = db
    .select({ at: googleAccount.needsReauthAt })
    .from(googleAccount)
    .where(eq(googleAccount.id, 1))
    .get();
  return row?.at ?? null;
}
