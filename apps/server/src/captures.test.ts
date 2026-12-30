import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  Capture,
  ErrorResponse,
  PairResponse,
  TodayResponse,
  type CaptureItem,
} from "@cairn/shared";
import { createApp, MAX_JSON_BODY_BYTES } from "./app.ts";
import { deleteOldCaptureImages, normalizeItems } from "./captures.ts";
import { calendarSources, googleAccount, notes } from "./db/schema.ts";
import { createPairingCode } from "./devices.ts";
import { GoogleCalendar } from "./google.ts";
import type { ParsedItem, ParseInput } from "./parser.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// 2027-01-11 10:00 EST (America/New_York, the default zone). Logical day 2027-01-11.
const START = "2027-01-11T15:00:00.000Z";
const ZONE = "America/New_York";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const parsed = (overrides: Partial<ParsedItem> = {}): ParsedItem => ({
  type: "event",
  title: "Dinner with Sam",
  start: "2027-01-12T19:00:00-05:00",
  end: null,
  all_day: false,
  date_confidence: "high",
  date_reasoning: "Message sent Mon; 'tomorrow' is Tue.",
  notes: null,
  ...overrides,
});

/** Google's token and event-insert endpoints. */
function fakeGoogle() {
  const state = {
    inserted: [] as { calendar: string; body: Record<string, unknown> }[],
    attempts: 0,
    /** Which insert attempt (1-based) fails with a 503. */
    failAttempt: 0,
    /** Which insert attempt makes the event, but its answer never arrives. */
    lostAttempt: 0,
    /** Google doesn't take the sign-in any more. */
    signedOut: false,
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href.startsWith("https://oauth2.googleapis.com/token")) {
      if (state.signedOut) return json({ error: "invalid_grant" }, 400);
      return json({ access_token: "access", expires_in: 3600 });
    }
    const match = /\/calendars\/([^/]+)\/events$/.exec(url.pathname);
    if (match?.[1] && init?.method === "POST") {
      if (++state.attempts === state.failAttempt) return json({ error: "backend" }, 503);
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      const calendar = decodeURIComponent(match[1]);
      // Google's rule for ids: base32hex, and never the same one twice.
      if (!/^[a-v0-9]{5,1024}$/.test(String(body.id))) return json({ error: "invalid id" }, 400);
      if (state.inserted.some((i) => i.body.id === body.id)) {
        return json({ error: "duplicate" }, 409);
      }
      state.inserted.push({ calendar, body });
      if (state.attempts === state.lostAttempt) throw new TypeError("socket hang up");
      return json({ status: "confirmed", ...body });
    }
    const replaced = /\/calendars\/[^/]+\/events\/([^/]+)$/.exec(url.pathname)?.[1];
    if (replaced && init?.method === "PUT") {
      const found = state.inserted.find((i) => i.body.id === replaced);
      if (!found) return json({ error: "not found" }, 404);
      found.body = {
        ...(JSON.parse(init.body as string) as Record<string, unknown>),
        id: replaced,
      };
      return json(found.body);
    }
    return json({ error: "not found" }, 404);
  };
  return { state, fetch: fetchImpl };
}

async function setup(options: { parser?: boolean; calendar?: boolean } = {}) {
  const conn = testConnection();
  const dataDir = mkdtempSync(path.join(tmpdir(), "cairn-capture-"));
  let current = new Date(START);
  const clock = {
    now: () => current,
    set: (iso: string) => {
      current = new Date(iso);
    },
  };
  const g = fakeGoogle();
  const google = new GoogleCalendar({
    db: conn.db,
    log: silentLog,
    client: { clientId: "client-id", clientSecret: "client-secret", revoke: true },
    redirectUri: "http://127.0.0.1:4181/oauth/google",
    fetch: g.fetch,
    now: clock.now,
  });
  if (options.calendar !== false) {
    conn.db
      .insert(googleAccount)
      .values({ id: 1, refreshToken: "refresh", scope: "calendar", connectedAt: START })
      .run();
    conn.db
      .insert(calendarSources)
      .values({ calendarId: "me@example.com", name: "Me", isPrimary: true, selected: true })
      .run();
  }

  const parser = {
    calls: [] as ParseInput[],
    result: [parsed()] as ParsedItem[],
    fail: false,
  };
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: [],
    now: clock.now,
    google,
    dataDir,
    ...(options.parser === false
      ? {}
      : {
          parser: async (input: ParseInput) => {
            parser.calls.push(input);
            if (parser.fail) throw new Error("model unavailable");
            return parser.result;
          },
        }),
  });
  const { code } = createPairingCode(conn.db, clock.now());
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "desktop", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const capture = (body: Record<string, unknown> = {}) =>
    call("POST", "/api/captures", {
      id: "capture-0001",
      text: "dinner tomorrow at 7?",
      context: null,
      image: null,
      ...body,
    });
  const confirm = (items: CaptureItem[], id = "capture-0001") =>
    call("POST", `/api/captures/${id}/confirm`, { items });
  const today = async () => TodayResponse.parse(await (await call("GET", "/api/today")).json());
  return { conn, dataDir, clock, google: g.state, parser, call, capture, confirm, today };
}

