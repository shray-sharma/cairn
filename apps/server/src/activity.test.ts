import { describe, expect, it } from "vitest";
import {
  Game,
  GameSession,
  GamesResponse,
  HistoryResponse,
  PairResponse,
  PhoneScreenTimeDay,
  ScreenTimeDay,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// 2027-01-11 10:00 EST (America/New_York, the default zone). Logical day 2027-01-11.
const NOW = new Date("2027-01-11T15:00:00.000Z");

async function setup() {
  const conn = testConnection();
  const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [], now: () => NOW });
  const { code } = createPairingCode(conn.db, NOW);
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "desktop", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  return (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

const valorant = {
  name: "Valorant",
  process_names: ["VALORANT-Win64-Shipping.exe"],
  match_process: null,
  watched: true,
  active: true,
};

describe("games", () => {
  it("creates, edits and lists games", async () => {
    const call = await setup();
    expect((await call("PUT", "/api/games/game-0001", valorant)).status).toBe(200);
    await call("PUT", "/api/games/game-0001", { ...valorant, watched: false });
    const { games } = GamesResponse.parse(await (await call("GET", "/api/games")).json());
    expect(games).toEqual([{ id: "game-0001", ...valorant, watched: false, breaks_during: false }]);
  });

  it("break reminders start on, but wait for an online match", async () => {
    const call = await setup();
    const valheim = { ...valorant, name: "Valheim", process_names: ["valheim.exe"] };
    const put = async (id: string, body: unknown) =>
      Game.parse(await (await call("PUT", `/api/games/${id}`, body)).json()).breaks_during;
    expect(await put("game-0001", valorant)).toBe(false);
    expect(await put("game-0002", valheim)).toBe(true);
  });

  it("keeps the choice about break reminders when an edit leaves it out", async () => {
    const call = await setup();
    const put = async (body: unknown) =>
      Game.parse(await (await call("PUT", "/api/games/game-0001", body)).json()).breaks_during;
    expect(await put({ ...valorant, breaks_during: true })).toBe(true);
    expect(await put({ ...valorant, name: "VALORANT" })).toBe(true);
    expect(await put({ ...valorant, breaks_during: false })).toBe(false);
    expect(await put(valorant)).toBe(false);
  });

  it("rejects a game with no process names", async () => {
    const call = await setup();
    const res = await call("PUT", "/api/games/game-0001", { ...valorant, process_names: [] });
    expect(res.status).toBe(400);
  });
});

describe("game sessions", () => {
  it("records a session as it starts and ends, on the day it started", async () => {
    const call = await setup();
    await call("PUT", "/api/games/game-0001", valorant);
    // 04:30 local on Jan 12 is still logical Jan 11 (the day ends at 05:00).
    const start = { game_id: "game-0001", started_at: "2027-01-12T09:30:00.000Z", ended_at: null };
    expect((await call("PUT", "/api/game-sessions/sess-0001", start)).status).toBe(200);
    const ended = await call("PUT", "/api/game-sessions/sess-0001", {
      ...start,
      ended_at: "2027-01-12T11:00:00.000Z",
    });
    const session = GameSession.parse(await ended.json());
    expect(session.logical_date).toBe("2027-01-11");
    expect(session.ended_at).toBe("2027-01-12T11:00:00.000Z");

    const answered = await call("POST", "/api/game-sessions/sess-0001/worth-it", {
      worth_it: "meh",
    });
    expect(GameSession.parse(await answered.json()).worth_it).toBe("meh");
    // A replayed end keeps the answer.
    const replay = await call("PUT", "/api/game-sessions/sess-0001", {
      ...start,
      ended_at: "2027-01-12T11:00:00.000Z",
    });
    expect(GameSession.parse(await replay.json()).worth_it).toBe("meh");
  });

  it("404s an unknown game or session", async () => {
    const call = await setup();
    const res = await call("PUT", "/api/game-sessions/sess-0001", {
      game_id: "game-9999",
      started_at: NOW.toISOString(),
      ended_at: null,
    });
    expect(res.status).toBe(404);
    const worth = await call("POST", "/api/game-sessions/sess-9999/worth-it", { worth_it: "yes" });
    expect(worth.status).toBe(404);
  });
});

describe("screen time", () => {
  it("keeps the larger total per category", async () => {
    const call = await setup();
    await call("PUT", "/api/screen-time/2027-01-11", {
      games: 600,
      youtube: 0,
      reddit: 60,
      other: 1200,
    });
    const res = await call("PUT", "/api/screen-time/2027-01-11", {
      games: 300,
      youtube: 120,
      reddit: 60,
      other: 1500,
    });
    expect(ScreenTimeDay.parse(await res.json())).toEqual({
      games: 600,
      youtube: 120,
      reddit: 60,
      other: 1500,
    });
  });

  it("keeps the phone's day apart, also only growing, and shows both in History", async () => {
    const call = await setup();
    await call("PUT", "/api/screen-time/2027-01-11", {
      games: 0,
      youtube: 0,
      reddit: 0,
      other: 60,
    });
    // An older phone app sends only these four; the rest count as 0.
    await call("PUT", "/api/screen-time/2027-01-11/phone", {
      games: 0,
      video: 900,
      social: 300,
      other: 120,
    });
    const res = await call("PUT", "/api/screen-time/2027-01-11/phone", {
      games: 60,
      youtube: 1200,
      twitch: 0,
      browser: 600,
      social: 300,
      video: 600,
      other: 180,
    });
    const stored = {
      games: 60,
      youtube: 1200,
      twitch: 0,
      browser: 600,
      social: 300,
      video: 900,
      other: 180,
    };
    expect(PhoneScreenTimeDay.parse(await res.json())).toEqual(stored);
    const bad = await call("PUT", "/api/screen-time/2027-01-11/phone", { games: -1 });
    expect(bad.status).toBe(400);

    const history = HistoryResponse.parse(await (await call("GET", "/api/history?days=7")).json());
    const day = history.days.find((d) => d.logical_date === "2027-01-11");
    expect(day?.screen_time?.other).toBe(60);
    expect(day?.phone_screen_time).toEqual(stored);
  });
});

describe("breaks", () => {
  it("records a reminder and its outcome", async () => {
    const call = await setup();
    const due = {
      due_at: NOW.toISOString(),
      delivered_at: null,
      outcome: null,
      deferred_for_game: true,
      resolved_at: null,
    };
    expect((await call("PUT", "/api/breaks/break-0001", due)).status).toBe(200);
    const done = await call("PUT", "/api/breaks/break-0001", {
      ...due,
      delivered_at: NOW.toISOString(),
      outcome: "done",
      resolved_at: NOW.toISOString(),
    });
    expect(done.status).toBe(200);
    const bad = await call("PUT", "/api/breaks/break-0001", { ...due, outcome: "later" });
    expect(bad.status).toBe(400);
  });
});
