import { describe, expect, it } from "vitest";
import {
  AlertsResponse,
  CalendarConnectResponse,
  CalendarStatus,
  CAIRN_REFUSED,
  ChangesResponse,
  ErrorResponse,
  PairResponse,
  ServerInfo,
  ServerStatus,
  TodayResponse,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { GoogleCalendar, madeEventId, SCOPES, SYNC_INTERVAL_MS, toCacheRow } from "./google.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// 2027-01-11 10:00 EST. Logical day 2027-01-11 runs 10:00Z → 10:00Z next day.
const START = "2027-01-11T15:00:00.000Z";

type GoogleEvent = Record<string, unknown>;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

/** A change to a `start` or `end`, as Google takes it: merged in, null clears. */
function merged(old: unknown, change: unknown) {
  const next = { ...(old as Record<string, unknown>), ...(change as Record<string, unknown>) };
  return Object.fromEntries(Object.entries(next).filter(([, v]) => v !== null));
}

/** A tiny stand-in for Google's token and Calendar endpoints. */
function fakeGoogle() {
  const state = {
    refreshOk: true,
    /** What the person allows at the next sign-in. */
    scope: SCOPES.join(" "),
    /** The token endpoint refuses with this: something about Cairn itself, or an outage. */
    tokenError: null as { status: number; error: string } | null,
    /** The Calendar API refuses every call with this reason. */
    apiError: null as { status: number; reason: string } | null,
    calendars: [
      { id: "primary-cal", summary: "Me", primary: true },
      { id: "work-cal", summary: "Work" },
    ] as Record<string, unknown>[],
    /** Events per calendar; each sync token is "v<version>". */
    events: new Map<string, GoogleEvent[]>(),
    changes: new Map<string, GoogleEvent[]>(),
    expiredTokens: new Set<string>(),
    failing: new Set<string>(),
    requests: [] as string[],
    tokenRequests: [] as URLSearchParams[],
    /** Deleted and moved-away events, as "calendar/event": Google keeps them, cancelled. */
    cancelled: new Set<string>(),
    /** Event writes, as "METHOD path" and the body sent. */
    writes: [] as { call: string; body: Record<string, unknown> | null }[],
    /** Refuse event writes (an outage, a revoked scope), or only those whose call matches. */
    refuse: null as { status: number; reason?: string; only?: RegExp } | null,
    /** The next write is made, but its answer never arrives. */
    loseNextAnswer: false,
  };

  /** What Google does with a write to a calendar's events. */
  function write(
    method: string,
    cal: string,
    eventId: string | null,
    destination: string | null,
    body: Record<string, unknown> | null,
  ): Response {
    const list = state.events.get(cal) ?? [];
    if (method === "POST" && !eventId) {
      const id = typeof body?.["id"] === "string" ? body["id"] : `new${state.writes.length}`;
      if (list.some((e) => e["id"] === id) || state.cancelled.has(`${cal}/${id}`)) {
        return json({ error: { errors: [{ reason: "duplicate" }] } }, 409);
      }
      const htmlLink = `https://www.google.com/calendar/event?eid=${id}`;
      const created = { id, status: "confirmed", ...body, htmlLink };
      state.events.set(cal, [...list, created]);
      return json(created);
    }
    const found = list.find((e) => e["id"] === eventId);
    if (!found) return json({ error: { errors: [{ reason: "deleted" }] } }, 410);
    const others = list.filter((e) => e !== found);
    if (destination !== null) {
      state.events.set(cal, others);
      state.cancelled.add(`${cal}/${eventId}`);
      state.events.set(destination, [...(state.events.get(destination) ?? []), found]);
      return json(found);
    }
    if (method === "DELETE") {
      state.events.set(cal, others);
      state.cancelled.add(`${cal}/${eventId}`);
      return new Response(null, { status: 204 });
    }
    const changed =
      method === "PUT"
        ? { ...body, id: eventId, htmlLink: found["htmlLink"] }
        : {
            ...found,
            ...body,
            start: merged(found["start"], body?.["start"]),
            end: merged(found["end"], body?.["end"]),
          };
    const { start, end } = changed as { start: object; end: object };
    if ([start, end].some((t) => "date" in t === "dateTime" in t)) {
      return json({ error: { errors: [{ reason: "invalid" }] } }, 400);
    }
    state.events.set(
      cal,
      list.map((e) => (e === found ? changed : e)),
    );
    return json(changed);
  }

  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    state.requests.push(`${url.pathname}${url.search}`);
    if (url.href.startsWith("https://oauth2.googleapis.com/token")) {
      const form = new URLSearchParams(init?.body as URLSearchParams);
      state.tokenRequests.push(form);
      if (state.tokenError) {
        return json({ error: state.tokenError.error }, state.tokenError.status);
      }
      if (form.get("grant_type") === "authorization_code") {
        return json({
          access_token: "access-1",
          expires_in: 3600,
          refresh_token: "refresh-1",
          scope: state.scope,
        });
      }
      return state.refreshOk
        ? json({ access_token: "access-2", expires_in: 3600 })
        : json({ error: "invalid_grant" }, 400);
    }
    if (url.href.startsWith("https://oauth2.googleapis.com/revoke")) return json({});
    if (state.apiError) {
      const { status, reason } = state.apiError;
      return json({ error: { errors: [{ reason }] } }, status);
    }
    if (url.pathname.endsWith("/users/me/calendarList")) return json({ items: state.calendars });

    const method = init?.method ?? "GET";
    const [, calendar, eventId, move] =
      /\/calendars\/([^/]+)\/events(?:\/([^/]+))?(\/move)?$/.exec(url.pathname) ?? [];
    if (calendar && method !== "GET") {
      const body =
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null;
      const call = `${method} ${url.pathname}${url.search}`;
      state.writes.push({ call, body });
      if (state.refuse && (state.refuse.only ?? /./).test(call)) {
        const { status, reason } = state.refuse;
        return json({ error: reason ? { errors: [{ reason }] } : "nope" }, status);
      }
      const answer = write(
        method,
        decodeURIComponent(calendar),
        eventId ? decodeURIComponent(eventId) : null,
        move ? url.searchParams.get("destination") : null,
        body,
      );
      if (state.loseNextAnswer) {
        state.loseNextAnswer = false;
        throw new TypeError("socket hang up");
      }
      return answer;
    }
    if (calendar && eventId) {
      const [cal, id] = [decodeURIComponent(calendar), decodeURIComponent(eventId)];
      const found = state.events.get(cal)?.find((e) => e["id"] === id);
      if (found) return json(found);
      return state.cancelled.has(`${cal}/${id}`)
        ? json({ id, status: "cancelled" })
        : json({ error: { errors: [{ reason: "notFound" }] } }, 404);
    }

    const match = /\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if (match?.[1]) {
      const id = decodeURIComponent(match[1]);
      if (state.failing.has(id)) return json({ error: "forbidden" }, 403);
      const token = url.searchParams.get("syncToken");
      if (token && state.expiredTokens.has(token)) return json({ error: "gone" }, 410);
      if (token) {
        const changes = state.changes.get(id) ?? [];
        state.changes.set(id, []);
        return json({ items: changes, nextSyncToken: `${token}+` });
      }
      // A full sync, in two pages.
      const all = state.events.get(id) ?? [];
      if (url.searchParams.get("pageToken") === "p2") {
        return json({ items: all.slice(1), nextSyncToken: "v1" });
      }
      return json({ items: all.slice(0, 1), nextPageToken: "p2" });
    }
    return json({ error: "not found" }, 404);
  };
  return { state, fetch: fetchImpl };
}

