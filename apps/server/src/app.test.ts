import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  ChangesResponse,
  Device,
  DevicesResponse,
  ErrorResponse,
  HealthResponse,
  HomeNetworkResponse,
  PairingCode,
  PairResponse,
} from "@cairn/shared";
import { createApp, MAX_JSON_BODY_BYTES } from "./app.ts";
import { createPairingCode, revokeDevice } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

function setup(start = new Date("2026-12-04T15:00:00.000Z")) {
  const conn = testConnection();
  let current = start;
  const clock = {
    now: () => current,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: ["http://tauri.localhost"],
    now: clock.now,
  });
  const pair = (code: string, kind = "desktop", name = "PC") =>
    app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name, kind }),
    });
  return { conn, app, clock, pair };
}

describe("healthz", () => {
  it("answers without auth and reveals nothing", async () => {
    const { app } = setup();
    const res = await app.request("/healthz");
    expect(res.status).toBe(200);
    // `run` only says that it's still the same one.
    const answer = HealthResponse.parse(await res.json());
    expect(answer).toEqual({
      status: "ok",
      run: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
    });
    expect(await (await app.request("/healthz")).json()).toEqual(answer);
  });
});

describe("openapi.json", () => {
  it("serves the generated document", async () => {
    const { app } = setup();
    const doc = (await (await app.request("/openapi.json")).json()) as { paths: object };
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/healthz", "/api/pair", "/api/devices/me"]),
    );
  });
});

describe("compression", () => {
  it("is for clients that ask for it", async () => {
    const { app } = setup();
    const plain = await app.request("/openapi.json");
    expect(plain.headers.get("Content-Encoding")).toBeNull();
    const text = await plain.text();

    const res = await app.request("/openapi.json", { headers: { "Accept-Encoding": "gzip" } });
    expect(res.headers.get("Content-Encoding")).toBe("gzip");
    const sent = Buffer.from(await res.arrayBuffer());
    expect(sent.length).toBeLessThan(text.length / 4);
    expect(gunzipSync(sent).toString()).toBe(text);
  });
});

describe("home network", () => {
  const home = { urls: ["https://192.168.1.20:4182"], certificate_sha256: "ab".repeat(32) };

  async function ask(homeNetwork?: () => typeof home) {
    const conn = testConnection();
    const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [], homeNetwork });
    const { code } = createPairingCode(conn.db, new Date());
    const paired = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "Phone", kind: "phone" }),
    });
    const { token } = PairResponse.parse(await paired.json());
    const res = await app.request("/api/home-network", {
      headers: { Authorization: `Bearer ${token}` },
    });
    return HomeNetworkResponse.parse(await res.json());
  }

  it("tells a paired device where to find the server", async () => {
    expect(await ask(() => home)).toEqual({ ...home, tailscale_url: null });
  });

  it("is empty when the server doesn't listen there", async () => {
    expect(await ask()).toEqual({ urls: [], certificate_sha256: null, tailscale_url: null });
  });

  it("tells nobody else", async () => {
    const app = createApp({
      db: testConnection().db,
      log: silentLog,
      corsOrigins: [],
      homeNetwork: () => home,
    });
    expect((await app.request("/api/home-network")).status).toBe(401);
  });
});

