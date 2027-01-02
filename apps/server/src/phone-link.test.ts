import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { runInNewContext } from "node:vm";
import { TLSSocket } from "node:tls";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChangesResponse,
  ErrorResponse,
  PairResponse,
  PhoneLink,
  ServerInfo,
  type DeviceKind,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { loadCertificate } from "./certificate.ts";
import { activeDevices, createPairingCode, revokeDevice } from "./devices.ts";
import { HomePort, serveHomeNetwork } from "./home-network.ts";
import { readPhoneApp } from "./phone-app.ts";
import { chooseAddress, PhoneLinks, waysIn } from "./phone-link.ts";
import { COMPUTER_SCRIPT, openPage, phonePageListener, SCRIPT } from "./phone-page.ts";
import { withProof } from "./tokens.ts";
import { testConnection } from "./test-helpers.ts";

const NAME = "DESKTOP-7Q2K";
const APK = Buffer.alloc(300_000, "cairn");
const ABOUT = { id: "app.cairn.planner", version_code: 1_000_000, version: "1.0.0" };

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0).toReversed()) undo();
});

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "cairn-phone-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5 }));
  return dir;
}

function appFolder(about: string | null = JSON.stringify(ABOUT)) {
  const dir = tempDir();
  if (about !== null) writeFileSync(path.join(dir, "app.json"), about);
  writeFileSync(path.join(dir, "cairn.apk"), APK);
  return dir;
}

type Options = {
  onDemand?: boolean;
  phoneAppDir?: string | undefined;
  port?: number;
  address?: string | null;
  silentMs?: number;
  /** As in a container, where any PC may set the server up. */
  inContainer?: boolean;
};