const timed = (id: string, start: string, end: string, extra: GoogleEvent = {}) => ({
  id,
  status: "confirmed",
  summary: id,
  start: { dateTime: start },
  end: { dateTime: end },
  ...extra,
});

async function setup({
  revoke = true,
  client = true,
  entered = false,
  conn = testConnection(),
} = {}) {
  let current = new Date(START);
  const clock = {
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
  const g = fakeGoogle();
  const saved: unknown[] = [];
  const logged: { msg: string; fields: unknown }[] = [];
  const write = (msg: string, fields?: unknown) => logged.push({ msg, fields });
  const google = new GoogleCalendar({
    db: conn.db,
    log: { info: write, warn: write, error: write },
    client: client ? { clientId: "client-id", clientSecret: "client-secret", revoke } : undefined,
    clientEntered: entered,
    saveClient: (c) => {
      saved.push(c);
      return { ...c, revoke };
    },
    redirectUri: "http://127.0.0.1:4181/oauth/google",
    fetch: g.fetch,
    now: clock.now,
  });
  const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [], now: clock.now, google });
  const { code } = createPairingCode(conn.db, clock.now());
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "desktop", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, path: string, body?: unknown, remoteAddress = "127.0.0.1") =>
    app.request(
      path,
      {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      { incoming: { socket: { remoteAddress } } as never },
    );
  const status = async () =>
    CalendarStatus.parse(await (await call("GET", "/api/calendar")).json());
  const events = async () =>
    TodayResponse.parse(await (await call("GET", "/api/today")).json()).events.map((e) => e.id);

  const info = async () => ServerInfo.parse(await (await call("GET", "/api/server")).json());
  const calendarAlerts = async () =>
    AlertsResponse.parse(await (await call("GET", "/api/alerts")).json()).alerts.filter(
      (a) => a.id === "calendar_reauth",
    );

  /** Starts a sign-in, as a click on Connect does. */
  async function start() {
    const res = await call("POST", "/api/calendar/connect");
    return new URL(CalendarConnectResponse.parse(await res.json()).auth_url);
  }
  /** Google's redirect back from it: with a code, or with what went wrong. */
  const comeBack = (url: URL, answer = "code=code-1") =>
    app.request(`/oauth/google?${answer}&state=${url.searchParams.get("state")}`);
  /** Runs the whole sign-in. */
  async function connect() {
    const url = await start();
    return { url, back: await comeBack(url) };
  }
  return {
    conn,
    clock,
    g,
    google,
    logged,
    saved,
    app,
    call,
    status,
    events,
    info,
    calendarAlerts,
    start,
    comeBack,
    connect,
  };
}

