import { hostname } from "node:os";
import { describe, expect, it } from "vitest";
import {
  BasicsResponse,
  DEFAULT_LATE_NIGHT_REASONS,
  ErrorResponse,
  PairResponse,
  ScheduleResponse,
  ServerInfo,
  Settings,
  type SetupRequest,
} from "@cairn/shared";
import root from "../../../package.json" with { type: "json" };
import { createApp, type AppDeps } from "./app.ts";
import { upsertBasic } from "./basics.ts";
import { createSetupKey } from "./devices.ts";
import { GoogleCalendar } from "./google.ts";
import { DEFAULT_SETTINGS, getSettings } from "./settings.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

/** A new server with one paired device. 2027-01-12 03:30 in Chicago. */
async function setup(extra: Partial<AppDeps> = {}) {
  const { db } = testConnection();
  let current = new Date("2027-01-12T09:30:00.000Z");
  const app = createApp({
    db,
    log: silentLog,
    corsOrigins: [],
    now: () => current,
    ...extra,
  });
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: createSetupKey(db, current), name: "PC", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, path: string, body?: object) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
  const info = async () => ServerInfo.parse(await (await call("GET", "/api/server")).json());
  const basics = async () =>
    BasicsResponse.parse(await (await call("GET", "/api/basics")).json()).basics;
  const at = (iso: string) => {
    current = new Date(iso);
  };
  return { db, app, call, info, basics, at };
}

const answers: SetupRequest = {
  timezone: "America/Chicago",
  day_boundary_hour: 3,
  checkin_times: { morning: "09:00", afternoon: "15:00", evening: "20:00", late_night: "01:00" },
  checkins_on: { morning: true, afternoon: false, evening: true, late_night: false },
  basics: [
    { id: "basic-water", label: "Drink water" },
    { id: "basic-walk", label: "Take a walk" },
  ],
};

async function canManage(anyPcManages: boolean, kind: "desktop" | "phone", env: object) {
  const { db, app } = await setup({ anyPcManages });
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: createSetupKey(db, new Date()), name: "One", kind }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const headers = { Authorization: `Bearer ${token}` };
  return ServerInfo.parse(await (await app.request("/api/server", { headers }, env)).json())
    .can_manage;
}

describe("GET /api/server", () => {
  it("names the computer and the version, with no extras on a plain server", async () => {
    const { info } = await setup({ name: "TEST-PC" });
    expect(await info()).toEqual({
      name: "TEST-PC",
      version: root.version,
      voice_available: false,
      key_points_available: false,
      set_up: false,
      extras: { calendar: false, voice: false, key_points: false, unpack: false },
      calendar_available: false,
      can_manage: false,
      in_container: false,
      phone_app: null,
    });
  });

  it("says who may set the server up: its own PC, or in a container any PC", async () => {
    const itself = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
    const elsewhere = { incoming: { socket: { remoteAddress: "192.168.1.30" } } };
    expect(await canManage(false, "desktop", itself)).toBe(true);
    expect(await canManage(false, "desktop", elsewhere)).toBe(false);
    expect(await canManage(true, "desktop", elsewhere)).toBe(true);
    expect(await canManage(true, "phone", elsewhere)).toBe(false);
  });

  it("goes by the computer's own name", async () => {
    expect((await (await setup()).info()).name).toBe(hostname());
  });

  it("lists what's set up", async () => {
    const google = new GoogleCalendar({
      db: testConnection().db,
      log: silentLog,
      client: { clientId: "test-client", clientSecret: "test-value", revoke: true },
      redirectUri: "",
    });
    const extras: Partial<AppDeps> = {
      google,
      transcribe: () => Promise.reject(new Error("not used")),
      summarize: () => Promise.resolve([]),
      parser: () => Promise.resolve([]),
    };
    // Nothing is stored in the folder here.
    const all = await setup({ ...extras, dataDir: "unused" });
    const { extras: found, calendar_available } = await all.info();
    // None is connected yet (google.test.ts).
    expect(calendar_available).toBe(true);
    expect(found).toEqual({
      calendar: false,
      voice: true,
      key_points: true,
      unpack: true,
    });
    // Recordings need somewhere to be kept.
    expect((await (await setup(extras)).info()).extras.voice).toBe(false);
  });

  it("answers paired devices only, as does the setup", async () => {
    const { app } = await setup();
    expect((await app.request("/api/server")).status).toBe(401);
    expect((await app.request("/api/setup", { method: "POST" })).status).toBe(401);
  });
});