/** A server whose home network is this computer only, so nothing listens on a real one. */
function setup(options: Options = {}) {
  const { db } = testConnection();
  const {
    onDemand = false,
    phoneAppDir,
    port = 0,
    address = "127.0.0.1",
    silentMs = 5000,
    inContainer = false,
  } = options;
  const certificates = tempDir();
  let current = new Date("2027-01-11T15:00:00.000Z");
  const now = () => current;
  const lines: string[] = [];
  const write = (msg: string, fields?: object) => {
    lines.push(JSON.stringify({ msg, ...fields }));
  };
  const log = { info: write, warn: write, error: write };

  /** The server, as after a start. */
  const start = () => {
    const home: HomePort = new HomePort({
      db,
      log,
      onDemand,
      serve: () =>
        serveHomeNetwork({
          fetch: app.fetch,
          port,
          certificate: loadCertificate(certificates, now()),
          page: phonePageListener({
            isOpen: phoneLinks.isOpen,
            name: NAME,
            app: () => readPhoneApp(phoneAppDir),
            inContainer,
          }),
          log,
          hostname: "127.0.0.1",
          addresses: () => ["127.0.0.1"],
          silentMs,
        }),
    });
    const phoneLinks = new PhoneLinks({ db, home, now, address: () => Promise.resolve(address) });
    const app = createApp({
      db,
      log,
      corsOrigins: [],
      now,
      name: NAME,
      phoneAppDir,
      phoneLinks,
      homeNetwork: () => home.info(),
    });
    home.start();
    cleanup.push(() => home.close());
    return { app, home };
  };
  const server = start();

  const pair = (code: string, kind: DeviceKind) =>
    server.app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "Device", kind }),
    });
  const join = async (kind: DeviceKind) => {
    const paired = await pair(createPairingCode(db, now()).code, kind);
    return PairResponse.parse(await paired.json()).token;
  };
  const pc = { incoming: { socket: { remoteAddress: "127.0.0.1" } } };
  const ask = async (token: string, headers: Record<string, string> = {}, env: object = pc) =>
    server.app.request(
      "/api/phone-link",
      { method: "POST", headers: { Authorization: `Bearer ${token}`, ...headers } },
      env,
    );
  /** Asks for a link on the PC, and takes it apart. */
  const link = async (token: string) => {
    const { url, expires_at } = PhoneLink.parse(await (await ask(token)).json());
    const [, code = "", hash = ""] = /#(.+)\.(.+)$/.exec(url) ?? [];
    return { url, base: url.split("#")[0] ?? "", code, hash, expires_at };
  };
  return {
    ...server,
    db,
    start,
    pair,
    join,
    ask,
    link,
    lines,
    now,
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

type Answer = { status: number; headers: http.IncomingHttpHeaders; body: Buffer; sha256: string };

function request(url: string, options: https.RequestOptions = {}, body?: Buffer): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const mod = url.startsWith("https:") ? https : http;
    const req = mod.request(url, { rejectUnauthorized: false, agent: false, ...options }, (res) => {
      const certificate =
        res.socket instanceof TLSSocket ? res.socket.getPeerCertificate().raw : Buffer.alloc(0);
      const parts: Buffer[] = [];
      res.on("data", (part: Buffer) => parts.push(part));
      res.on("end", () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(parts),
          sha256: createHash("sha256").update(certificate).digest("hex"),
        }),
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

/** What a connection gets back for these bytes, sent one after the other, until it's closed. */
function raw(port: number, parts: Buffer[]): Promise<string> {
  return new Promise((resolve) => {
    let got = "";
    const socket = net.connect({ port, host: "127.0.0.1", noDelay: true }, () => {
      void (async () => {
        for (const part of parts) {
          await new Promise((next) => {
            socket.write(part, next);
          });
          await new Promise((next) => {
            setTimeout(next, 1);
          });
        }
      })();
    });
    socket.on("data", (data) => (got += data.toString("latin1")));
    socket.on("error", () => {});
    socket.on("close", () => resolve(got));
  });
}

const portOf = (url: string) => Number(new URL(url).port);
const text = (answer: Answer) => answer.body.toString("utf8");

describe("one port for HTTPS and the page", () => {
  it("answers both, and the API over TLS only", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const token = await s.join("desktop");
    const { base, hash } = await s.link(token);
    const tls = base.replace("http:", "https:");
    const health = await request(`${tls}healthz`);
    expect(health.status).toBe(200);
    expect(Buffer.from(health.sha256, "hex").toString("base64url")).toBe(hash);
    expect((await request(base)).status).toBe(200);

    const headers = { Authorization: `Bearer ${token}` };
    expect((await request(`${tls}api/devices/me`, { headers })).status).toBe(200);
    for (const url of ["api/devices/me", "api/today", "healthz", "openapi.json", "api/pair", "x"]) {
      const answer = await request(`${base}${url}`, { headers });
      expect([answer.status, text(answer)]).toEqual([404, "Not found"]);
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS"]) {
      expect((await request(base, { method, headers })).status).toBe(404);
    }
    // The page isn't there over TLS.
    expect((await request(tls)).status).toBe(404);
    expect((await request(base, { method: "HEAD" })).body).toHaveLength(0);
  });

  it("closes a connection that stays silent, and survives garbage", async () => {
    const s = setup({ silentMs: 100 });
    const { base } = await s.link(await s.join("desktop"));
    const port = portOf(base);
    expect(await raw(port, [])).toBe("");
    expect(await raw(port, [Buffer.from([0, 1, 2, 3, 255])])).toMatch(/^HTTP\/1\.1 400 /);
    // It starts as TLS does, then doesn't go on like it.
    expect(await raw(port, [Buffer.from([0x16]), Buffer.alloc(200, 7)])).not.toContain("HTTP");
    expect((await request(base)).status).toBe(200);
  });

  it("takes a request one byte at a time", async () => {
    const s = setup();
    const { base } = await s.link(await s.join("desktop"));
    const bytes = Buffer.from("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n");
    const got = await raw(
      portOf(base),
      [...bytes].map((byte) => Buffer.from([byte])),
    );
    expect(got).toMatch(/^HTTP\/1\.1 200 /);
    expect(got).toContain("Connect the app");
  });

  it("drops a plain request that never ends", async () => {
    const s = setup({ silentMs: 100 });
    const { base } = await s.link(await s.join("desktop"));
    expect(await raw(portOf(base), [Buffer.from("GET / HTTP/1.1\r\n")])).toMatch(/ 408 /);
  });

  it("serves several devices at once, large requests and one that waits", async () => {
    const s = setup();
    const token = await s.join("desktop");
    const phone = await s.join("phone");
    const { base } = await s.link(token);
    const tls = base.replace("http:", "https:");
    const headers = { Authorization: `Bearer ${phone}`, "Content-Type": "application/json" };
    const first = await request(`${tls}api/changes?since=`, { headers });
    const { version } = ChangesResponse.parse(JSON.parse(text(first)));
    const waiting = request(`${tls}api/changes?since=${version}`, { headers });

    // Read whole before it's refused: there's no transcriber here.
    const recording = Buffer.from(JSON.stringify({ audio: "A".repeat(13 * 1024 * 1024) }));
    const many = Array.from({ length: 40 }, (_, i) =>
      i % 2 ? request(`${tls}healthz`) : request(base),
    );
    const upload = request(`${tls}api/journal`, { method: "POST", headers }, recording);
    expect(new Set((await Promise.all(many)).map((a) => a.status))).toEqual(new Set([200]));
    expect((await upload).status).toBe(400);

    await request(
      `${tls}api/settings`,
      { method: "PATCH", headers: { ...headers, Authorization: `Bearer ${token}` } },
      Buffer.from("{}"),
    );
    expect(ChangesResponse.parse(JSON.parse(text(await waiting))).changed).toBe(true);
  }, 20_000);
});

describe("a home network that's off until there's a phone", () => {
  it("is turned on by the first link, and stays on after a restart", async () => {
    const s = setup({ onDemand: true });
    expect(s.home.listening()).toBeNull();
    expect(s.start().home.listening()).toBeNull();
    const { base } = await s.link(await s.join("desktop"));
    expect(s.home.listening()?.port).toBe(portOf(base));
    expect(s.home.info().urls).toHaveLength(1);

    const restarted = s.start();
    await vi.waitFor(() => expect(restarted.home.listening()).not.toBeNull());
    // It only listens: the page was closed by the restart.
    const url = `http://127.0.0.1:${restarted.home.listening()?.port}/`;
    expect(text(await request(url))).toContain("This page has closed.");
  });

  it("is on from the start for the phones of a server that moved here", async () => {
    const s = setup({ onDemand: true });
    await s.join("phone");
    const moved = s.start();
    await vi.waitFor(() => expect(moved.home.listening()).not.toBeNull());

    // Not for a PC, or for a phone that was removed.
    await s.join("desktop");
    for (const { id, kind } of activeDevices(s.db)) {
      if (kind === "phone") revokeDevice(s.db, id, s.now());
    }
    expect(s.start().home.listening()).toBeNull();
  });

  it("stays off when the port is taken, until it's free", async () => {
    const other = net.createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => other.once("listening", resolve));
    const s = setup({ onDemand: true, port: (other.address() as AddressInfo).port });
    const token = await s.join("desktop");
    const refused = await s.ask(token);
    expect(refused.status).toBe(409);
    expect(ErrorResponse.parse(await refused.json()).error).toBe("port_taken");
    expect(s.start().home.listening()).toBeNull();

    await new Promise((resolve) => other.close(resolve));
    expect((await s.ask(token)).status).toBe(200);
  });

  it("isn't turned on without a network, or for two links twice", async () => {
    const none = setup({ onDemand: true, address: null });
    const refused = await none.ask(await none.join("desktop"));
    expect(refused.status).toBe(409);
    expect(ErrorResponse.parse(await refused.json()).error).toBe("no_network");
    expect(none.home.listening()).toBeNull();

    const s = setup({ onDemand: true });
    const token = await s.join("desktop");
    const both = await Promise.all([s.link(token), s.link(token)]);
    expect(both[0].base).toBe(both[1].base);
  });
});