describe("google calendar", () => {
  it("connects with PKCE, selects the primary calendar and syncs its events", async () => {
    const { g, connect, status, events } = await setup();
    g.state.events.set("primary-cal", [
      timed("lunch", "2027-01-11T12:00:00-05:00", "2027-01-11T13:00:00-05:00"),
      {
        id: "holiday",
        summary: "Holiday",
        start: { date: "2027-01-11" },
        end: { date: "2027-01-12" },
      },
    ]);
    g.state.events.set("work-cal", [
      timed("standup", "2027-01-11T14:00:00Z", "2027-01-11T14:15:00Z"),
    ]);

    const { url, back } = await connect();
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:4181/oauth/google");
    expect(back.status).toBe(200);
    expect(await back.text()).toContain("Google Calendar is connected.");
    expect(g.state.tokenRequests[0]?.get("code_verifier")).toMatch(/^[\w-]{43,}$/);

    const s = await status();
    expect(s).toMatchObject({ configured: true, connected: true, needs_reauth: false });
    expect(s.calendars.map((c) => [c.id, c.selected])).toEqual([
      ["primary-cal", true],
      ["work-cal", false],
    ]);
    expect(await events()).toEqual(["holiday", "lunch"]);
  });

  it("can send the browser to a PC's own port, and asks Google with the same one", async () => {
    const { call, comeBack, g } = await setup();
    const start = (port: string) => call("POST", `/api/calendar/connect?port=${port}`);
    const res = await start("53124");
    const url = new URL(CalendarConnectResponse.parse(await res.json()).auth_url);
    const there = "http://127.0.0.1:53124/oauth/google";
    expect(url.searchParams.get("redirect_uri")).toBe(there);
    expect((await comeBack(url)).status).toBe(200);
    expect(g.state.tokenRequests[0]?.get("redirect_uri")).toBe(there);
    for (const wrong of ["80", "65536", "x"]) expect((await start(wrong)).status).toBe(400);
  });

  it("takes a client that's entered in Settings, and signs in with it", async () => {
    const { call, status, info, connect, start, comeBack, saved, g, logged } = await setup({
      client: false,
    });
    expect(await status()).toMatchObject({ configured: false, client_entered: false });
    expect((await call("POST", "/api/calendar/connect")).status).toBe(409);

    const enter = (client_id: string, client_secret = "entered-secret") =>
      call("PUT", "/api/calendar/client", { client_id, client_secret });
    expect((await enter("not a client")).status).toBe(400);
    expect((await enter("typo.apps.googleusercontent.com")).status).toBe(200);
    expect((await info()).calendar_available).toBe(true);

    // Another one while a sign-in with the first is open: that one is over.
    const old = await start();
    const res = await enter("  entered.apps.googleusercontent.com ");
    expect(CalendarStatus.parse(await res.json())).toMatchObject({
      configured: true,
      client_entered: true,
    });
    expect(saved.at(-1)).toEqual({
      clientId: "entered.apps.googleusercontent.com",
      clientSecret: "entered-secret",
    });
    expect((await comeBack(old)).status).toBe(400);

    const { url } = await connect();
    expect(url.searchParams.get("client_id")).toBe("entered.apps.googleusercontent.com");
    expect(g.state.tokenRequests.at(-1)?.get("client_secret")).toBe("entered-secret");
    // The sign-in belongs to it, so now it stays.
    expect((await enter("other.apps.googleusercontent.com")).status).toBe(409);
    expect(JSON.stringify(logged)).not.toContain("entered-secret");
    await call("POST", "/api/calendar/disconnect");
    expect((await enter("other.apps.googleusercontent.com")).status).toBe(200);
  });

  it("takes one for a sign-in that came with a backup", async () => {
    const { conn, call, status, connect } = await setup();
    await connect();
    const other = await setup({ client: false, conn });
    expect(await other.status()).toMatchObject({ configured: false, connected: false });
    const body = { client_id: "client-id.apps.googleusercontent.com", client_secret: "y" };
    expect((await other.call("PUT", "/api/calendar/client", body)).status).toBe(200);
    expect(await other.status()).toMatchObject({ configured: true, connected: true });
    expect((await call("GET", "/api/calendar")).status).toBe(200);
    expect((await status()).connected).toBe(true);
  });

  it("keeps the client that the server came with", async () => {
    const { call, saved } = await setup();
    const body = { client_id: "x.apps.googleusercontent.com", client_secret: "y" };
    expect((await call("PUT", "/api/calendar/client", body)).status).toBe(409);
    // From another PC there's nothing to enter at all.
    expect((await call("PUT", "/api/calendar/client", body, "192.168.1.30")).status).toBe(403);
    expect(saved).toEqual([]);
  });

  it("refuses a callback with an unknown or reused state", async () => {
    const { app, connect } = await setup();
    expect((await app.request("/oauth/google?code=x&state=forged")).status).toBe(400);
    const { url } = await connect();
    const again = await app.request(
      `/oauth/google?code=code-1&state=${url.searchParams.get("state")}`,
    );
    expect(again.status).toBe(400);
  });

  it("applies incremental changes every 5 minutes, and starts over when the sync token expires", async () => {
    const { g, google, clock, connect, events } = await setup();
    g.state.events.set("primary-cal", [
      timed("a", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
      timed("b", "2027-01-11T19:00:00Z", "2027-01-11T20:00:00Z"),
    ]);
    await connect();
    expect(await events()).toEqual(["a", "b"]);

    g.state.changes.set("primary-cal", [
      { id: "a", status: "cancelled" },
      timed("c", "2027-01-11T21:00:00Z", "2027-01-11T22:00:00Z"),
      timed("b", "2027-01-11T19:00:00Z", "2027-01-11T20:00:00Z", {
        attendees: [{ self: true, responseStatus: "declined" }],
      }),
    ]);
    await google.tick();
    expect(await events()).toEqual(["a", "b"]); // too soon
    clock.advance(SYNC_INTERVAL_MS);
    await google.tick();
    expect(await events()).toEqual(["c"]);
    expect(g.state.requests.some((r) => r.includes("syncToken=v1"))).toBe(true);

    g.state.expiredTokens.add("v1+");
    g.state.events.set("primary-cal", [timed("d", "2027-01-11T16:00:00Z", "2027-01-11T16:30:00Z")]);
    clock.advance(SYNC_INTERVAL_MS);
    await google.tick();
    expect(await events()).toEqual(["d"]);
  });

  it("raises one alert when Google refuses the refresh token, and stops calling", async () => {
    const { g, google, clock, connect, call, status } = await setup();
    await connect();
    g.state.refreshOk = false;
    clock.advance(2 * 3600_000); // the access token has expired
    await google.tick();

    expect((await status()).needs_reauth).toBe(true);
    const alerts = AlertsResponse.parse(await (await call("GET", "/api/alerts")).json()).alerts;
    expect(alerts.filter((a) => a.id === "calendar_reauth")).toEqual([
      {
        id: "calendar_reauth",
        message: "Calendar sync needs re-auth. Reconnect in Settings on the PC.",
        since: "2027-01-11T17:00:00.000Z",
      },
    ]);

    const before = g.state.requests.length;
    clock.advance(SYNC_INTERVAL_MS);
    await google.tick();
    expect(g.state.requests.length).toBe(before);

    // Connecting again clears it.
    await connect();
    expect((await status()).needs_reauth).toBe(false);
  });

  it("shows a free/busy calendar as Busy, picks up new calendars, and survives one failing", async () => {
    const { g, google, logged, clock, call, connect, status } = await setup();
    g.state.events.set("primary-cal", [
      timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
    ]);
    g.state.events.set("work-cal", [timed("work", "2027-01-11T18:00:00Z", "2027-01-11T19:00:00Z")]);
    await connect();

    // Work shares its calendar as free/busy only; it appears on the next sync.
    g.state.calendars.push({
      id: "busy-cal",
      summary: "Work (busy)",
      accessRole: "freeBusyReader",
    });
    g.state.events.set("busy-cal", [
      {
        id: "mtg",
        start: { dateTime: "2027-01-11T20:00:00Z" },
        end: { dateTime: "2027-01-11T21:00:00Z" },
      },
    ]);
    clock.advance(SYNC_INTERVAL_MS);
    await google.tick();
    const busy = (await status()).calendars.find((c) => c.id === "busy-cal");
    expect(busy).toMatchObject({ busy_only: true, selected: false });

    g.state.failing.add("work-cal");
    await call("PUT", "/api/calendar/selection", {
      calendar_ids: ["primary-cal", "work-cal", "busy-cal"],
    });
    await google.syncNow();
    const day = TodayResponse.parse(await (await call("GET", "/api/today")).json());
    expect(day.events.map((e) => [e.title, e.busy_only])).toEqual([
      ["mine", false],
      ["Busy", true],
    ]);
    // A calendar failed, so this sync doesn't count as complete.
    expect((await status()).last_synced_at).toBe("2027-01-11T15:05:00.000Z");
    // The log says so without naming the calendar.
    const failure = logged.find((l) => l.msg === "calendar sync failed");
    expect(failure?.fields).toMatchObject({ primary: false, access: "reader" });
    expect(JSON.stringify(logged)).not.toMatch(/Work|work-cal|primary-cal/);
  });

  it("changes the selection and disconnects", async () => {
    const { g, google, call, connect, events, status } = await setup();
    g.state.events.set("primary-cal", [
      timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
    ]);
    g.state.events.set("work-cal", [timed("work", "2027-01-11T18:00:00Z", "2027-01-11T19:00:00Z")]);
    await connect();

    const res = await call("PUT", "/api/calendar/selection", { calendar_ids: ["work-cal"] });
    expect(CalendarStatus.parse(await res.json()).calendars.map((c) => c.selected)).toEqual([
      false,
      true,
    ]);
    await google.syncNow();
    expect(await events()).toEqual(["work"]);

    await call("POST", "/api/calendar/disconnect");
    expect(await status()).toMatchObject({ connected: false, calendars: [] });
    expect(await events()).toEqual([]);
    expect(g.state.requests.some((r) => r.startsWith("/revoke"))).toBe(true);
  });

  it("marks calendars as work: the busy-only ones, until that's changed", async () => {
    const { g, google, call, connect, status } = await setup();
    g.state.calendars.push({ id: "busy-cal", summary: "Office", accessRole: "freeBusyReader" });
    const at = ["2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"] as const;
    for (const id of ["primary-cal", "work-cal", "busy-cal"]) {
      g.state.events.set(id, [timed(`on-${id}`, ...at)]);
    }
    await connect();
    const mark = (id: string, changes: object) =>
      call("PATCH", `/api/calendar/calendars/${encodeURIComponent(id)}`, changes);
    const marks = async () => (await status()).calendars.map((c) => [c.id, c.selected, c.work]);
    expect(await marks()).toEqual([
      ["primary-cal", true, false],
      ["busy-cal", false, true],
      ["work-cal", false, false],
    ]);

    // Each change leaves the others alone.
    await mark("busy-cal", { selected: true });
    await mark("work-cal", { selected: true });
    const res = await mark("work-cal", { work: true });
    expect(CalendarStatus.parse(await res.json()).calendars.map((c) => c.work)).toEqual([
      false,
      true,
      true,
    ]);
    await mark("busy-cal", { work: false });
    expect(await marks()).toEqual([
      ["primary-cal", true, false],
      ["busy-cal", true, false],
      ["work-cal", true, true],
    ]);
    await google.syncNow();
    const events = await today(call);
    expect(Object.fromEntries(events.map((e) => [e.calendar_id, e.work]))).toEqual({
      "primary-cal": false,
      "busy-cal": false,
      "work-cal": true,
    });

    await mark("work-cal", { selected: false });
    expect((await today(call)).map((e) => e.calendar_id)).not.toContain("work-cal");
    expect((await mark("other-cal", { work: true })).status).toBe(404);
  });

  it("reports not set up without a client, and refuses to connect", async () => {
    const conn = testConnection();
    const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [] });
    const { code } = createPairingCode(conn.db, new Date());
    const paired = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "d", kind: "desktop" }),
    });
    const { token } = PairResponse.parse(await paired.json());
    const headers = { Authorization: `Bearer ${token}` };
    const s = CalendarStatus.parse(await (await app.request("/api/calendar", { headers })).json());
    expect(s).toMatchObject({ configured: false, connected: false });
    const res = await app.request("/api/calendar/connect", { method: "POST", headers });
    expect(res.status).toBe(409);
    const { error, message } = ErrorResponse.parse(await res.json());
    expect(error).toBe("not_configured");
    // Not the names of settings that whoever used the installer can't change.
    expect(message).toBe("Google Calendar isn't set up on this server");
  });
});

