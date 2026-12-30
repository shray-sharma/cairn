import { existsSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  CheckinNotesResponse,
  ChangesResponse,
  HistoryResponse,
  JournalEntry,
  JournalListResponse,
  PairResponse,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { silentLog, testConnection } from "./test-helpers.ts";
import type { Summarizer } from "./summary.ts";
import { audio } from "./db/schema.ts";
import { transcriptionsIdle, type Transcriber } from "./voice.ts";

const START = new Date("2027-01-12T15:00:00.000Z");
const CLIP = Buffer.from("not really opus").toString("base64");

async function setup(
  transcribe: Transcriber | undefined,
  summarize?: Summarizer,
  reuse?: { conn: ReturnType<typeof testConnection>; dataDir: string },
) {
  const conn = reuse?.conn ?? testConnection();
  const dataDir = reuse?.dataDir ?? mkdtempSync(path.join(tmpdir(), "cairn-journal-"));
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: [],
    now: () => START,
    dataDir,
    transcribe,
    summarize,
  });
  const { code } = createPairingCode(conn.db, START);
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "phone", kind: "phone" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, url: string, body?: unknown) =>
    app.request(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const entries = async () =>
    JournalListResponse.parse(await (await call("GET", "/api/journal")).json()).entries;
  return { conn, dataDir, call, entries };
}

/** A transcriber that waits until released, so a test can see an entry mid-transcription. */
function gated(text = "Long day. The walk helped.") {
  const { promise: gate, resolve: release } = Promise.withResolvers<void>();
  // Clips are transcribed one at a time: one still waiting would hold up every test after it.
  onTestFinished(() => release());
  let fail = false;
  const transcribe: Transcriber = async () => {
    await gate;
    if (fail) throw new Error("it exited with code 1");
    return { text, durationS: 612.34, model: "large-v3-turbo" };
  };
  return {
    transcribe,
    release,
    failNext: () => {
      fail = true;
    },
  };
}

// 2:30 AM in New York on Jan 12: still Jan 11's logical day (it ends at 5:00).
const upload = (id = "entry-0001", recorded_at = "2027-01-12T07:30:00.000Z") => ({
  id,
  recorded_at,
  duration_s: 610,
  media_type: "audio/ogg",
  data: CLIP,
});

