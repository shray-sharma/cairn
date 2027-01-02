import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserResponse, Device, DevicesResponse, ErrorResponse, ServerInfo } from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

const LOCAL = "http://localhost:4180";
const HOME = "https://192.168.1.50:4182";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

function pages() {
  const dir = mkdtempSync(path.join(tmpdir(), "cairn-web-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  mkdirSync(path.join(dir, "assets"));
  writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>Cairn</title>");
  writeFileSync(path.join(dir, "assets", "index-C52CIsfT.js"), "export {};");
  writeFileSync(path.join(dir, "assets", "notes.txt"), "not for anyone");
  writeFileSync(path.join(dir, "secret.js"), "not for anyone");
  return dir;
}

function setup(options: { anyPcManages?: boolean; webDir?: string } = {}) {
  const { db } = testConnection();
  const app = createApp({
    db,
    log: silentLog,
    corsOrigins: ["http://tauri.localhost"],
    ...options,
  });
  const code = () => createPairingCode(db, new Date()).code;

  /** A browser with a page of `origin` open. It keeps its cookies, as the server asks. */
  const browser = (origin: string) => {
    const cookies = new Map<string, string>();
    const ask = async (
      url: string,
      method = "GET",
      body?: unknown,
      headers: Record<string, string> = {},
      env?: object,
    ) => {
      const res = await app.request(
        url.startsWith("/") ? `${origin}${url}` : url,
        {
          method,
          headers: {
            "Sec-Fetch-Site": "same-origin",
            ...(method !== "GET" && { Origin: origin }),
            ...(cookies.size > 0 && {
              Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
            }),
            ...(body !== undefined && { "Content-Type": "application/json" }),
            ...headers,
          },
          ...(body !== undefined && { body: JSON.stringify(body) }),
        },
        env,
      );
      for (const line of res.headers.getSetCookie()) {
        const [, name = "", value = ""] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
        if (/Max-Age=0/.test(line)) cookies.delete(name);
        else cookies.set(name, value);
      }
      return res;
    };
    const connect = (withCode = code(), headers = {}) =>
      ask("/api/browser", "POST", { code: withCode, name: "Firefox on Linux" }, headers);
    return { ask, connect, cookies };
  };
  return { app, browser, code };
}

const errorOf = async (res: Response) => ErrorResponse.parse(await res.json()).error;

/** What a connected browser there hears about the server. */
async function serverInfo(options: { anyPcManages?: boolean }, origin: string, env?: object) {
  const { ask, connect } = setup(options).browser(origin);
  await connect();
  const res = await ask("/api/server", "GET", undefined, {}, env);
  return ServerInfo.parse(await res.json());
}

describe("signing a browser in", () => {
  it("trades a code for a cookie that the page can't read", async () => {
    const { browser } = setup();
    const { ask, connect, cookies } = browser(HOME);
    expect((await ask("/api/devices/me")).status).toBe(401);

    const res = await connect();
    expect(res.status).toBe(200);
    const text = await res.clone().text();
    const { device_id } = BrowserResponse.parse(await res.json());
    const [token = ""] = cookies.values();
    expect(token).toHaveLength(43);
    expect(text).not.toContain(token);
    expect(res.headers.getSetCookie()).toEqual([
      `__Host-cairn-4182=${token}; Max-Age=34560000; Path=/; HttpOnly; Secure; SameSite=Strict`,
    ]);

    const me = Device.parse(await (await ask("/api/devices/me")).json());
    expect(me).toMatchObject({ id: device_id, name: "Firefox on Linux", kind: "desktop" });
  });

  it("works without encryption on the same machine only", async () => {
    const { browser } = setup();
    const local = browser(LOCAL);
    const res = await local.connect();
    expect(res.headers.getSetCookie()[0]).toMatch(/^cairn-4180=[\w-]{43}; .*HttpOnly; SameSite=/);
    expect(res.headers.getSetCookie()[0]).not.toContain("Secure");
    expect((await local.ask("/api/devices/me")).status).toBe(200);

    for (const origin of [
      "http://192.168.1.50:4180",
      "http://nas.local",
      "http://localhost.evil.example",
    ]) {
      const refused = await browser(origin).connect();
      expect(refused.status).toBe(403);
      expect(await errorOf(refused)).toBe("not_encrypted");
      expect(refused.headers.getSetCookie()).toEqual([]);
    }
  });

  it("works behind a proxy that encrypts", async () => {
    const { browser } = setup();
    const { ask, connect, cookies } = browser("http://cairn.tailnet.ts.net");
    // The proxy asks over plain HTTP; the browser says what it sees.
    await connect(undefined, { Origin: "https://cairn.tailnet.ts.net" });
    expect([...cookies.keys()]).toEqual(["__Host-cairn-web"]);
    expect((await ask("/api/devices/me")).status).toBe(200);
  });

  it("doesn't mix up two servers on one machine", async () => {
    const { browser } = setup();
    const { ask, connect } = browser(LOCAL);
    await connect();
    expect((await ask("http://localhost:4190/api/devices/me")).status).toBe(401);
  });

  it("takes a code once, and only a right one", async () => {
    const { browser, code } = setup();
    const { connect } = browser(LOCAL);
    const used = code();
    expect((await connect(used)).status).toBe(200);
    for (const wrong of [used, "AAAA-AAAA"]) {
      const res = await connect(wrong);
      expect(res.status).toBe(401);
      expect(await errorOf(res)).toBe("invalid_code");
    }
    for (let i = 0; i < 8; i++) await connect("AAAA-AAAA");
    expect(await errorOf(await connect())).toBe("too_many_attempts");
  });

  it("keeps the cookie as long as Cairn is used", async () => {
    const { browser } = setup();
    const { ask, connect, cookies } = browser(HOME);
    await connect();
    const [token = ""] = cookies.values();
    const again = (await ask("/api/devices/me")).headers.getSetCookie();
    expect(again).toHaveLength(1);
    expect(again[0]).toMatch(
      /^__Host-cairn-4182=.*Max-Age=34560000; .*HttpOnly; Secure; SameSite=Strict/,
    );
    // An app, which has its token itself, gets none.
    const app = await browser(HOME).ask("/api/devices/me", "GET", undefined, {
      Authorization: `Bearer ${token}`,
    });
    expect(app.status).toBe(200);
    expect(app.headers.getSetCookie()).toEqual([]);
  });

  it("ends when the browser disconnects, or is removed elsewhere", async () => {
    const { browser } = setup();
    const first = browser(LOCAL);
    const second = browser(HOME);
    await first.connect();
    const { device_id } = BrowserResponse.parse(await (await second.connect()).json());

    expect((await first.ask(`/api/devices/${device_id}`, "DELETE")).status).toBe(200);
    expect((await second.ask("/api/devices/me")).status).toBe(401);

    const [kept] = [...first.cookies];
    expect((await first.ask("/api/browser", "DELETE")).status).toBe(200);
    expect(first.cookies.size).toBe(0);
    first.cookies.set(kept![0], kept![1]);
    expect((await first.ask("/api/devices/me")).status).toBe(401);
  });
});

describe("a browser's cookie", () => {
  it("is only for the server's own pages", async () => {
    const { browser } = setup();
    const { ask, connect } = browser(LOCAL);
    await connect();
    // Another program's page on this machine, another site, and an address that was typed.
    for (const site of ["same-site", "cross-site", "none"]) {
      const headers = { "Sec-Fetch-Site": site, Origin: "http://localhost:3000" };
      expect((await ask("/api/note", "PUT", { text: "x" }, headers)).status).toBe(401);
      expect((await ask("/api/note", "GET", undefined, headers)).status).toBe(401);
      expect((await connect(undefined, headers)).status).toBe(403);
    }
    expect((await ask("/api/note")).status).toBe(200);
  });

  it("is as safe in a browser that doesn't say where a request is from", async () => {
    const { app, browser } = setup();
    const { connect, cookies } = browser(LOCAL);
    await connect();
    const Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const makeCode = (headers: Record<string, string>) =>
      app.request(`${LOCAL}/api/pairing-codes`, {
        method: "POST",
        headers: { Cookie, Host: "localhost:4180", ...headers },
      });
    for (const headers of [{}, { Origin: "http://localhost:3000" }, { Origin: "null" }]) {
      expect((await makeCode(headers as Record<string, string>)).status).toBe(401);
    }
    expect((await makeCode({ Origin: LOCAL })).status).toBe(200);
  });

  it("lets a browser do what a connected PC may", async () => {
    // In a container any PC may. Otherwise only the one the server is on.
    const any = { can_manage: true, in_container: true };
    expect(await serverInfo({ anyPcManages: true }, HOME)).toMatchObject(any);
    expect(await serverInfo({}, HOME)).toMatchObject({ can_manage: false, in_container: false });
    const here = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
    expect(await serverInfo({}, LOCAL, here)).toMatchObject({ can_manage: true });
  });

  it("shows the browser in the list of devices", async () => {
    const { ask, connect } = setup().browser(LOCAL);
    await connect();
    const { devices } = DevicesResponse.parse(await (await ask("/api/devices")).json());
    expect(devices.map((d) => d.name)).toEqual(["Firefox on Linux"]);
  });
});

describe("Cairn's pages", () => {
  it("come from the server, and only ask it and GitHub", async () => {
    const { app } = setup({ webDir: pages() });
    const res = await app.request("/");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("<title>Cairn</title>");
    expect(res.headers.get("Cache-Control")).toBe("no-cache");
    const policy = res.headers.get("Content-Security-Policy") ?? "";
    expect(policy).toContain("default-src 'none'; script-src 'self'; ");
    expect(policy).toContain(
      "connect-src 'self' https://api.github.com/repos/shray-sharma/cairn/releases/latest; ",
    );
    expect(policy).toContain("frame-ancestors 'self'");
    // Nothing else than that one address, and no code from elsewhere.
    expect(policy.match(/https?:/g)).toHaveLength(1);
    expect(policy).not.toMatch(/unsafe-eval|\*/);

    const script = await app.request("/assets/index-C52CIsfT.js");
    expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("Cache-Control")).toContain("immutable");
    expect(await script.text()).toBe("export {};");
  });

  it("are nothing else in the folder", async () => {
    const { app } = setup({ webDir: pages() });
    const others = [
      "notes.txt",
      "gone.js",
      "..%2Fsecret.js",
      "..%5Csecret.js",
      "%2e%2e%2fsecret.js",
    ];
    for (const name of others) {
      expect((await app.request(`/assets/${name}`)).status).toBe(404);
    }
    expect((await app.request("/secret.js")).status).toBe(404);
  });

  it("aren't there when they weren't built", async () => {
    for (const webDir of [undefined, path.join(tmpdir(), "cairn-nowhere")]) {
      const { app } = setup(webDir ? { webDir } : {});
      expect((await app.request("/")).status).toBe(404);
      expect((await app.request("/assets/index.js")).status).toBe(404);
    }
  });
});
