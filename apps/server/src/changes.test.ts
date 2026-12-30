import { describe, expect, it } from "vitest";
import { ChangesResponse, PairResponse } from "@cairn/shared";
import { createApp } from "./app.ts";
import { Changes } from "./changes.ts";
import { createPairingCode } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

const LONG = 60_000;

describe("Changes", () => {
  it("answers at once the first time, and after a restart", async () => {
    const first = await new Changes().wait("pc", "", LONG);
    expect(first.changed).toBe(true);
    expect((await new Changes().wait("pc", first.version, LONG)).changed).toBe(true);
  });

  it("waits for another device, and not for the one asking", async () => {
    const changes = new Changes();
    const { version } = await changes.wait("pc", "", LONG);
    let answered = false;
    const waiting = changes.wait("pc", version, LONG).then((r) => {
      answered = true;
      return r;
    });
    changes.add("pc");
    await new Promise((resolve) => setImmediate(resolve));
    expect(answered).toBe(false);

    changes.add("phone");
    const next = await waiting;
    expect(next.changed).toBe(true);
    // Nothing new since: it runs out of time.
    expect(await changes.wait("pc", next.version, 5)).toEqual({ ...next, changed: false });
  });

  it("doesn't miss a change made between two requests", async () => {
    const changes = new Changes();
    const { version } = await changes.wait("pc", "", LONG);
    changes.add("phone");
    changes.add("pc");
    expect((await changes.wait("pc", version, LONG)).changed).toBe(true);
  });
});

async function setup() {
  const conn = testConnection();
  const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [] });
  const pair = async (kind: "desktop" | "phone") => {
    const { code } = createPairingCode(conn.db, new Date());
    const res = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: kind, kind }),
    });
    const { token } = PairResponse.parse(await res.json());
    return (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
  };
  const pc = await pair("desktop");
  const phone = await pair("phone");
  const wait = async (since: string) =>
    ChangesResponse.parse(await (await pc("GET", `/api/changes?since=${since}`)).json());
  return { app, pc, phone, wait };
}

describe("GET /api/changes", () => {
  it("needs a device token", async () => {
    const { app } = await setup();
    expect((await app.request("/api/changes")).status).toBe(401);
  });

  it("answers when the phone saves something, not when it reads or is refused", async () => {
    const { pc, phone, wait } = await setup();
    const { version } = await wait("");
    let answered = false;
    const waiting = wait(version).then((r) => {
      answered = true;
      return r;
    });
    expect((await phone("GET", "/api/today")).status).toBe(200);
    expect((await phone("PATCH", "/api/tasks/not-a-task", { title: "A" })).status).toBe(404);
    expect((await phone("PUT", "/api/note", {})).status).toBe(400);
    expect((await pc("PUT", "/api/note", { text: "From the PC" })).status).toBe(200);
    expect(answered).toBe(false);

    expect((await phone("PUT", "/api/note", { text: "From the phone" })).status).toBe(200);
    expect((await waiting).changed).toBe(true);
  });
});