const asCapture = async (res: Response) => Capture.parse(await res.json());
const asError = async (res: Response) => ErrorResponse.parse(await res.json()).error;

describe("normalizeItems", () => {
  it("adds a missing offset, keeps dates where dates belong, and marks unreadable dates", () => {
    const items = normalizeItems(
      [
        parsed({ start: "2027-01-12T19:00", end: "2027-01-12T21:30:00" }),
        parsed({ title: "Trip", all_day: true, start: "2027-01-15T00:00:00Z", end: null }),
        parsed({ type: "task", title: "Call the bank", start: "2027-01-13T09:00:00-05:00" }),
        parsed({ type: "note", title: "Good day", start: "2027-01-11" }),
        parsed({ title: "Someday thing", start: "sometime soon" }),
        parsed({ title: "   " }),
      ],
      ZONE,
    );
    expect(items.map((i) => [i.type, i.title, i.start, i.end, i.date_confidence])).toEqual([
      [
        "event",
        "Dinner with Sam",
        "2027-01-12T19:00:00-05:00",
        "2027-01-12T21:30:00-05:00",
        "high",
      ],
      ["event", "Trip", "2027-01-15", null, "high"],
      ["task", "Call the bank", "2027-01-13", null, "high"],
      ["note", "Good day", null, null, "high"],
      ["task", "Someday thing", null, null, "low"],
    ]);
    expect(items[4]?.date_reasoning).toBe("Couldn't read the date.");
  });

  it("uses the summer offset for a summer date", () => {
    const [item] = normalizeItems([parsed({ start: "2027-07-01T12:00" })], ZONE);
    expect(item?.start).toBe("2027-07-01T12:00:00-04:00");
  });

  it("caps a capture at 10 items", () => {
    const many = Array.from({ length: 14 }, (_, i) => parsed({ title: `Item ${i}` }));
    expect(normalizeItems(many, ZONE)).toHaveLength(10);
  });
});

describe("capture", () => {
  it("parses once and returns the stored proposal for the same id", async () => {
    const { capture, parser } = await setup();
    const first = await capture();
    expect(first.status).toBe(200);
    const body = await asCapture(first);
    expect(body).toMatchObject({ id: "capture-0001", status: "pending" });
    expect(body.items).toHaveLength(1);
    expect(parser.calls[0]).toMatchObject({ text: "dinner tomorrow at 7?", timeZone: ZONE });
    expect(parser.calls[0]?.now.toISOString()).toBe(START);

    expect((await asCapture(await capture())).items).toHaveLength(1);
    expect(parser.calls).toHaveLength(1);
  });

  it("needs text or an image", async () => {
    const { capture } = await setup();
    expect((await capture({ text: null })).status).toBe(400);
  });

  it("keeps the screenshot in the data folder and accepts more than the JSON limit", async () => {
    const { capture, call, dataDir, parser } = await setup();
    const data = Buffer.alloc(MAX_JSON_BODY_BYTES * 2, 7).toString("base64");
    const res = await capture({ text: null, image: { media_type: "image/png", data } });
    expect(res.status).toBe(200);
    expect(parser.calls[0]?.image?.data).toBe(data);
    expect(readdirSync(path.join(dataDir, "captures"))).toEqual(["capture-0001.png"]);

    // Other routes keep the small limit.
    const big = await call("PUT", "/api/tasks/task-0001", { title: "x".repeat(70_000) });
    expect(big.status).toBe(413);
  });

  it("reports a missing API key and a failed parse, and retries the parse with the stored image", async () => {
    const off = await setup({ parser: false });
    const res = await off.capture();
    expect(res.status).toBe(409);
    expect(await asError(res)).toBe("not_configured");

    const { capture, parser } = await setup();
    parser.fail = true;
    const data = Buffer.from("png bytes").toString("base64");
    const failed = await capture({ image: { media_type: "image/png", data } });
    expect(failed.status).toBe(502);
    expect(await asError(failed)).toBe("parse_failed");

    parser.fail = false;
    // The retry sends no image: the server reads the one it stored.
    const retried = await capture();
    expect(retried.status).toBe(200);
    expect(parser.calls[1]?.image).toEqual({ media_type: "image/png", data });
  });
});