describe("POST /api/phone-link", () => {
  it("is for any PC, but not for a phone", async () => {
    const s = setup({ onDemand: true });
    const elsewhere = { incoming: { socket: { remoteAddress: "192.168.1.30" } } };
    const refused = await s.ask(await s.join("phone"), {}, elsewhere);
    expect(refused.status).toBe(403);
    expect(ErrorResponse.parse(await refused.json()).error).toBe("only_on_a_pc");
    expect(s.home.listening()).toBeNull();
    const pc = await s.join("desktop");
    expect((await s.ask(pc, {}, elsewhere)).status).toBe(200);
    expect((await s.ask(pc, { "X-Forwarded-For": "100.64.0.2" })).status).toBe(200);
  });

  it("gives the address and the code to type, too", async () => {
    const s = setup();
    const answer = PhoneLink.parse(await (await s.ask(await s.join("desktop"))).json());
    const port = s.home.listening()?.port ?? 0;
    const sha256 = s.home.listening()?.sha256 ?? "";
    expect(answer.address).toBe(`127.0.0.1:${port}`);
    // The one in the link, with a group that says which certificate is the server's.
    const inLink = /#(\w{4})(\w{4})\./.exec(answer.url);
    expect(answer.code).toBe(withProof(`${inLink?.[1]}-${inLink?.[2]}`, sha256));
    expect(answer.code).toMatch(/^\w{4}-\w{4}-\w{4}$/);
    expect((await s.pair(answer.code!.toLowerCase(), "desktop")).status).toBe(200);
    // Without a port when it's the usual one.
    expect(waysIn("192.168.1.50", { port: 4182, sha256 }, "K7QM-3XRD").address).toBe(
      "192.168.1.50",
    );
  });

  it("gives a code that connects a phone, for 10 minutes", async () => {
    const s = setup();
    const token = await s.join("desktop");
    const { url, code, expires_at } = await s.link(token);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/#[2-9A-HJKMNP-TV-Z]{8}\.[\w-]{43}$/);
    expect(Date.parse(expires_at) - s.now().getTime()).toBe(600_000);
    expect((await s.pair(code, "phone")).status).toBe(200);
  });
});