describe("journal", () => {
  it("saves an entry at once, kept, and fills in its text once transcribed", async () => {
    const g = gated();
    const { call, dataDir, entries } = await setup(g.transcribe);
    const res = await call("POST", "/api/journal", upload());
    expect(res.status).toBe(200);
    expect(JournalEntry.parse(await res.json())).toEqual({
      id: "entry-0001",
      logical_date: "2027-01-11",
      recorded_at: "2027-01-12T07:30:00.000Z",
      duration_s: 610,
      typed: false,
      text: "",
      status: "transcribing",
      edited: false,
      key_points: null,
    });
    expect(readdirSync(path.join(dataDir, "audio"))).toEqual(["entry-0001.ogg"]);

    g.release();
    await transcriptionsIdle();
    expect(await entries()).toMatchObject([
      { text: "Long day. The walk helped.", status: "done", duration_s: 612.3 },
    ]);
    // Replaying the upload changes nothing.
    const again = await call("POST", "/api/journal", upload());
    expect(JournalEntry.parse(await again.json()).status).toBe("done");
  });

  it("leaves out um and uh, and keeps the transcript as it was said", async () => {
    const said = "So, um, I went home. Uh, it was fine.";
    const g = gated(said);
    const { conn, call, entries } = await setup(g.transcribe);
    await call("POST", "/api/journal", upload());
    g.release();
    await transcriptionsIdle();
    expect((await entries())[0]?.text).toBe("So, I went home. It was fine.");
    expect(conn.db.select().from(audio).get()?.transcript).toBe(said);
  });

  it("keeps the recording when transcription fails, and can try again", async () => {
    const g = gated();
    g.failNext();
    const { call, dataDir, entries } = await setup(g.transcribe);
    await call("POST", "/api/journal", upload());
    g.release();
    await transcriptionsIdle();
    expect((await entries())[0]?.status).toBe("failed");
    expect(existsSync(path.join(dataDir, "audio", "entry-0001.ogg"))).toBe(true);
  });

  it("tries again after a failure, and refuses changes while transcribing", async () => {
    let calls = 0;
    const g = gated("Second try.");
    const { call, entries } = await setup(async (file) => {
      calls += 1;
      if (calls === 1) throw new Error("out of memory");
      return g.transcribe(file);
    });
    await call("POST", "/api/journal", upload());
    await transcriptionsIdle();
    const retried = await call("POST", "/api/journal/entry-0001/retranscribe");
    expect(JournalEntry.parse(await retried.json()).status).toBe("transcribing");
    expect((await call("PATCH", "/api/journal/entry-0001", { text: "x" })).status).toBe(409);
    g.release();
    await transcriptionsIdle();
    expect(await entries()).toMatchObject([{ text: "Second try.", status: "done" }]);
  });

  it("keeps a corrected transcript, and lists entries newest first", async () => {
    const g = gated();
    const { call, entries } = await setup(g.transcribe);
    await call("POST", "/api/journal", upload("entry-0001"));
    await call("POST", "/api/journal", upload("entry-0002", "2027-01-12T20:00:00.000Z"));
    g.release();
    await transcriptionsIdle();
    const fixed = await call("PATCH", "/api/journal/entry-0001", {
      text: "Long day. The run helped.",
    });
    expect(JournalEntry.parse(await fixed.json())).toMatchObject({
      text: "Long day. The run helped.",
      edited: true,
    });
    expect((await entries()).map((e) => [e.id, e.logical_date])).toEqual([
      ["entry-0002", "2027-01-12"],
      ["entry-0001", "2027-01-11"],
    ]);
  });

  it("shows entries on their day in History, not among check-in notes", async () => {
    const g = gated();
    const { call } = await setup(g.transcribe);
    await call("POST", "/api/journal", upload());
    g.release();
    await transcriptionsIdle();
    const history = HistoryResponse.parse(await (await call("GET", "/api/history?days=2")).json());
    expect(history.days.map((d) => [d.logical_date, d.journal.map((e) => e.id)])).toEqual([
      ["2027-01-11", ["entry-0001"]],
      ["2027-01-12", []],
    ]);
    const notes = await (await call("GET", "/api/checkins/notes")).json();
    expect(CheckinNotesResponse.parse(notes).notes).toEqual([]);
  });

  it("deletes an entry with its recording", async () => {
    const g = gated();
    const { call, dataDir, entries } = await setup(g.transcribe);
    await call("POST", "/api/journal", upload());
    g.release();
    await transcriptionsIdle();
    expect((await call("DELETE", "/api/journal/entry-0001")).status).toBe(200);
    expect(await entries()).toEqual([]);
    expect(readdirSync(path.join(dataDir, "audio"))).toEqual([]);
    expect((await call("DELETE", "/api/journal/entry-0001")).status).toBe(404);
  });

  it("takes a 30-minute entry", async () => {
    const { call } = await setup(async () => ({ text: "x", durationS: 1800, model: "m" }));
    // 30 min of Opus at 32 kbps.
    const data = Buffer.alloc(7_200_000, 1).toString("base64");
    const res = await call("POST", "/api/journal", { ...upload(), duration_s: 1800, data });
    expect(res.status).toBe(200);
    await transcriptionsIdle();
  });
});

/** Long enough to be summarized (80 words and up). */
const LONG = Array.from({ length: 90 }, (_, i) => (i === 0 ? "Long" : "day")).join(" ");
const shortSummary: Summarizer = async (text) => [`${text.split(" ").length} words`];

