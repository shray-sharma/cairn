import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  ExtraDownload,
  ExtraDownloads,
  JournalEntry,
  PairResponse,
  ServerInfo,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { download, type DownloadOptions } from "./download.ts";
import { Extra, type ExtraOptions, type Part } from "./extra.ts";
import { silentLog, testConnection } from "./test-helpers.ts";
import { transcriptionsIdle } from "./voice.ts";

const CONTENT = randomBytes(300_000);
const sha256 = (content: Buffer) => createHash("sha256").update(content).digest("hex");
const tempDir = () => mkdtempSync(path.join(tmpdir(), "cairn-extra-"));

type Reply = (req: IncomingMessage, res: ServerResponse) => void;

/** Sends what's asked for of CONTENT, breaking off after `most` bytes. */
const send =
  (most = Infinity, content = CONTENT): Reply =>
  (req, res) => {
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    const rest = content.subarray(from);
    res.writeHead(from > 0 ? 206 : 200, { "Content-Length": rest.length });
    if (most >= rest.length) res.end(rest);
    else res.write(rest.subarray(0, most), () => setTimeout(() => res.destroy(), 20));
  };
/** Sends `most` bytes of what's asked for, and hangs up once they've `arrived`. */
const sendPart =
  (most: number, arrived: (bytes: number) => Promise<void>): Reply =>
  (req, res) => {
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
    res.writeHead(from > 0 ? 206 : 200, { "Content-Length": CONTENT.length - from });
    res.write(CONTENT.subarray(from, from + most));
    void arrived(from + most).then(() => res.destroy());
  };
const status =
  (code: number): Reply =>
  (_, res) =>
    res.writeHead(code).end("no");

/** Sends the start, then nothing more. */
const silent: Reply = (_, res) => {
  res.writeHead(200, { "Content-Length": CONTENT.length });
  res.write(CONTENT.subarray(0, 10_000));
};