const isOpen = async (base: string) => {
  const page = text(await request(base));
  const apk = (await request(`${base}cairn.apk`)).status;
  expect(apk).toBe(page.includes("Download") ? 200 : 404);
  return page.includes('id="connect"');
};

describe("the page", () => {
  it("closes when the code is used", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const { base, code } = await s.link(await s.join("desktop"));
    expect(await isOpen(base)).toBe(true);
    await s.pair(code, "phone");
    expect(await isOpen(base)).toBe(false);
  });

  it("closes after 10 minutes", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const { base } = await s.link(await s.join("desktop"));
    s.advance(599_999);
    expect(await isOpen(base)).toBe(true);
    s.advance(1);
    expect(await isOpen(base)).toBe(false);
  });

  it("is for the newest link only", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const token = await s.join("desktop");
    const first = await s.link(token);
    const second = await s.link(token);
    expect((await s.pair(first.code, "phone")).status).toBe(401);
    expect(await isOpen(second.base)).toBe(true);
    expect((await s.pair(second.code, "phone")).status).toBe(200);
  });

  it("is closed while nobody asked for one", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    await vi.waitFor(() => expect(s.home.listening()).not.toBeNull());
    const page = text(await request(`http://127.0.0.1:${s.home.listening()?.port}/`));
    expect(page).toContain("This page has closed.");
    expect(page).toContain("On the PC, open Settings &gt; Devices and choose Add a device.");
    expect(page).not.toContain(NAME);
  });

  it("never has the code, and neither has a log line", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const { base, code, hash } = await s.link(await s.join("desktop"));
    const answer = await request(`${base}?no-app`);
    expect(answer.status).toBe(200);
    await s.pair(code, "phone");
    const dashed = `${code.slice(0, 4)}-${code.slice(4)}`;
    for (const place of [text(answer), JSON.stringify(answer.headers), s.lines.join("\n")]) {
      for (const secret of [code, dashed, hash]) expect(place).not.toContain(secret);
    }
    expect(s.lines.length).toBeGreaterThan(1);
  });

  it("asks nobody for anything else, and allows only its own script", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const { base } = await s.link(await s.join("desktop"));
    const answer = await request(base);
    expect(answer.headers["cache-control"]).toBe("no-store");
    const policy = answer.headers["content-security-policy"] ?? "";
    expect(policy).toMatch(/^default-src 'none'; /);
    expect(policy).not.toContain("unsafe");
    const page = text(answer);
    for (const [tag, rule] of [
      ["script", "script-src"],
      ["style", "style-src"],
    ]) {
      const found = [...page.matchAll(new RegExp(`<${tag}>(.*?)</${tag}>`, "gs"))];
      expect(found).toHaveLength(1);
      const sha = createHash("sha256")
        .update(found[0]?.[1] ?? "")
        .digest("base64");
      expect(policy).toContain(`${rule} 'sha256-${sha}'`);
    }
    expect(page).not.toMatch(/ style=| on\w+=|https?:\/\/[a-z]/i);
  });

  it("opens Cairn in a computer's browser, and says where a container's link comes from", async () => {
    const s = setup({ inContainer: true, phoneAppDir: appFolder() });
    await vi.waitFor(() => expect(s.home.listening()).not.toBeNull());
    const url = `http://127.0.0.1:${s.home.listening()?.port}/`;
    expect(text(await request(url))).toContain("Run <b>docker exec cairn pair</b> on the server");

    await s.link(await s.join("desktop"));
    const on = async (system: string, search = "") => {
      const headers = { "User-Agent": `Mozilla/5.0 (${system}) AppleWebKit/537.36` };
      return text(await request(`${url}${search}`, { headers }));
    };
    const linux = "X11; Linux x86_64";
    for (const system of [
      "Windows NT 10.0; Win64; x64",
      linux,
      "Macintosh; Intel Mac OS X 10_15",
    ]) {
      const page = await on(system);
      expect(page).toContain(`Connect to ${NAME}`);
      expect(page).toContain(COMPUTER_SCRIPT);
      expect(page).toContain("In this browser");
      expect(page).not.toContain("Download");
    }
    expect(await on("Linux; Android 14; K")).toContain("Download");
    // An Android browser that asks for the desktop version.
    expect(await on(linux, "?phone")).toContain("Download");
    expect(await on(linux, "?no-app")).toContain("Download");
  });

  it("shows any PC name as it is", () => {
    const { html } = openPage(`<b>"A" & 'B'</b>`, ABOUT);
    expect(html).toContain("From &#60;b&#62;&#34;A&#34; &#38; &#39;B&#39;&#60;/b&#62;, over your");
    expect(html).not.toContain('<b>"A"');
    expect(html).toContain('data-name="&#60;b&#62;&#34;A&#34; &#38;');
  });

  it("has only Connect without an app", async () => {
    const s = setup();
    const { base } = await s.link(await s.join("desktop"));
    const page = text(await request(base));
    expect(page).toContain('data-app="app.cairn.planner"');
    expect(page).not.toMatch(/Download|Install the app<|Come back|Samsung/);
    expect(page).toContain('class="button main" id="connect"');
    expect((await request(`${base}cairn.apk`)).status).toBe(404);
  });
});