/** Transcriptions, then the summaries they start, are done. */
async function gpuIdle() {
  for (let i = 0; i < 3; i += 1) await transcriptionsIdle();
}

describe("journal summaries", () => {
  it("writes one for a long entry once transcribed; a short one goes without", async () => {
    const texts = [LONG, "Short day."];
    const { call, entries } = await setup(
      async () => ({ text: texts.shift() ?? "", durationS: 60, model: "m" }),
      shortSummary,
    );
    await call("POST", "/api/journal", upload("entry-0001"));
    await call("POST", "/api/journal", upload("entry-0002", "2027-01-12T20:00:00.000Z"));
    await gpuIdle();
    expect((await entries()).map((e) => [e.id, e.key_points])).toEqual([
      ["entry-0002", null],
      ["entry-0001", ["90 words"]],
    ]);
  });

  it("writes it again from a corrected transcript; Re-transcribe clears it first", async () => {
    const g = gated(LONG);
    const { call, entries } = await setup(g.transcribe, shortSummary);
    await call("POST", "/api/journal", upload());
    g.release();
    await gpuIdle();
    const fixed = await call("PATCH", "/api/journal/entry-0001", { text: `${LONG} more words` });
    expect(JournalEntry.parse(await fixed.json()).key_points).toBeNull();
    await gpuIdle();
    expect((await entries())[0]?.key_points).toEqual(["92 words"]);

    const again = await call("POST", "/api/journal/entry-0001/retranscribe");
    expect(JournalEntry.parse(await again.json()).key_points).toBeNull();
    await gpuIdle();
    expect((await entries())[0]?.key_points).toEqual(["90 words"]);
  });

  it("drops a summary of text that changed while it was being written", async () => {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const { promise: writing, resolve: started } = Promise.withResolvers<void>();
    let first = true;
    const slow: Summarizer = async (text) => {
      if (first) {
        first = false;
        started();
        await gate;
      }
      return shortSummary(text);
    };
    const { call, entries } = await setup(
      async () => ({ text: LONG, durationS: 60, model: "m" }),
      slow,
    );
    await call("POST", "/api/journal", upload());
    await writing;
    // The first summary is being written; the transcript is corrected meanwhile.
    await call("PATCH", "/api/journal/entry-0001", { text: `${LONG} plus` });
    release();
    await gpuIdle();
    expect((await entries())[0]?.key_points).toEqual(["91 words"]);
  });

  it("leaves none when the model fails, and writes missing ones at the next start", async () => {
    const first = await setup(
      async () => ({ text: LONG, durationS: 60, model: "m" }),
      async () => {
        throw new Error("llama-server exited with code 1");
      },
    );
    await first.call("POST", "/api/journal", upload());
    await gpuIdle();
    expect(await first.entries()).toMatchObject([{ status: "done", key_points: null }]);

    const restarted = await setup(
      async () => ({ text: "", durationS: 0, model: "m" }),
      shortSummary,
      first,
    );
    await gpuIdle();
    expect((await restarted.entries())[0]?.key_points).toEqual(["90 words"]);
  });

  it("tells the devices that wait for changes once they're written", async () => {
    const { promise: gate, resolve: write } = Promise.withResolvers<string[]>();
    const { call } = await setup(undefined, () => gate);
    await call("POST", "/api/journal/typed", typed("typed-0001", LONG));
    const { version } = ChangesResponse.parse(
      await (await call("GET", "/api/changes?since=")).json(),
    );
    const waiting = call("GET", `/api/changes?since=${version}`);
    write(["A point"]);
    // Also the one that the entry is from: it has no points there yet.
    expect(ChangesResponse.parse(await (await waiting).json()).changed).toBe(true);
  });

  it("keeps points changed by hand, whatever becomes of the text", async () => {
    let written = 0;
    const before = await setup(undefined, async () => [`Points ${++written}`, "Went for a wlak"]);
    const { call } = before;
    const change = async (body: object) => {
      const res = await call("PATCH", "/api/journal/typed-0001", body);
      await gpuIdle();
      return { status: res.status, points: (await before.entries())[0]?.key_points };
    };
    await call("POST", "/api/journal/typed", typed("typed-0001", LONG));
    await gpuIdle();
    // Not by hand yet: new text, new points.
    expect((await change({ text: `${LONG} More.` })).points).toEqual([
      "Points 2",
      "Went for a wlak",
    ]);
    // The same ones back aren't a change.
    await change({ key_points: ["Points 2", " Went for a wlak "] });
    expect((await change({ text: `${LONG} Even more.` })).points?.[0]).toBe("Points 3");

    const fixed = ["Points 3", "Went for a walk"];
    expect((await change({ key_points: [" Points 3", "", "Went for a walk "] })).points).toEqual(
      fixed,
    );
    expect((await change({ text: `${LONG} The end.` })).points).toEqual(fixed);
    expect(written).toBe(3);
    // The text isn't marked as changed by hand for it, and its length doesn't matter.
    expect((await change({ text: "Short." })).points).toEqual(fixed);

    // Both at once: the ones given.
    expect((await change({ text: LONG, key_points: ["Mine"] })).points).toEqual(["Mine"]);
    expect((await change({ key_points: ["x".repeat(501)] })).status).toBe(400);
    expect(written).toBe(3);
  });

  it("leaves out points that were all removed, until the text changes", async () => {
    let written = 0;
    const points = async () => [`Points ${++written}`];
    const before = await setup(undefined, points);
    await before.call("POST", "/api/journal/typed", typed("typed-0001", LONG));
    await gpuIdle();
    await before.call("PATCH", "/api/journal/typed-0001", { key_points: [" "] });
    expect((await before.entries())[0]?.key_points).toBeNull();
    // Not at the next start either.
    const { call, entries } = await setup(undefined, points, before);
    await gpuIdle();
    expect((await entries())[0]?.key_points).toBeNull();
    await call("PATCH", "/api/journal/typed-0001", { text: `${LONG} More.` });
    await gpuIdle();
    expect((await entries())[0]?.key_points).toEqual(["Points 2"]);
  });

  it("keeps points changed by hand when it's transcribed again", async () => {
    const { call, entries } = await setup(
      async () => ({ text: LONG, durationS: 60, model: "m" }),
      async () => ["Written"],
    );
    await call("POST", "/api/journal", upload());
    await gpuIdle();
    const [entry] = await entries();
    await call("PATCH", `/api/journal/${entry!.id}`, { key_points: ["Mine"] });
    expect((await call("POST", `/api/journal/${entry!.id}/retranscribe`)).status).toBe(200);
    await gpuIdle();
    expect((await entries())[0]).toMatchObject({
      status: "done",
      edited: false,
      key_points: ["Mine"],
    });
  });

  it("doesn't keep a week waiting for points that failed", async () => {
    const { promise: gate, reject: fail } = Promise.withResolvers<string[]>();
    const { call } = await setup(undefined, () => gate);
    const week = async () => (await call("GET", "/api/journal/week?start=2027-01-11")).json();
    await call("POST", "/api/journal/typed", typed("typed-0001", LONG));
    expect(await week()).toMatchObject({ entries: 1, points: null });
    fail(new Error("out of memory"));
    await gpuIdle();
    expect(await week()).toMatchObject({ entries: 1, points: [expect.stringContaining("Long")] });
  });

  it("reads recordings first, and writes the newest entry's points first", async () => {
    const order: string[] = [];
    const before = await setup(undefined);
    for (const day of ["08", "10", "09"]) {
      const written_at = `2027-01-${day}T18:00:00.000Z`;
      const entry = { ...typed(`typed-${day}`, `${LONG} ${day}`), written_at };
      expect((await before.call("POST", "/api/journal/typed", entry)).status).toBe(200);
    }
    const slow = async (what: string) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      order.push(what);
    };
    const { call } = await setup(
      async () => {
        await slow("recording");
        return { text: `${LONG} new`, durationS: 60, model: "m" };
      },
      async (text) => {
        await slow(text.split(" ").at(-1)!);
        return ["A point"];
      },
      before,
    );
    await call("POST", "/api/journal", upload());
    await gpuIdle();
    // The newest old entry had begun already.
    expect(order).toEqual(["10", "recording", "new", "09", "08"]);
  });
});