describe("POST /api/setup", () => {
  it("saves everything", async () => {
    const { db, call, info, basics } = await setup();
    const res = await call("POST", "/api/setup", answers);
    expect(res.status).toBe(200);
    expect(ServerInfo.parse(await res.json()).set_up).toBe(true);
    expect((await info()).set_up).toBe(true);

    const now = "2027-01-12T09:30:00.000Z";
    expect(getSettings(db)).toEqual({
      timezone: "America/Chicago",
      day_boundary_hour: 3,
      day_boundary_next: null,
      checkin_times: answers.checkin_times,
      checkins_since: { morning: now, afternoon: null, evening: now, late_night: null },
      late_night_reasons: DEFAULT_LATE_NIGHT_REASONS,
    });
    const settings = Settings.parse(await (await call("GET", "/api/settings")).json());
    expect(settings.checkins_on).toEqual(answers.checkins_on);
    expect(await basics()).toEqual([
      { id: "basic-water", label: "Drink water", window: "any", active: true, sort: 0 },
      { id: "basic-walk", label: "Take a walk", window: "any", active: true, sort: 1 },
    ]);
  });

  it("starts the day end at once, and the schedule goes by it", async () => {
    const { call, at } = await setup();
    const schedule = async () =>
      ScheduleResponse.parse(await (await call("GET", "/api/schedule")).json());
    // 03:30 in Chicago is still the day before with the default day end, 05:00.
    expect((await call("POST", "/api/setup", answers)).status).toBe(200);
    expect((await schedule()).today.logical_date).toBe("2027-01-12");
    expect((await schedule()).slots.slice(0, 2)).toMatchObject([
      { slot: "morning", logical_date: "2027-01-12", at: "2027-01-12T15:00:00.000Z" },
      { slot: "evening", logical_date: "2027-01-12", at: "2027-01-13T02:00:00.000Z" },
    ]);

    // 02:59 and 03:00 the next night.
    at("2027-01-13T08:59:00.000Z");
    expect((await schedule()).today.logical_date).toBe("2027-01-12");
    at("2027-01-13T09:00:00.000Z");
    expect((await schedule()).today.logical_date).toBe("2027-01-13");
  });

  it("works once: the second time nothing changes", async () => {
    const { db, call, basics } = await setup();
    await call("POST", "/api/setup", answers);
    const before = { settings: getSettings(db), basics: await basics() };

    const res = await call("POST", "/api/setup", {
      ...answers,
      timezone: "Europe/Paris",
      basics: [{ id: "basic-other", label: "Stretch" }],
    });
    expect(res.status).toBe(409);
    expect(ErrorResponse.parse(await res.json()).error).toBe("already_set_up");
    expect({ settings: getSettings(db), basics: await basics() }).toEqual(before);
  });

  it("refuses an unknown time zone and saves nothing", async () => {
    const { db, call, info, basics } = await setup();
    const res = await call("POST", "/api/setup", { ...answers, timezone: "Mars/Base" });
    expect(res.status).toBe(400);
    expect(ErrorResponse.parse(await res.json())).toEqual({
      error: "invalid_request",
      message: "Unknown time zone: Mars/Base",
    });
    expect((await info()).set_up).toBe(false);
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
    expect(await basics()).toEqual([]);
  });

  it("takes no basics", async () => {
    const { call, info, basics } = await setup();
    expect((await call("POST", "/api/setup", { ...answers, basics: [] })).status).toBe(200);
    expect((await info()).set_up).toBe(true);
    expect(await basics()).toEqual([]);
  });

  it("takes an id that's there twice", async () => {
    const { call, basics } = await setup();
    const res = await call("POST", "/api/setup", {
      ...answers,
      basics: [
        { id: "basic-water", label: "Drink water" },
        { id: "basic-water", label: "Again" },
        { id: "basic-walk", label: "Take a walk" },
      ],
    });
    expect(res.status).toBe(200);
    expect(await basics()).toEqual([
      { id: "basic-water", label: "Drink water", window: "any", active: true, sort: 0 },
      { id: "basic-walk", label: "Take a walk", window: "any", active: true, sort: 1 },
    ]);
  });

  it("is closed on a server in use since before the questions, with the default settings", async () => {
    const { db, call, info } = await setup();
    const walk = { label: "Take a walk", active: true, sort: 0 };
    upsertBasic(db, "basic-walk", walk, new Date("2027-01-12T09:00:00.000Z"));
    expect((await info()).set_up).toBe(true);
    expect((await call("POST", "/api/setup", answers)).status).toBe(409);
    expect(getSettings(db)).toEqual(DEFAULT_SETTINGS);
  });

  it("is closed once the settings were saved another way", async () => {
    const { call, info } = await setup();
    await call("PATCH", "/api/settings", { timezone: "Europe/Paris" });
    expect((await info()).set_up).toBe(true);
    expect((await call("POST", "/api/setup", answers)).status).toBe(409);
  });
});