/** As much of an element as the page's script uses. */
const element = (...classes: string[]) => ({
  classes: new Set(classes),
  classList: {} as { add: (name: string) => void; remove: (name: string) => void },
  dataset: { name: NAME, app: ABOUT.id },
  hidden: true,
  href: "",
  textContent: "",
  shown: 0,
  scrollIntoView() {
    this.shown += 1;
  },
  on: {} as Record<string, () => void>,
  addEventListener(name: string, run: () => void) {
    this.on[name] = run;
  },
});

/** A browser with the page open, as far as its script sees one. `kept` is what the browser keeps. */
function browser(kept: Record<string, string>, search = "", hash = `#K7QM4XRT.${"a".repeat(43)}`) {
  const parts = { download: element("main"), connect: element(), note: element() };
  for (const part of Object.values(parts)) {
    part.classList = { add: (c) => part.classes.add(c), remove: (c) => part.classes.delete(c) };
  }
  const events: Record<string, () => void> = {};
  const document = {
    hidden: false,
    getElementById: (id: keyof typeof parts) => parts[id],
    addEventListener: (name: string, run: () => void) => void (events[name] = run),
  };
  const location = { hash, search, host: "192.168.1.20:4182", origin: "http://192.168.1.20:4182" };
  runInNewContext(SCRIPT, { document, location, localStorage: kept, addEventListener: () => {} });
  return {
    ...parts,
    main: () =>
      (["download", "connect"] as const).filter((name) => parts[name].classes.has("main")),
    leaveAndComeBack() {
      document.hidden = true;
      events.visibilitychange?.();
      document.hidden = false;
      events.visibilitychange?.();
    },
  };
}