/** A server that answers each request in its own way, the last one from then on. */
async function host(...replies: Reply[]) {
  const ranges: (string | undefined)[] = [];
  const server = createServer((req, res) => {
    ranges.push(req.headers.range);
    (replies[ranges.length - 1] ?? replies.at(-1)!)(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/file`;
  return { url, ranges, remote: { url, size: CONTENT.length, sha256: sha256(CONTENT) } };
}

const options = (more: Partial<DownloadOptions> = {}): DownloadOptions => ({
  signal: new AbortController().signal,
  onProgress: () => {},
  retryMs: [0, 0],
  ...more,
});

describe("downloading a file", () => {
  it("goes on where the connection broke off", async () => {
    const progress: number[] = [];
    const arrived = (bytes: number) => vi.waitFor(() => expect(progress).toContain(bytes), 10_000);
    const { remote, ranges } = await host(
      sendPart(100_000, arrived),
      sendPart(50_000, arrived),
      send(),
    );
    const file = path.join(tempDir(), "file");
    await download(remote, file, options({ onProgress: (bytes) => progress.push(bytes) }));
    expect(readFileSync(file).equals(CONTENT)).toBe(true);
    expect(ranges).toEqual([undefined, "bytes=100000-", "bytes=150000-"]);
    expect(progress.at(-1)).toBe(CONTENT.length);
  });

  it("starts over when what's there turns out to be damaged, once", async () => {
    const good = await host(send());
    const file = path.join(tempDir(), "file");
    writeFileSync(file, Buffer.alloc(1000));
    await download(good.remote, file, options());
    expect(readFileSync(file).equals(CONTENT)).toBe(true);
    expect(good.ranges).toEqual(["bytes=1000-", undefined]);

    const bad = await host(send(Infinity, randomBytes(CONTENT.length)));
    const other = path.join(tempDir(), "file");
    await expect(download(bad.remote, other, options())).rejects.toMatchObject({
      problem: "damaged",
    });
    expect(bad.ranges).toHaveLength(2);
    expect(existsSync(other)).toBe(false);
  });

  it("tells a lost connection from a file that's gone", async () => {
    const busy = await host(status(503));
    const file = path.join(tempDir(), "file");
    await expect(download(busy.remote, file, options())).rejects.toMatchObject({
      problem: "offline",
    });
    expect(busy.ranges.length).toBeGreaterThan(1);
    const gone = await host(status(404));
    await expect(download(gone.remote, file, options())).rejects.toMatchObject({ problem: "gone" });
    expect(gone.ranges).toHaveLength(1);
  });

  it("gives up on a connection that stopped sending, and stops when asked", async () => {
    const { remote, ranges } = await host(silent, send());
    const file = path.join(tempDir(), "file");
    await download(remote, file, options({ stalledMs: 100 }));
    expect(ranges).toEqual([undefined, "bytes=10000-"]);

    const never = await host(silent);
    const stop = new AbortController();
    const running = download(never.remote, path.join(tempDir(), "file"), {
      ...options({ signal: stop.signal }),
      onProgress: () => stop.abort(new Error("stopped")),
    });
    await expect(running).rejects.toThrow("stopped");
  });
});

type Setup = Partial<ExtraOptions> & { url: string };

function newExtra({ url, ...more }: Setup) {
  const remote = { url, size: CONTENT.length, sha256: sha256(CONTENT), disk: 400_000 };
  const parts: Part[] = [
    {
      ...remote,
      name: "program-1",
      unpack: async (archive, to) => writeFileSync(path.join(to, "run"), readFileSync(archive)),
    },
    { ...remote, name: "model-1" },
  ];
  const extra = new Extra({
    id: "voice",
    dir: tempDir(),
    parts,
    ram: 1000,
    test: async () => {},
    whenIdle: (task) => task(),
    freeSpace: async () => 1e12,
    log: silentLog,
    ...more,
  });
  const states: string[] = [];
  extra.onChange(() => states.push(extra.status().state));
  return { extra, states, parts };
}

describe("an extra", () => {
  it("downloads its parts, tries them, and is still on after a restart", async () => {
    const { url } = await host(send());
    const dir = tempDir();
    const tried: string[] = [];
    const { extra, states } = newExtra({
      url,
      dir,
      test: async (file) => {
        tried.push(...["program-1/run", "model-1"].filter((name) => existsSync(file(name))));
      },
    });
    expect(ExtraDownload.parse(extra.status())).toEqual({
      id: "voice",
      state: "off",
      size: 600_000,
      done: 0,
      disk: 800_000,
      ram: 1000,
      problem: null,
    });
    extra.start();
    expect(extra.coming).toBe(true);
    await extra.idle();
    expect(states).toEqual(["downloading", "on"]);
    expect(extra.status().done).toBe(600_000);
    expect(tried).toEqual(["program-1/run", "model-1"]);
    expect(readdirSync(dir).toSorted()).toEqual(["extra.json", "model-1", "program-1"]);
    expect(newExtra({ url, dir }).extra.on).toBe(true);
  });

  it("goes on by itself after a restart, and when the connection is back", async () => {
    const dir = tempDir();
    const nothing = await host(status(503));
    const { extra, states } = newExtra({ url: nothing.url, dir, retryMs: [0] });
    extra.start();
    await extra.idle();
    expect(states).toEqual(["downloading", "failed"]);
    expect(extra.status().problem).toBe("offline");
    expect(extra.coming).toBe(true);

    const back = await host(send());
    const again = newExtra({ url: back.url, dir });
    expect(again.extra.status().state).toBe("downloading");
    await again.extra.idle();
    expect(again.extra.on).toBe(true);

    let at = Date.parse("2027-01-11T15:00:00.000Z");
    const now = () => new Date(at);
    extra.tick(now);
    at += 4 * 60_000;
    extra.tick(now);
    expect(extra.status().state).toBe("failed");
    at += 60_000;
    extra.tick(now);
    expect(extra.status().state).not.toBe("failed");
    await extra.idle();
  });

  it("deletes its files when it's removed, in use or not", async () => {
    const { url } = await host(send());
    const dir = tempDir();
    const inUse = Promise.withResolvers<void>();
    const { extra } = newExtra({ url, dir, whenIdle: (task) => inUse.promise.then(task) });
    extra.start();
    await extra.idle();
    extra.remove();
    expect(extra.on).toBe(false);
    expect(existsSync(path.join(dir, "model-1"))).toBe(true);
    inUse.resolve();
    await extra.idle();
    expect(readdirSync(dir)).toEqual(["extra.json"]);
    expect(newExtra({ url, dir }).extra.status().state).toBe("off");
  });

  it("can be stopped halfway, and started again right away", async () => {
    const { url } = await host(send(1000), send());
    const { extra, states } = newExtra({ url });
    extra.start();
    await expect.poll(() => extra.status().done).toBe(1000);
    extra.remove();
    extra.start();
    await extra.idle();
    expect(states).toEqual(["downloading", "off", "downloading", "on"]);
  });

  it("says why it can't be used", async () => {
    const { url, ranges } = await host(send());
    const full = newExtra({ url, freeSpace: async () => 500_000_000 });
    full.extra.start();
    await full.extra.idle();
    expect(full.extra.status()).toMatchObject({ state: "failed", problem: "no_space" });
    expect(ranges).toEqual([]);

    const broken = newExtra({ url, test: () => Promise.reject(new Error("no such instruction")) });
    broken.extra.start();
    await broken.extra.idle();
    expect(broken.extra.status()).toMatchObject({
      state: "failed",
      problem: "doesnt_run",
      done: 600_000,
    });
    expect(broken.extra.coming).toBe(false);
  });

  it("downloads only what a newer Cairn changed", async () => {
    const { url, ranges } = await host(send());
    const dir = tempDir();
    const first = newExtra({ url, dir });
    first.extra.start();
    await first.extra.idle();
    const parts = first.parts.map((p) => (p.name === "model-1" ? { ...p, name: "model-2" } : p));
    const { extra } = newExtra({ url, dir, parts });
    expect(extra.status().state).toBe("downloading");
    await extra.idle();
    expect(ranges).toHaveLength(3);
    expect(readdirSync(dir).toSorted()).toEqual(["extra.json", "model-2", "program-1"]);
  });
});

describe("extras in the app", () => {
  const START = new Date("2027-01-11T15:00:00.000Z");
  const LONG = `${"word ".repeat(90)}end.`;

  async function setup(withVoice = true) {
    const conn = testConnection();
    const { url } = await host(send());
    const { extra } = newExtra({ url });
    const voice = {
      extra,
      transcribe: async () => ({ text: "Went for a walk.", durationS: 12, model: "parakeet" }),
      toOgg: async () => Buffer.from("in Ogg"),
    };
    const points = {
      extra: newExtra({ url: (await host(send())).url, id: "key_points" }).extra,
      summarize: async () => ["Went for a walk"],
    };
    const app = createApp({
      db: conn.db,
      log: silentLog,
      corsOrigins: [],
      now: () => START,
      dataDir: tempDir(),
      ...(withVoice ? { voice, points } : {}),
    });
    const { code } = createPairingCode(conn.db, START);
    const paired = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: "phone", kind: "phone" }),
    });
    const { token } = PairResponse.parse(await paired.json());
    const call = (method: string, route: string, body?: unknown) =>
      app.request(route, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const record = async (id: string) =>
      JournalEntry.parse(
        await (
          await call("POST", "/api/journal", {
            id,
            recorded_at: START.toISOString(),
            duration_s: 12,
            media_type: "audio/webm",
            data: Buffer.from("not really opus").toString("base64"),
          })
        ).json(),
      );
    const entries = async () => {
      const { entries: list } = (await (await call("GET", "/api/journal")).json()) as {
        entries: JournalEntry[];
      };
      return list.map((e) => `${e.id} ${e.status} ${e.text}`.trim()).toSorted();
    };
    const info = async () => ServerInfo.parse(await (await call("GET", "/api/server")).json());
    return { call, record, entries, info, extra, points };
  }

  it("turns on from an app, and then reads what was recorded before", async () => {
    const { call, record, entries, info, extra } = await setup();
    expect((await info()).voice_available).toBe(true);
    expect((await info()).extras.voice).toBe(false);
    // A phone can have recorded it while there was voice. It's kept.
    expect((await record("entry-01")).status).toBe("failed");

    const started = await call("POST", "/api/extras/voice/download");
    expect(ExtraDownload.parse(await started.json()).state).toBe("downloading");
    expect((await record("entry-02")).status).toBe("transcribing");
    await extra.idle();
    expect((await info()).extras.voice).toBe(true);
    await expect
      .poll(entries)
      .toEqual(["entry-01 done Went for a walk.", "entry-02 done Went for a walk."]);
    const listed = ExtraDownloads.parse(await (await call("GET", "/api/extras")).json());
    expect(listed.extras.map(({ id, state }) => [id, state])).toEqual([
      ["voice", "on"],
      ["key_points", "off"],
    ]);
  });

  it("writes key points once they're turned on, also for entries from before", async () => {
    const { call, info, points } = await setup();
    const type = (id: string) =>
      call("POST", "/api/journal/typed", { id, written_at: START.toISOString(), text: LONG });
    const keyPoints = async () => {
      const { entries } = (await (await call("GET", "/api/journal")).json()) as {
        entries: JournalEntry[];
      };
      return Object.fromEntries(entries.map((e) => [e.id, e.key_points]));
    };
    await type("typed-01");
    expect(await info()).toMatchObject({
      key_points_available: true,
      extras: { key_points: false, voice: false },
    });
    await call("POST", "/api/extras/key_points/download");
    await points.extra.idle();
    expect((await info()).extras).toMatchObject({ key_points: true, voice: false });
    await type("typed-02");
    const both = { "typed-01": ["Went for a walk"], "typed-02": ["Went for a walk"] };
    await expect.poll(keyPoints).toEqual(both);

    // What's written stays, and new entries go without.
    await call("DELETE", "/api/extras/key_points");
    await type("typed-03");
    await points.extra.idle();
    await transcriptionsIdle();
    expect(await keyPoints()).toEqual({ ...both, "typed-03": null });
    expect((await info()).extras.key_points).toBe(false);
  });

  it("removes voice and keeps every entry and recording", async () => {
    const { call, record, entries, info, extra } = await setup();
    await call("POST", "/api/extras/voice/download");
    await extra.idle();
    await record("entry-01");
    await expect.poll(entries).toEqual(["entry-01 done Went for a walk."]);
    const removed = await call("DELETE", "/api/extras/voice");
    expect(ExtraDownload.parse(await removed.json()).state).toBe("off");
    expect((await info()).extras.voice).toBe(false);
    expect(await entries()).toEqual(["entry-01 done Went for a walk."]);
    expect((await call("GET", "/api/audio/entry-01")).status).toBe(200);
    expect((await call("POST", "/api/journal/entry-01/retranscribe")).status).toBe(409);
    await extra.idle();
  });

  it("doesn't leave an entry waiting for a download that was stopped", async () => {
    const { call, record, entries, extra } = await setup();
    await call("POST", "/api/extras/voice/download");
    await record("entry-01");
    await call("DELETE", "/api/extras/voice");
    expect(await entries()).toEqual(["entry-01 failed"]);
    await extra.idle();
  });

  it("isn't offered where it can't be downloaded", async () => {
    const { call, info } = await setup(false);
    expect(await info()).toMatchObject({ voice_available: false, key_points_available: false });
    expect(await (await call("GET", "/api/extras")).json()).toEqual({ extras: [] });
    expect((await call("POST", "/api/extras/voice/download")).status).toBe(404);
    expect((await call("DELETE", "/api/extras/voice")).status).toBe(404);
    expect((await call("POST", "/api/extras/other/download")).status).toBe(400);
  });
});