describe("connected, or only possible", () => {
  it("has events once one is connected, not when one could be", async () => {
    const { info, connect, call, clock, g, google } = await setup();
    const calendar = async () => {
      const { extras, calendar_available } = await info();
      return [calendar_available, extras.calendar];
    };
    const leaves = async () =>
      ServerStatus.parse(await (await call("GET", "/api/server/status")).json()).leaves.filter(
        (l) => l.id === "google_calendar",
      );
    expect(await calendar()).toEqual([true, false]);
    expect(await leaves()).toEqual([{ id: "google_calendar", on: false }]);
    await connect();
    expect(await calendar()).toEqual([true, true]);
    expect(await leaves()).toEqual([{ id: "google_calendar", on: true }]);

    // Expired, there still are events, and a message about it.
    g.state.refreshOk = false;
    clock.advance(2 * 3600_000);
    await google.tick();
    expect(await calendar()).toEqual([true, true]);

    await call("POST", "/api/calendar/disconnect");
    expect(await calendar()).toEqual([true, false]);
  });

  it("tells every device, the one that's connecting too, once the events are there", async () => {
    const { call, start, comeBack, events, g } = await setup();
    g.state.events.set("primary-cal", [
      timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
    ]);
    const wait = async (since: string) =>
      ChangesResponse.parse(await (await call("GET", `/api/changes?since=${since}`)).json());
    const url = await start();
    const { version } = await wait("");
    const waiting = wait(version);
    // Nothing comes of this one, so nothing changed.
    expect((await comeBack(new URL("https://x.example/?state=forged"))).status).toBe(400);
    expect((await comeBack(url)).status).toBe(200);
    const next = await waiting;
    expect(next.changed).toBe(true);
    // One change, not one for the forged one too.
    const [before, after] = [version, next.version].map((v) => Number(v.split(".")[1]));
    expect(after! - before!).toBe(1);
    expect(await events()).toEqual(["mine"]);
  });
});