describe("the page on a computer", () => {
  const HASH = `#K7QM4XRT.${"a".repeat(43)}`;
  /** Where it goes by itself, and where its button goes. */
  const open = (userAgent: string, mouse: boolean) => {
    const button = { href: "" };
    const replace = vi.fn<(url: string) => void>();
    const location = { hash: HASH, host: "192.168.1.20:4182", replace };
    runInNewContext(COMPUTER_SCRIPT, {
      location,
      navigator: { userAgent },
      matchMedia: () => ({ matches: mouse }),
      document: { getElementById: () => Object.assign(button, { addEventListener: () => {} }) },
      addEventListener: () => {},
    });
    return { link: button.href, sentTo: replace.mock.calls.flat() };
  };

  it("opens the same link, encrypted", () => {
    const linux = open("X11; Linux x86_64", true);
    expect(linux).toEqual({ link: `https://192.168.1.20:4182/${HASH}`, sentTo: [] });
  });

  it("is the phone's for an Android browser that says it's Linux", () => {
    expect(open("X11; Linux x86_64", false).sentTo).toEqual([`/?phone${HASH}`]);
    // An iPad, which says it's a Mac.
    expect(open("Macintosh; Intel Mac OS X 10_15_7", false).sentTo).toEqual([]);
  });
});

describe("the page's next step", () => {
  it("is Connect once someone comes back from the download", () => {
    const kept = {};
    const page = browser(kept);
    expect(page.connect.hidden).toBe(false);
    page.leaveAndComeBack();
    expect(page.main()).toEqual(["download"]);
    page.download.on.click?.();
    expect(page.main()).toEqual(["download"]);
    page.leaveAndComeBack();
    expect(page.main()).toEqual(["connect"]);
    expect(page.connect.shown).toBe(1);

    // They scan the code again instead, which opens the page anew.
    const again = browser(kept);
    expect(again.main()).toEqual(["connect"]);
    expect(again.connect.shown).toBe(1);
  });

  it("is Download again when the app isn't there", () => {
    const kept = { downloaded: "1" };
    const page = browser(kept, "?no-app");
    expect(page.main()).toEqual(["download"]);
    expect(page.note.textContent).toBe("Install the app first.");
    expect(kept).toEqual({});
    page.download.on.click?.();
    page.leaveAndComeBack();
    expect(page.main()).toEqual(["connect"]);
    expect(page.note.textContent).toBe("");
  });

  it("is to scan again without a code", () => {
    const page = browser({ downloaded: "1" }, "", "");
    expect(page.connect.hidden).toBe(true);
    expect(page.main()).toEqual(["download"]);
    expect(page.note.textContent).toBe("Scan the code on the PC again.");
  });
});

