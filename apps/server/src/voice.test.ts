import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AudioClip, PairResponse, VoiceResponse } from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";
import { deleteExpiredAudio, transcriptionsIdle, type ToOgg, type Transcriber } from "./voice.ts";

const START = new Date("2027-01-11T15:00:00.000Z");
const CLIP = Buffer.from("not really opus").toString("base64");

async function setup(transcribe?: Transcriber, toOgg?: ToOgg) {
  const conn = testConnection();
  const dataDir = mkdtempSync(path.join(tmpdir(), "cairn-voice-"));
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: [],
    now: () => START,
    dataDir,
    ...(transcribe ? { transcribe } : {}),
    ...(toOgg ? { toOgg } : {}),
  });
  const { code } = createPairingCode(conn.db, START);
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
  return { conn, dataDir, call };
}

const fake =
  (durationS: number, calls: string[] = []): Transcriber =>
  async (clipPath) => {
    calls.push(clipPath);
    return { text: "Felt tired, the walk helped.", durationS, model: "large-v3-turbo" };
  };

describe("voice", () => {
  it("transcribes a clip once, keeps the file, and suggests keeping long ones", async () => {
    const calls: string[] = [];
    const { call, dataDir } = await setup(fake(75, calls));
    const body = { id: "clip-0001", media_type: "audio/webm", data: CLIP };
    const res = await call("POST", "/api/voice", body);
    expect(res.status).toBe(200);
    expect(VoiceResponse.parse(await res.json())).toEqual({
      audio_id: "clip-0001",
      text: "Felt tired, the walk helped.",
      duration_s: 75,
      suggested_keep: true,
    });
    expect(readdirSync(path.join(dataDir, "audio"))).toEqual(["clip-0001.webm"]);
    // A replay returns the stored transcript without transcribing it again.
    expect((await call("POST", "/api/voice", body)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it("leaves um and uh out of the note", async () => {
    const { call } = await setup(async () => ({
      text: "Um, tired. Uh, the walk helped.",
      durationS: 5,
      model: "parakeet",
    }));
    const body = { id: "clip-0001", media_type: "audio/webm", data: CLIP };
    const res = await call("POST", "/api/voice", body);
    expect(VoiceResponse.parse(await res.json()).text).toBe("Tired. The walk helped.");
  });

  it("keeps a clip for good, or lets it go after 7 days", async () => {
    const { call, conn, dataDir } = await setup(fake(12));
    await call("POST", "/api/voice", { id: "clip-0001", media_type: "audio/ogg", data: CLIP });
    const kept = AudioClip.parse(
      await (await call("PATCH", "/api/audio/clip-0001", { keep: true })).json(),
    );
    expect(kept.delete_after).toBeNull();
    const day = 24 * 60 * 60 * 1000;
    expect(deleteExpiredAudio(conn.db, dataDir, new Date(START.getTime() + 30 * day))).toBe(0);

    await call("PATCH", "/api/audio/clip-0001", { keep: false });
    const file = path.join(dataDir, "audio", "clip-0001.ogg");
    expect(deleteExpiredAudio(conn.db, dataDir, new Date(START.getTime() + 6 * day))).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(deleteExpiredAudio(conn.db, dataDir, new Date(START.getTime() + 7 * day + 1))).toBe(1);
    expect(existsSync(file)).toBe(false);
    expect((await call("PATCH", "/api/audio/clip-0001", { keep: true })).status).toBe(404);
  });

  it("hands a recording out in Ogg when asked, and as it is if that fails", async () => {
    const converted: string[] = [];
    const { call } = await setup(fake(12), async (file) => {
      converted.push(path.basename(file));
      if (converted.length > 1) throw new Error("no ffmpeg");
      return Buffer.from("in Ogg");
    });
    const add = (id: string, media_type: string) =>
      call("POST", "/api/voice", { id, media_type, data: CLIP });
    await add("clip-0001", "audio/webm");
    await add("clip-0002", "audio/ogg");
    const play = async (url: string) => {
      const res = await call("GET", url);
      return [res.headers.get("Content-Type"), await res.text()];
    };
    const asItIs = "not really opus";
    expect(await play("/api/audio/clip-0001")).toEqual(["audio/webm", asItIs]);
    expect(await play("/api/audio/clip-0002?format=ogg")).toEqual(["audio/ogg", asItIs]);
    expect(await play("/api/audio/clip-0001?format=ogg")).toEqual(["audio/ogg", "in Ogg"]);
    expect(await play("/api/audio/clip-0001?format=ogg")).toEqual(["audio/webm", asItIs]);
    expect(converted).toEqual(["clip-0001.webm", "clip-0001.webm"]);
    expect((await call("GET", "/api/audio/clip-0001?format=mp3")).status).toBe(400);
  });

  it("goes before journal entries that are waiting", async () => {
    const order: string[] = [];
    const { call } = await setup(async (file) => {
      order.push(path.basename(file, ".webm"));
      await new Promise((resolve) => setTimeout(resolve, 20));
      return { text: "Went for a walk.", durationS: 5, model: "parakeet" };
    });
    for (const id of ["entry-01", "entry-02", "entry-03"]) {
      const recorded = { recorded_at: START.toISOString(), duration_s: 5 };
      const body = { id, media_type: "audio/webm", data: CLIP, ...recorded };
      expect((await call("POST", "/api/journal", body)).status).toBe(200);
    }
    const clip = { id: "clip-0001", media_type: "audio/webm", data: CLIP };
    expect((await call("POST", "/api/voice", clip)).status).toBe(200);
    await transcriptionsIdle();
    expect(order).toHaveLength(4);
    expect(order.indexOf("clip-0001")).toBeLessThan(order.indexOf("entry-03"));
  });

  it("says when it isn't set up, and drops the file when transcription fails", async () => {
    const off = await setup();
    const body = { id: "clip-0001", media_type: "audio/webm", data: CLIP };
    expect((await off.call("POST", "/api/voice", body)).status).toBe(409);

    const broken = await setup(async () => {
      throw new Error("no GPU");
    });
    expect((await broken.call("POST", "/api/voice", body)).status).toBe(502);
    expect(readdirSync(path.join(broken.dataDir, "audio"))).toEqual([]);
  });
});