describe("a sign-in that doesn't work", () => {
  const READ = SCOPES[0]!;

  it("needs both permissions: without the second, nothing is stored", async () => {
    const { g, info, status, connect, conn, calendarAlerts } = await setup();
    for (const scope of [READ, SCOPES[1]!, ""]) {
      g.state.scope = scope;
      // oxlint-disable-next-line no-await-in-loop -- one sign-in after another
      const { back } = await connect();
      expect(back.status).toBe(400);
      // oxlint-disable-next-line no-await-in-loop -- as above
      expect(await back.text()).toContain(
        "Google needs both boxes ticked. Connect again in Cairn.",
      );
    }
    expect(await status()).toMatchObject({
      connected: false,
      sign_in_problem: "missing_permission",
      calendars: [],
    });
    expect((await info()).extras.calendar).toBe(false);
    expect(conn.sqlite.prepare("SELECT count(*) AS n FROM google_account").get()).toEqual({ n: 0 });
    expect(await calendarAlerts()).toEqual([]);
    // Ending this one at Google would end any other the account has with the project.
    expect(g.state.requests.some((r) => r.startsWith("/revoke"))).toBe(false);

    g.state.scope = `openid ${SCOPES.join(" ")}`;
    expect((await connect()).back.status).toBe(200);
    const done = await status();
    expect([done.connected, done.sign_in_problem]).toEqual([true, undefined]);
  });

  it("leaves an earlier sign-in as it was", async () => {
    const { g, google, clock, status, events, connect, conn } = await setup();
    g.state.events.set("primary-cal", [
      timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
    ]);
    await connect();
    const stored = () => conn.sqlite.prepare("SELECT * FROM google_account").all();
    const before = stored();
    g.state.scope = READ;
    clock.advance(1000);
    expect((await connect()).back.status).toBe(400);
    expect(stored()).toEqual(before);
    expect(await status()).toMatchObject({ connected: true, needs_reauth: false });
    expect(await events()).toEqual(["mine"]);

    // One that had expired still has.
    g.state.refreshOk = false;
    clock.advance(2 * 3600_000);
    await google.tick();
    await connect();
    expect(await status()).toMatchObject({
      connected: true,
      needs_reauth: true,
      sign_in_problem: "missing_permission",
    });
  });

  it("says how the last one ended, for 10 minutes or until the next one starts", async () => {
    const { g, clock, status, start, comeBack, connect } = await setup();
    const problem = async () => (await status()).sign_in_problem;
    expect(await problem()).toBeUndefined();

    const cancelled = await comeBack(await start(), "error=access_denied");
    expect(await cancelled.text()).toContain("The sign-in was cancelled.");
    expect(await problem()).toBe("cancelled");
    await start();
    expect(await problem()).toBeUndefined();

    const other = await comeBack(await start(), "error=admin_policy_enforced");
    expect(await other.text()).toContain("Google sign-in failed. Try again in Cairn.");
    expect(await problem()).toBe("failed");
    await start();
    g.state.tokenError = { status: 503, error: "backend_error" };
    await connect();
    expect(await problem()).toBe("failed");
    clock.advance(10 * 60_000);
    expect(await problem()).toBeUndefined();
  });

  it("goes by the newest one when there are two", async () => {
    const { status, start, comeBack } = await setup();
    const first = await start();
    const second = await start();
    await comeBack(first, "error=access_denied");
    expect((await status()).sign_in_problem).toBeUndefined();
    await comeBack(second, "error=access_denied");
    expect((await status()).sign_in_problem).toBe("cancelled");

    // But one that worked did, whichever it is.
    const third = await start();
    await comeBack(await start(), "error=access_denied");
    expect((await comeBack(third)).status).toBe(200);
    const done = await status();
    expect([done.connected, done.sign_in_problem]).toEqual([true, undefined]);
  });
});

describe("Disconnect in Cairn Test", () => {
  it("forgets the sign-in without ending it at Google", async () => {
    const { g, call, connect, status, events } = await setup({ revoke: false });
    g.state.events.set("primary-cal", [
      timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
    ]);
    await connect();
    expect(await events()).toEqual(["mine"]);
    const before = g.state.requests.length;
    await call("POST", "/api/calendar/disconnect");
    expect(await status()).toMatchObject({ connected: false, calendars: [] });
    expect(await events()).toEqual([]);
    expect(g.state.requests).toHaveLength(before);
  });
});

describe("when Google doesn't accept Cairn itself", () => {
  const REFUSED = {
    id: "calendar_reauth",
    cause: CAIRN_REFUSED,
    message: "Google isn't accepting Cairn. Events aren't up to date.",
  };

  it.each(["invalid_client", "unauthorized_client", "deleted_client", "disabled_client"])(
    "says so for %s, from when it began until a call works",
    async (error) => {
      const { g, google, clock, connect, calendarAlerts, status } = await setup();
      await connect();
      g.state.tokenError = { status: 401, error };
      clock.advance(2 * 3600_000); // the access token has expired
      await google.tick();
      const alert = { ...REFUSED, since: "2027-01-11T17:00:00.000Z" };
      expect(await calendarAlerts()).toEqual([alert]);
      clock.advance(SYNC_INTERVAL_MS);
      await google.tick();
      expect(await calendarAlerts()).toEqual([alert]);
      // Signing in again wouldn't help, so it isn't asked for.
      expect((await status()).needs_reauth).toBe(false);

      g.state.tokenError = null;
      clock.advance(SYNC_INTERVAL_MS);
      await google.tick();
      expect(await calendarAlerts()).toEqual([]);
    },
  );

  it("says so when its project may not use the Calendar API, though the sign-in is fine", async () => {
    const { g, google, clock, connect, calendarAlerts } = await setup();
    await connect();
    g.state.apiError = { status: 403, reason: "accessNotConfigured" };
    clock.advance(2 * 3600_000);
    await google.tick();
    const [alert] = await calendarAlerts();
    expect(alert).toEqual({ ...REFUSED, since: "2027-01-11T17:00:00.000Z" });
    // A new access token isn't the call that works.
    clock.advance(2 * 3600_000);
    await google.tick();
    expect(await calendarAlerts()).toEqual([alert]);
    g.state.apiError = null;
    clock.advance(SYNC_INTERVAL_MS);
    await google.tick();
    expect(await calendarAlerts()).toEqual([]);
  });

  it("isn't an outage, a rate limit or an expired sign-in", async () => {
    const { g, google, clock, connect, calendarAlerts } = await setup();
    await connect();
    const after = async (what: Partial<typeof g.state>) => {
      Object.assign(g.state, { tokenError: null, apiError: null, ...what });
      clock.advance(2 * 3600_000);
      await google.tick();
      return calendarAlerts();
    };
    expect(await after({ tokenError: { status: 503, error: "backend_error" } })).toEqual([]);
    expect(await after({ apiError: { status: 403, reason: "rateLimitExceeded" } })).toEqual([]);
    expect(await after({ apiError: { status: 500, reason: "backendError" } })).toEqual([]);
    expect(await after({ tokenError: { status: 401, error: "invalid_client" } })).toHaveLength(1);
    const [alert] = await after({ refreshOk: false });
    expect(alert).not.toHaveProperty("cause");
    expect(alert?.message).toContain("needs re-auth");
  });

  it("is worth another try for a change, and isn't said without a calendar", async () => {
    const { g, clock, call, connect, calendarAlerts, status } = await setup();
    g.state.calendars = [{ id: "primary-cal", primary: true, accessRole: "owner" }];
    g.state.tokenError = { status: 401, error: "invalid_client" };
    await connect();
    expect((await status()).sign_in_problem).toBe("failed");
    expect(await calendarAlerts()).toEqual([]);

    g.state.tokenError = null;
    await connect();
    expect(await calendarAlerts()).toEqual([]);
    g.state.tokenError = { status: 401, error: "invalid_client" };
    clock.advance(2 * 3600_000);
    const event = {
      title: "Dinner",
      all_day: false,
      start: "2027-01-12T18:00:00.000Z",
      end: "2027-01-12T19:00:00.000Z",
      calendar_id: "primary-cal",
    };
    const res = await call("POST", "/api/events", event);
    expect([res.status, ErrorResponse.parse(await res.json()).error]).toEqual([
      502,
      "calendar_failed",
    ]);
    expect(await calendarAlerts()).toHaveLength(1);
    await call("POST", "/api/calendar/disconnect");
    expect(await calendarAlerts()).toEqual([]);
  });
});