/** What the server says about the app in a folder. */
const look = async (phoneAppDir: string | undefined) => {
  const s = setup({ phoneAppDir });
  const headers = { Authorization: `Bearer ${await s.join("phone")}` };
  const info = ServerInfo.parse(await (await s.app.request("/api/server", { headers })).json());
  const file = await s.app.request("/api/phone-app", { headers });
  expect(file.status).toBe(info.phone_app ? 200 : 404);
  await file.arrayBuffer();
  return info.phone_app;
};

describe("the Android app", () => {
  it("goes to phones from the open page, and to paired devices", async () => {
    const s = setup({ phoneAppDir: appFolder() });
    const token = await s.join("desktop");
    const { base } = await s.link(token);
    const headers = { Authorization: `Bearer ${token}`, "Accept-Encoding": "gzip" };
    const api = `${base.replace("http:", "https:")}api/phone-app`;
    for (const answer of [await request(`${base}cairn.apk`), await request(api, { headers })]) {
      expect(answer.status).toBe(200);
      expect(answer.headers).toMatchObject({
        "content-type": "application/vnd.android.package-archive",
        "content-length": String(APK.length),
        "content-disposition": 'attachment; filename="Cairn.apk"',
      });
      expect(answer.body.equals(APK)).toBe(true);
    }
    const head = await request(`${base}cairn.apk`, { method: "HEAD" });
    expect(head.headers["content-length"]).toBe(String(APK.length));
    expect((await s.app.request("/api/phone-app")).status).toBe(401);
  });

  it("is in the server's info, unless it isn't there or can't be read", async () => {
    const { id: _, ...shown } = ABOUT;
    expect(await look(appFolder())).toEqual({ ...shown, size: APK.length });
    const empty = tempDir();
    writeFileSync(path.join(empty, "app.json"), JSON.stringify(ABOUT));
    const broken = [
      undefined,
      path.join(empty, "nowhere"),
      empty,
      appFolder(null),
      appFolder("{"),
      appFolder("[]"),
      appFolder(JSON.stringify({ ...ABOUT, version_code: "1" })),
      appFolder(JSON.stringify({ ...ABOUT, id: "app.x;end" })),
    ];
    for (const folder of broken) expect(await look(folder)).toBeNull();
  });
});

const adapter = (address: string, netmask = "255.255.255.0"): NetworkInterfaceInfo[] => [
  { address, netmask, family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: null },
];

describe("chooseAddress", () => {
  const all = {
    "vEthernet (WSL)": adapter("172.20.0.1"),
    "VirtualBox Host-Only Network": adapter("192.168.56.1"),
    "VMware Network Adapter VMnet8": adapter("192.168.80.1"),
    Tailscale: adapter("100.98.1.1", "255.255.255.255"),
    VPN: adapter("10.2.0.2", "255.255.255.255"),
    Ethernet: adapter("192.168.1.20"),
    "Wi-Fi": adapter("192.168.1.21"),
  };

  it("goes by the way out", () => {
    expect(chooseAddress(all, "192.168.1.21")).toBe("192.168.1.21");
    // A virtual switch can have the PC's real address.
    const bridged = { "vEthernet (External)": adapter("192.168.1.9") };
    expect(chooseAddress(bridged, "192.168.1.9")).toBe("192.168.1.9");
  });

  it("takes the first real adapter when that's a VPN's, or there's no way out", () => {
    expect(chooseAddress(all, "10.2.0.2")).toBe("192.168.1.20");
    expect(chooseAddress(all, "100.98.1.1")).toBe("192.168.1.20");
    expect(chooseAddress(all, null)).toBe("192.168.1.20");
  });

  it("has none without a home network", () => {
    const { Ethernet: _, "Wi-Fi": __, ...rest } = all;
    expect(chooseAddress(rest, "10.2.0.2")).toBeNull();
    expect(chooseAddress({}, null)).toBeNull();
  });
});