const typed = (id = "typed-0001", text = "Quiet day. Read for an hour.") => ({
  id,
  // Still Jan 11's logical day.
  written_at: "2027-01-12T07:30:00.000Z",
  text,
});

describe("typed entries", () => {
  it("saves one without a transcriber, on its logical day, and only once", async () => {
    const { call, entries } = await setup(undefined);
    const res = await call("POST", "/api/journal/typed", typed());
    expect(res.status).toBe(200);
    expect(JournalEntry.parse(await res.json())).toMatchObject({
      logical_date: "2027-01-11",
      recorded_at: "2027-01-12T07:30:00.000Z",
      duration_s: 0,
      typed: true,
      status: "done",
      edited: false,
      text: "Quiet day. Read for an hour.",
    });
    await call("POST", "/api/journal/typed", typed("typed-0001", "Something else."));
    expect((await entries()).map((e) => e.text)).toEqual(["Quiet day. Read for an hour."]);
  });

  it("can be changed and deleted, but not transcribed", async () => {
    const { call, entries } = await setup(async () => ({ text: "x", durationS: 1, model: "m" }));
    await call("POST", "/api/journal/typed", typed());
    const again = await call("POST", "/api/journal/typed-0001/retranscribe");
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ error: "typed" });
    await call("PATCH", "/api/journal/typed-0001", { text: "Quiet day. Read for two hours." });
    expect(await entries()).toMatchObject([
      { text: "Quiet day. Read for two hours.", status: "done", typed: true },
    ]);
    expect((await call("DELETE", "/api/journal/typed-0001")).status).toBe(200);
    expect(await entries()).toEqual([]);
  });

  it("is among the day's entries in History, beside a spoken one", async () => {
    const { call } = await setup(async () => ({ text: "Spoken.", durationS: 4, model: "m" }));
    await call("POST", "/api/journal", upload("entry-0001", "2027-01-12T06:00:00.000Z"));
    await call("POST", "/api/journal/typed", typed());
    await transcriptionsIdle();
    const history = HistoryResponse.parse(await (await call("GET", "/api/history?days=2")).json());
    const day = history.days.find((d) => d.logical_date === "2027-01-11");
    expect(day?.journal.map((e) => [e.text, e.typed])).toEqual([
      ["Spoken.", false],
      ["Quiet day. Read for an hour.", true],
    ]);
  });

  it("gets key points when it's long, also without a transcriber", async () => {
    const { call, entries } = await setup(undefined, async () => ["Read for an hour"]);
    await call("POST", "/api/journal/typed", typed("typed-0001", "word ".repeat(90)));
    await transcriptionsIdle();
    expect((await entries())[0]!.key_points).toEqual(["Read for an hour"]);
  });

  it("takes as much text as an entry can have, in any script", async () => {
    const { call, entries } = await setup(undefined);
    const text = "日".repeat(100_000);
    expect((await call("POST", "/api/journal/typed", typed("typed-0001", text))).status).toBe(200);
    expect(
      (await call("PATCH", "/api/journal/typed-0001", { text: `${text.slice(1)}!` })).status,
    ).toBe(200);
    expect((await entries())[0]!.text).toHaveLength(100_000);
    expect((await call("POST", "/api/journal/typed", typed("typed-0002", "  "))).status).toBe(400);
  });
});