describe("toCacheRow", () => {
  it("stores instants in UTC and all-day events as dates", () => {
    expect(
      toCacheRow("c", timed("x", "2027-01-11T12:00:00-05:00", "2027-01-11T13:00:00-05:00"), START),
    ).toMatchObject({ start: "2027-01-11T17:00:00.000Z", end: "2027-01-11T18:00:00.000Z" });
    expect(
      toCacheRow(
        "c",
        { id: "y", start: { date: "2027-01-11" }, end: { date: "2027-01-12" } },
        START,
      ),
    ).toMatchObject({ allDay: true, start: "2027-01-11", title: "(No title)" });
    expect(toCacheRow("c", { id: "z", status: "cancelled" }, START)).toBeNull();
  });
});

/** Connected, with the primary calendar owned and a work calendar you can only read. */
async function ready() {
  const t = await setup();
  t.g.state.calendars = [
    { id: "primary-cal", summary: "Me", primary: true, accessRole: "owner" },
    { id: "fam-cal", summary: "Family", accessRole: "writer" },
    { id: "work-cal", summary: "Work", accessRole: "reader" },
  ];
  t.g.state.events.set("primary-cal", [
    timed("mine", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z", { organizer: { self: true } }),
    timed("meeting", "2027-01-11T19:00:00Z", "2027-01-11T20:00:00Z", {
      organizer: { self: true },
      attendees: [{ self: true }, { email: "x@example.com" }],
    }),
    timed("weekly", "2027-01-11T21:00:00Z", "2027-01-11T22:00:00Z", {
      recurringEventId: "weekly-series",
    }),
  ]);
  t.g.state.events.set("work-cal", [
    timed("theirs", "2027-01-11T14:00:00Z", "2027-01-11T15:00:00Z"),
  ]);
  await t.connect();
  await t.call("PUT", "/api/calendar/selection", {
    calendar_ids: ["primary-cal", "fam-cal", "work-cal"],
  });
  await t.google.syncNow();
  return t;
}
const today = async (call: Awaited<ReturnType<typeof setup>>["call"]) =>
  TodayResponse.parse(await (await call("GET", "/api/today")).json()).events;

describe("events made and changed in Cairn", () => {
  it("marks what Cairn may change: yours, without other guests, on a calendar you can write", async () => {
    const { call, status } = await ready();
    const byId = Object.fromEntries((await today(call)).map((e) => [e.id, e]));
    expect(byId["mine"]).toMatchObject({ editable: true, recurring: false });
    expect(byId["meeting"]?.editable).toBe(false);
    expect(byId["weekly"]).toMatchObject({ editable: true, recurring: true });
    expect(byId["theirs"]?.editable).toBe(false);
    expect((await status()).calendars.map((c) => [c.id, c.writable])).toEqual([
      ["primary-cal", true],
      ["fam-cal", true],
      ["work-cal", false],
    ]);
  });

  it("creates an event on the chosen calendar and shows it at once", async () => {
    const { call, g } = await ready();
    const res = await call("POST", "/api/events", {
      calendar_id: "fam-cal",
      title: "Dinner",
      all_day: false,
      start: "2027-01-11T23:00:00.000Z",
      end: "2027-01-12T00:00:00.000Z",
    });
    expect(res.status).toBe(200);
    expect(g.state.writes.at(-1)).toMatchObject({
      call: "POST /calendar/v3/calendars/fam-cal/events",
      body: {
        summary: "Dinner",
        start: { dateTime: "2027-01-11T23:00:00.000Z", timeZone: "America/New_York" },
      },
    });
    expect((await today(call)).find((e) => e.title === "Dinner")).toMatchObject({
      calendar_id: "fam-cal",
      editable: true,
      html_link: expect.stringContaining("eid="),
    });
  });

  it("a new event sent again with the same id is the same event, with the latest changes", async () => {
    const { call, g } = await ready();
    const input = {
      id: "new-event-0001",
      calendar_id: "fam-cal",
      title: "Dinner",
      all_day: false,
      start: "2027-01-11T23:00:00.000Z",
      end: "2027-01-12T00:00:00.000Z",
    };
    const made = () =>
      (g.state.events.get("fam-cal") ?? []).filter((e) =>
        String(e["summary"]).startsWith("Dinner"),
      );
    g.state.loseNextAnswer = true;
    expect((await call("POST", "/api/events", input)).status).toBe(502);
    expect(made()).toHaveLength(1);

    const again = await call("POST", "/api/events", { ...input, title: "Dinner at 6" });
    expect(again.status).toBe(200);
    expect(made()).toMatchObject([{ summary: "Dinner at 6" }]);
    const shown = (await today(call)).filter((e) => e.title.startsWith("Dinner"));
    expect(shown).toMatchObject([{ title: "Dinner at 6", calendar_id: "fam-cal" }]);

    // Another id is another event, even with the same details.
    expect((await call("POST", "/api/events", { ...input, id: "new-event-0002" })).status).toBe(
      200,
    );
    expect(made()).toHaveLength(2);
    expect((await call("POST", "/api/events", { ...input, id: "no" })).status).toBe(400);
  });

  it("moves an event to a new time, and to another calendar", async () => {
    const { call, g } = await ready();
    const res = await call("PATCH", "/api/events/primary-cal/mine", {
      calendar_id: "fam-cal",
      title: "Mine, later",
      all_day: false,
      start: "2027-01-11T20:00:00.000Z",
      end: "2027-01-11T21:00:00.000Z",
    });
    expect(res.status).toBe(200);
    expect(g.state.writes.map((w) => w.call)).toEqual([
      "POST /calendar/v3/calendars/primary-cal/events/mine/move?destination=fam-cal",
      "PATCH /calendar/v3/calendars/fam-cal/events/mine",
    ]);
    const moved = (await today(call)).filter((e) => e.id === "mine");
    expect(moved).toMatchObject([
      { calendar_id: "fam-cal", title: "Mine, later", start: "2027-01-11T20:00:00.000Z" },
    ]);
  });

  it("changes one occurrence of a repeating event, but not its calendar", async () => {
    const { call, g } = await ready();
    const input = {
      calendar_id: "primary-cal",
      title: "Weekly",
      all_day: true,
      start: "2027-01-12",
      end: "2027-01-13",
    };
    expect((await call("PATCH", "/api/events/primary-cal/weekly", input)).status).toBe(200);
    expect(g.state.writes.at(-1)?.body).toMatchObject({
      start: { date: "2027-01-12" },
      end: { date: "2027-01-13" },
    });
    const other = await call("PATCH", "/api/events/primary-cal/weekly", {
      ...input,
      calendar_id: "fam-cal",
    });
    expect(other.status).toBe(409);
  });

  it("refuses events that aren't Cairn's to change", async () => {
    const { call, g } = await ready();
    const input = {
      calendar_id: "primary-cal",
      title: "x",
      all_day: false,
      start: "2027-01-11T20:00:00.000Z",
      end: "2027-01-11T21:00:00.000Z",
    };
    expect((await call("PATCH", "/api/events/primary-cal/meeting", input)).status).toBe(409);
    expect((await call("DELETE", "/api/events/work-cal/theirs")).status).toBe(409);
    expect((await call("POST", "/api/events", { ...input, calendar_id: "work-cal" })).status).toBe(
      404,
    );
    expect((await call("DELETE", "/api/events/primary-cal/nope")).status).toBe(404);
    expect(g.state.writes).toEqual([]);
  });

  it("deletes an event, and says when Google can't be reached or needs reconnecting", async () => {
    const { call, g } = await ready();
    g.state.refuse = { status: 503 };
    const down = await call("DELETE", "/api/events/primary-cal/mine");
    expect(down.status).toBe(502);
    expect(await down.json()).toMatchObject({ error: "calendar_failed" });
    expect((await today(call)).some((e) => e.id === "mine")).toBe(true);

    g.state.refuse = { status: 403 };
    expect(await (await call("DELETE", "/api/events/primary-cal/mine")).json()).toMatchObject({
      error: "calendar_reauth",
    });

    g.state.refuse = null;
    expect((await call("DELETE", "/api/events/primary-cal/mine")).status).toBe(200);
    expect((await today(call)).some((e) => e.id === "mine")).toBe(false);
  });
});

const at = (start: string, end: string) => ({ all_day: false, start, end });
/** Where `ready` puts "mine". */
const FIVE = at("2027-01-11T17:00:00.000Z", "2027-01-11T18:00:00.000Z");
const EIGHT = at("2027-01-11T20:00:00.000Z", "2027-01-11T21:00:00.000Z");
const NINE = at("2027-01-11T21:00:00.000Z", "2027-01-11T22:00:00.000Z");

const MINE = "/api/events/primary-cal/mine";
const mine = async (call: Parameters<typeof today>[0]) =>
  (await today(call)).filter((e) => e.id === "mine");
const error = async (res: Response) => ({
  status: res.status,
  error: ((await res.json()) as { error?: string }).error,
});
/** Moves "mine" in Google itself, which Cairn only learns with the next sync. */
function moveInGoogle({ state }: ReturnType<typeof fakeGoogle>, { start, end }: typeof FIVE) {
  const moved = { start: { dateTime: start }, end: { dateTime: end } };
  const list = state.events.get("primary-cal") ?? [];
  state.events.set(
    "primary-cal",
    list.map((e) => (e["id"] === "mine" ? { ...e, ...moved } : e)),
  );
}

describe("changes that arrive late, or twice", () => {
  it("changes only what's sent", async () => {
    const { call, g } = await ready();
    moveInGoogle(g, EIGHT);
    const res = await call("PATCH", MINE, { title: "Mine, renamed" });
    expect(res.status).toBe(200);
    expect(g.state.writes.map((w) => w.body)).toEqual([{ summary: "Mine, renamed" }]);
    // The move made meanwhile stays, and shows at once.
    expect(await mine(call)).toMatchObject([{ title: "Mine, renamed", start: EIGHT.start }]);

    await call("PATCH", MINE, NINE);
    expect(g.state.writes.at(-1)?.body).toEqual({
      start: { dateTime: NINE.start, timeZone: "America/New_York" },
      end: { dateTime: NINE.end, timeZone: "America/New_York" },
    });
  });

  it("refuses a change with nothing in it, or half a time", async () => {
    const { call, g } = await ready();
    for (const body of [{}, { seen: FIVE }, { start: EIGHT.start }, { ...EIGHT, end: FIVE.end }]) {
      expect((await call("PATCH", MINE, body)).status).toBe(400);
    }
    expect(g.state.writes).toEqual([]);
  });

  it("moves an event only from the time that was seen", async () => {
    const { call, g } = await ready();
    moveInGoogle(g, NINE);
    const late = await call("PATCH", MINE, { ...EIGHT, title: "Mine, later", seen: FIVE });
    expect(await error(late)).toEqual({ status: 409, error: "time_changed" });
    expect(g.state.writes).toEqual([]);
    // The newer time shows, without waiting for the next sync.
    expect(await mine(call)).toMatchObject([{ title: "mine", start: NINE.start }]);

    const now = await call("PATCH", MINE, { ...EIGHT, seen: NINE });
    expect(now.status).toBe(200);
    expect(await mine(call)).toMatchObject([{ start: EIGHT.start }]);
  });

  it("takes the same move twice, when the first answer was lost", async () => {
    const { call, g } = await ready();
    const body = { ...EIGHT, seen: FIVE };
    g.state.loseNextAnswer = true;
    expect(await error(await call("PATCH", MINE, body))).toEqual({
      status: 502,
      error: "calendar_failed",
    });
    expect((await call("PATCH", MINE, body)).status).toBe(200);
    // However the client writes the same moments.
    const seen = at("2027-01-11T15:00:00-05:00", "2027-01-11T16:00:00-05:00");
    expect((await call("PATCH", MINE, { ...NINE, seen })).status).toBe(200);
    expect(await mine(call)).toMatchObject([{ start: NINE.start }]);
  });

  it("moves an event to another calendar once, however often it's sent", async () => {
    const { call, g } = await ready();
    const body = { calendar_id: "fam-cal", title: "Ours" };
    const moves = () => g.state.writes.filter((w) => w.call.includes("/move?"));

    // Google made the move, but Cairn never heard.
    g.state.loseNextAnswer = true;
    expect((await call("PATCH", MINE, body)).status).toBe(502);
    expect(await mine(call)).toMatchObject([{ calendar_id: "primary-cal", title: "mine" }]);
    expect((await call("PATCH", MINE, body)).status).toBe(200);
    expect(await mine(call)).toMatchObject([{ calendar_id: "fam-cal", title: "Ours" }]);
    expect(moves()).toHaveLength(1);
    // The answer reached Cairn but not the phone: the path still says where it was.
    expect((await call("PATCH", MINE, body)).status).toBe(200);
    expect(moves()).toHaveLength(1);

    // The move went through and the rest didn't.
    const back = { calendar_id: "primary-cal", title: "Mine again" };
    g.state.refuse = { status: 503, only: /^PATCH/ };
    expect((await call("PATCH", "/api/events/fam-cal/mine", back)).status).toBe(502);
    expect(await mine(call)).toMatchObject([{ calendar_id: "primary-cal", title: "Ours" }]);
    g.state.refuse = null;
    expect((await call("PATCH", "/api/events/fam-cal/mine", back)).status).toBe(200);
    expect(await mine(call)).toMatchObject([{ calendar_id: "primary-cal", title: "Mine again" }]);
    expect(moves()).toHaveLength(2);
  });

  it("finds an event that was moved to another calendar meanwhile", async () => {
    const { call } = await ready();
    await call("PATCH", MINE, { calendar_id: "fam-cal" });
    expect((await call("PATCH", MINE, { title: "Ours" })).status).toBe(200);
    expect(await mine(call)).toMatchObject([{ calendar_id: "fam-cal", title: "Ours" }]);
    expect((await call("DELETE", MINE)).status).toBe(200);
    expect(await mine(call)).toEqual([]);
  });

  it("says when an event is gone, and stops showing it", async () => {
    for (const body of [{ title: "x" }, { ...EIGHT, seen: FIVE }, { calendar_id: "fam-cal" }]) {
      const { call, g } = await ready();
      g.state.events.set("primary-cal", []);
      g.state.cancelled.add("primary-cal/mine");
      expect(await error(await call("PATCH", MINE, body))).toEqual({
        status: 404,
        error: "not_found",
      });
      expect(await mine(call)).toEqual([]);
    }
  });

  it("switches between all day and a time", async () => {
    const { call } = await ready();
    const day = { all_day: true, start: "2027-01-11", end: "2027-01-13" };
    expect((await call("PATCH", MINE, { ...day, seen: FIVE })).status).toBe(200);
    expect(await mine(call)).toMatchObject([day]);
    expect((await call("PATCH", MINE, { ...EIGHT, seen: day })).status).toBe(200);
    expect(await mine(call)).toMatchObject([EIGHT]);
  });

  it("leaves a queued event sent again as it is by now", async () => {
    const { call, g } = await ready();
    const queued = { id: "new-event-0001", once: true, title: "Dinner", ...EIGHT };
    // The phone works out the same id (EventEditsTest.kt).
    const id = "bbf8615c93b0a66c6d707cb7e4af224426d03c020a95df4f66028ec286b6dd74";
    const shown = async () => (await today(call)).filter((e) => e.id === madeEventId(queued.id));
    expect(madeEventId(queued.id)).toBe(id);

    // Google made it, but Cairn never heard. By the next try it was renamed there.
    g.state.loseNextAnswer = true;
    expect((await call("POST", "/api/events", queued)).status).toBe(502);
    Object.assign(g.state.events.get("primary-cal")?.at(-1) ?? {}, { summary: "Dinner at 6" });
    expect((await call("POST", "/api/events", queued)).status).toBe(200);
    expect(await shown()).toMatchObject([{ title: "Dinner at 6", calendar_id: "primary-cal" }]);

    // The phone never heard, and it was moved on the PC.
    await call("PATCH", `/api/events/primary-cal/${id}`, { calendar_id: "fam-cal", ...NINE });
    const writes = g.state.writes.length;
    expect((await call("POST", "/api/events", queued)).status).toBe(200);
    expect(await shown()).toMatchObject([{ calendar_id: "fam-cal", start: NINE.start }]);
    expect(g.state.writes).toHaveLength(writes);

    // Deleted meanwhile, it doesn't come back.
    await call("DELETE", `/api/events/fam-cal/${id}`);
    expect((await call("POST", "/api/events", queued)).status).toBe(404);
    expect(await shown()).toEqual([]);
  });

  it("a new event that names no calendar goes on the main one it can", async () => {
    const { call, google } = await ready();
    const made = async (title: string) => {
      const res = await call("POST", "/api/events", { title, ...EIGHT });
      return res.ok ? ((await res.json()) as { calendar_id: string }).calendar_id : res.status;
    };
    expect(await made("One")).toBe("primary-cal");
    google.setSelection(["fam-cal", "work-cal"]);
    await google.syncNow();
    expect(await made("Two")).toBe("fam-cal");
    google.setSelection(["work-cal"]);
    await google.syncNow();
    expect(await made("Three")).toBe(404);
  });

  it("tells what can't work from what can later", async () => {
    const { call, g, clock } = await ready();
    const refused = async (status: number, reason?: string) => {
      g.state.refuse = { status, ...(reason ? { reason } : {}) };
      return (await error(await call("PATCH", MINE, { title: "x" }))).error;
    };
    expect(await refused(400, "timeRangeEmpty")).toBe("calendar_refused");
    expect(await refused(403, "forbiddenForNonOrganizer")).toBe("calendar_refused");
    expect(await refused(403, "rateLimitExceeded")).toBe("calendar_failed");
    expect(await refused(429, "rateLimitExceeded")).toBe("calendar_failed");
    expect(await refused(500, "backendError")).toBe("calendar_failed");
    expect(await refused(403, "insufficientPermissions")).toBe("calendar_reauth");
    expect(await refused(401, "authError")).toBe("calendar_reauth");
    // Google no longer takes the sign-in at all.
    g.state.refuse = null;
    g.state.refreshOk = false;
    clock.advance(2 * 3600_000);
    expect((await error(await call("PATCH", MINE, { title: "x" }))).error).toBe("calendar_reauth");
  });
});