describe("confirm", () => {
  it("creates the Google event, the task and the note, once", async () => {
    const { capture, confirm, google, today, conn } = await setup();
    await capture();
    const items: CaptureItem[] = [
      { ...parsed(), notes: "At Rosa's" },
      {
        ...parsed(),
        title: "Weekend away",
        all_day: true,
        start: "2027-01-16",
        end: "2027-01-17",
      },
      { ...parsed(), type: "task", title: "Book a table", start: "2027-01-12" },
      { ...parsed(), type: "note", title: "Sam is back in town", start: null },
    ];
    const res = await confirm(items);
    expect(res.status).toBe(200);
    expect(await asCapture(res)).toMatchObject({ status: "confirmed", items });

    expect(google.inserted.map((i) => i.calendar)).toEqual(["me@example.com", "me@example.com"]);
    expect(google.inserted[0]?.body).toEqual({
      id: expect.any(String),
      summary: "Dinner with Sam",
      description: "At Rosa's",
      start: { dateTime: "2027-01-12T19:00:00-05:00", timeZone: ZONE },
      end: { dateTime: "2027-01-12T20:00:00-05:00", timeZone: ZONE },
    });
    // Google's all-day end is exclusive.
    expect(google.inserted[1]?.body).toMatchObject({
      start: { date: "2027-01-16" },
      end: { date: "2027-01-18" },
    });

    const day = await today();
    expect(day.backlog.map((t) => [t.title, t.source, t.scheduled_date])).toEqual([
      ["Book a table", "capture", "2027-01-12"],
    ]);
    expect(
      conn.db
        .select()
        .from(notes)
        .all()
        .map((n) => [n.text, n.logicalDate]),
    ).toEqual([["Sam is back in town", "2027-01-11"]]);

    // Replaying changes nothing.
    expect((await confirm(items)).status).toBe(200);
    expect(google.inserted).toHaveLength(2);
    expect((await today()).backlog).toHaveLength(1);
  });

  it("shows a created event before the next sync", async () => {
    const { capture, confirm, call } = await setup();
    await capture();
    await confirm([parsed()]);
    const tomorrow = TodayResponse.parse(
      await (await call("GET", "/api/today?date=2027-01-12")).json(),
    );
    expect(tomorrow.events.map((e) => e.title)).toEqual(["Dinner with Sam"]);
  });

  it("stops at a Google failure and a retry skips the events already created", async () => {
    const { capture, confirm, google, today } = await setup();
    await capture();
    const items: CaptureItem[] = [
      parsed(),
      { ...parsed(), title: "Second" },
      { ...parsed(), type: "task", title: "Book a table", start: null },
    ];
    google.failAttempt = 2;
    const failed = await confirm(items);
    expect(failed.status).toBe(502);
    expect(await asError(failed)).toBe("calendar_failed");
    expect(google.inserted.map((i) => i.body.summary)).toEqual(["Dinner with Sam"]);
    expect((await today()).backlog).toEqual([]);

    expect((await confirm(items)).status).toBe(200);
    expect(google.inserted.map((i) => i.body.summary)).toEqual(["Dinner with Sam", "Second"]);
    expect((await today()).backlog.map((t) => t.title)).toEqual(["Book a table"]);
  });

  it("a retry after Google's answer was lost doesn't make the event twice", async () => {
    const { capture, confirm, google, call } = await setup();
    await capture();
    google.lostAttempt = 1;
    expect(await asError(await confirm([parsed()]))).toBe("calendar_failed");
    expect(google.inserted).toHaveLength(1);

    // Changed before trying again: the one event takes the change.
    const later = parsed({ title: "Dinner with Sam and Jo", start: "2027-01-12T20:00:00-05:00" });
    expect((await confirm([later])).status).toBe(200);
    expect(google.inserted.map((i) => i.body)).toMatchObject([
      { summary: "Dinner with Sam and Jo", start: { dateTime: "2027-01-12T20:00:00-05:00" } },
    ]);
    const tomorrow = TodayResponse.parse(
      await (await call("GET", "/api/today?date=2027-01-12")).json(),
    );
    expect(tomorrow.events.map((e) => e.title)).toEqual(["Dinner with Sam and Jo"]);
  });

  it("two confirms at once make one event and one task", async () => {
    const { capture, confirm, google, today } = await setup();
    await capture();
    const items: CaptureItem[] = [
      parsed(),
      { ...parsed(), type: "task", title: "Book a table", start: null },
    ];
    const both = await Promise.all([confirm(items), confirm(items)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(google.inserted).toHaveLength(1);
    expect((await today()).backlog.map((t) => t.title)).toEqual(["Book a table"]);
  });

  it("says when Google has to be connected again, and keeps the capture", async () => {
    const { capture, confirm, google, today } = await setup();
    await capture();
    google.signedOut = true;
    const items: CaptureItem[] = [
      parsed(),
      { ...parsed(), type: "task", title: "Book a table", start: null },
    ];
    const refused = await confirm(items);
    expect(refused.status).toBe(409);
    expect(await asError(refused)).toBe("calendar_reauth");
    expect((await today()).backlog).toEqual([]);

    google.signedOut = false;
    expect((await confirm(items)).status).toBe(200);
    expect((await today()).backlog.map((t) => t.title)).toEqual(["Book a table"]);
  });

  it("a retry without the event that was saved doesn't lose the one that wasn't", async () => {
    const { capture, confirm, google } = await setup();
    await capture();
    google.failAttempt = 2;
    expect((await confirm([parsed(), { ...parsed(), title: "Second" }])).status).toBe(502);
    expect((await confirm([{ ...parsed(), title: "Second" }])).status).toBe(200);
    expect(google.inserted.map((i) => i.body.summary)).toEqual(["Second"]);
  });

  it("needs Calendar for events but not for tasks", async () => {
    const { capture, confirm } = await setup({ calendar: false });
    await capture();
    const event = await confirm([parsed()]);
    expect(event.status).toBe(409);
    expect(await asError(event)).toBe("calendar_not_connected");
    const task = await confirm([{ ...parsed(), type: "task", start: null }]);
    expect(task.status).toBe(200);
  });

  it("saves items made by hand without a parse, even with no API key", async () => {
    const { confirm, google, today } = await setup({ parser: false });
    const items: CaptureItem[] = [
      parsed(),
      { ...parsed(), type: "task", title: "Call Sam", start: null },
    ];
    const res = await confirm(items, "manual-0001");
    expect(await asCapture(res)).toMatchObject({ status: "confirmed", items });
    expect(google.inserted).toHaveLength(1);
    expect((await today()).backlog.map((t) => t.title)).toEqual(["Call Sam"]);
    expect((await confirm(items, "manual-0001")).status).toBe(200);
    expect(google.inserted).toHaveLength(1);
  });

  it("rejects an edited item with a bad date", async () => {
    const { capture, confirm } = await setup();
    await capture();
    const res = await confirm([{ ...parsed(), start: "2027-01-12T19:00:00" }]);
    expect(res.status).toBe(400);
  });
});

describe("discard", () => {
  it("keeps the capture as discarded and blocks a later confirm", async () => {
    const { capture, call, confirm } = await setup();
    await capture();
    const res = await call("POST", "/api/captures/capture-0001/discard");
    expect(await asCapture(res)).toMatchObject({ status: "discarded" });
    expect((await confirm([parsed()])).status).toBe(409);
    expect((await call("POST", "/api/captures/missing-0001/discard")).status).toBe(404);
  });

  it("can't discard a saved capture", async () => {
    const { capture, call, confirm } = await setup();
    await capture();
    await confirm([{ ...parsed(), type: "note", start: null }]);
    expect((await call("POST", "/api/captures/capture-0001/discard")).status).toBe(409);
  });
});

describe("image retention", () => {
  it("deletes screenshots after 30 days and keeps the capture", async () => {
    const { capture, conn, dataDir } = await setup();
    const data = Buffer.from("png bytes").toString("base64");
    await capture({ image: { media_type: "image/png", data } });
    const file = path.join(dataDir, "captures", "capture-0001.png");

    expect(deleteOldCaptureImages(conn.db, dataDir, new Date("2027-02-09T15:00:00.000Z"))).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(deleteOldCaptureImages(conn.db, dataDir, new Date("2027-02-10T15:00:01.000Z"))).toBe(1);
    expect(existsSync(file)).toBe(false);
  });
});