describe("pairing", () => {
  it("trades a code for a token that authenticates", async () => {
    const { conn, clock, pair, app } = setup();
    const { code } = createPairingCode(conn.db, clock.now());

    const res = await pair(code.toLowerCase().replace("-", " "), "phone", "S24");
    expect(res.status).toBe(200);
    const { token, device_id } = PairResponse.parse(await res.json());

    const me = await app.request("/api/devices/me", {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(me.status).toBe(200);
    const device = Device.parse(await me.json());
    expect(device).toMatchObject({ id: device_id, kind: "phone", name: "S24" });
    expect(device.last_active_at).toBe(clock.now().toISOString());
  });

  it("stores only hashes", async () => {
    const { conn, clock, pair } = setup();
    const { code } = createPairingCode(conn.db, clock.now());
    const { token } = PairResponse.parse(await (await pair(code)).json());
    const dump = JSON.stringify([
      conn.sqlite.prepare("SELECT * FROM devices").all(),
      conn.sqlite.prepare("SELECT * FROM pairing_codes").all(),
    ]);
    expect(dump).not.toContain(token);
    expect(dump).not.toContain(code.replace("-", ""));
  });

  it("refuses a used code", async () => {
    const { conn, clock, pair } = setup();
    const { code } = createPairingCode(conn.db, clock.now());
    expect((await pair(code)).status).toBe(200);
    const res = await pair(code);
    expect(res.status).toBe(401);
    expect(ErrorResponse.parse(await res.json()).error).toBe("invalid_code");
  });

  it("refuses an expired code", async () => {
    const { conn, clock, pair } = setup();
    const { code } = createPairingCode(conn.db, clock.now());
    clock.advance(10 * 60 * 1000);
    expect((await pair(code)).status).toBe(401);
  });

  it("rejects an invalid body", async () => {
    const { pair } = setup();
    const res = await pair("ABCD-EFGH", "tablet");
    expect(res.status).toBe(400);
    expect(ErrorResponse.parse(await res.json()).error).toBe("invalid_request");
  });

  it("blocks pairing after 10 failures, then recovers", async () => {
    const { conn, clock, pair } = setup();
    for (let i = 0; i < 10; i++) expect((await pair("WRONG-CODE")).status).toBe(401);

    const { code } = createPairingCode(conn.db, clock.now());
    expect((await pair(code)).status).toBe(429);

    clock.advance(10 * 60 * 1000 + 1);
    const fresh = createPairingCode(conn.db, clock.now());
    expect((await pair(fresh.code)).status).toBe(200);
  });
});

describe("auth", () => {
  it("rejects missing, wrong and revoked tokens", async () => {
    const { conn, clock, pair, app } = setup();
    const { code } = createPairingCode(conn.db, clock.now());
    const { token, device_id } = PairResponse.parse(await (await pair(code)).json());
    const me = (auth?: string) =>
      app.request("/api/devices/me", auth ? { headers: { Authorization: auth } } : {});

    expect((await me()).status).toBe(401);
    expect((await me("Bearer nope")).status).toBe(401);
    expect((await me(`Bearer ${token}`)).status).toBe(200);

    revokeDevice(conn.db, device_id, clock.now());
    expect((await me(`Bearer ${token}`)).status).toBe(401);
  });

  it("allows the Tauri origin only", async () => {
    const { app } = setup();
    const preflight = (origin: string) =>
      app.request("/api/devices/me", {
        method: "OPTIONS",
        headers: { Origin: origin, "Access-Control-Request-Method": "GET" },
      });
    const ok = await preflight("http://tauri.localhost");
    expect(ok.headers.get("Access-Control-Allow-Origin")).toBe("http://tauri.localhost");
    const other = await preflight("https://example.com");
    expect(other.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });
});

/** Two paired devices: the PC, and a phone it was connected with, a minute later. */
async function setupTwo() {
  const { conn, clock, pair, app } = setup();
  const join = async (code: string, kind: "desktop" | "phone", name: string) => {
    const { token, device_id } = PairResponse.parse(await (await pair(code, kind, name)).json());
    return {
      id: device_id,
      call: (method: string, path: string) =>
        app.request(path, { method, headers: { Authorization: `Bearer ${token}` } }),
    };
  };
  const pc = await join(createPairingCode(conn.db, clock.now()).code, "desktop", "PC");
  const newCode = async () =>
    PairingCode.parse(await (await pc.call("POST", "/api/pairing-codes")).json());
  clock.advance(60_000);
  const phone = await join((await newCode()).code, "phone", "Phone");
  const names = async () => {
    const list = await (await pc.call("GET", "/api/devices")).json();
    return DevicesResponse.parse(list).devices.map((d) => d.name);
  };
  return { clock, pair, app, pc, phone, newCode, names };
}

describe("devices", () => {
  it("connect with a code from one that's paired, which works once and for 10 minutes", async () => {
    const { clock, pair, newCode, names } = await setupTwo();
    expect(await names()).toEqual(["Phone", "PC"]);

    const { code, expires_at } = await newCode();
    expect(Date.parse(expires_at) - clock.now().getTime()).toBe(10 * 60_000);
    clock.advance(10 * 60_000 - 1);
    expect((await pair(code, "phone", "Tablet")).status).toBe(200);
    expect((await pair(code, "phone", "Tablet")).status).toBe(401);
    expect(await names()).toEqual(["Tablet", "Phone", "PC"]);

    const late = await newCode();
    clock.advance(10 * 60_000);
    expect((await pair(late.code, "phone", "Late")).status).toBe(401);
  });

  it("only one that's paired can ask", async () => {
    const { app, phone } = await setupTwo();
    const ask = async (method: string, path: string) =>
      (await app.request(path, { method })).status;
    expect(await ask("GET", "/api/devices")).toBe(401);
    expect(await ask("POST", "/api/pairing-codes")).toBe(401);
    expect(await ask("DELETE", `/api/devices/${phone.id}`)).toBe(401);
  });

  it("are signed out at once when they're removed", async () => {
    const { pc, phone, names } = await setupTwo();
    const wait = async (device: typeof pc, since: string) =>
      await device.call("GET", `/api/changes?since=${since}`);
    const { version } = ChangesResponse.parse(await (await wait(phone, "")).json());
    const waiting = wait(phone, version);

    expect((await pc.call("DELETE", `/api/devices/${phone.id}`)).status).toBe(200);
    // The answer it was waiting for says so too.
    const answer = await waiting;
    expect(answer.status).toBe(401);
    expect(ErrorResponse.parse(await answer.json()).error).toBe("unauthorized");
    expect((await phone.call("GET", "/api/today")).status).toBe(401);
    expect(await names()).toEqual(["PC"]);

    // Once is enough, and there has to be such a device.
    expect((await pc.call("DELETE", `/api/devices/${phone.id}`)).status).toBe(404);
    expect((await pc.call("DELETE", "/api/devices/nope")).status).toBe(404);
  });

  it("can remove themselves, and the others hear of it", async () => {
    const { pc, phone, names } = await setupTwo();
    const { version } = ChangesResponse.parse(
      await (await pc.call("GET", "/api/changes?since=")).json(),
    );
    const waiting = pc.call("GET", `/api/changes?since=${version}`);
    expect((await phone.call("DELETE", `/api/devices/${phone.id}`)).status).toBe(200);
    expect(ChangesResponse.parse(await (await waiting).json()).changed).toBe(true);
    expect(await names()).toEqual(["PC"]);
  });

  it("hear of a new one", async () => {
    const { pair, pc, newCode } = await setupTwo();
    const { code } = await newCode();
    const { version } = ChangesResponse.parse(
      await (await pc.call("GET", "/api/changes?since=")).json(),
    );
    const waiting = pc.call("GET", `/api/changes?since=${version}`);
    expect((await pair(code, "phone", "Tablet")).status).toBe(200);
    expect(ChangesResponse.parse(await (await waiting).json()).changed).toBe(true);
  });
});

describe("CORS", () => {
  it("covers /healthz for the Tauri origin", async () => {
    const { app } = setup();
    const res = await app.request("/healthz", { headers: { Origin: "http://tauri.localhost" } });
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("http://tauri.localhost");
  });
});

describe("body limit", () => {
  it("rejects oversized JSON with 413", async () => {
    const { app } = setup();
    const res = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: "x", name: "x".repeat(MAX_JSON_BODY_BYTES), kind: "phone" }),
    });
    expect(res.status).toBe(413);
    expect(ErrorResponse.parse(await res.json()).error).toBe("payload_too_large");
  });
});

describe("unknown routes", () => {
  it("return a JSON 404", async () => {
    const { app } = setup();
    const res = await app.request("/api/nope");
    expect(res.status).toBe(404);
    expect(ErrorResponse.parse(await res.json()).error).toBe("not_found");
  });
});
