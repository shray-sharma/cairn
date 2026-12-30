import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CheckinNotesResponse, HistoryResponse, PairResponse } from "@cairn/shared";
import { createApp } from "./app.ts";
import {
  audio,
  basics,
  basicsLog,
  calendarCache,
  checkins,
  dayStats,
  googleAccount,
  journalEntries,
  pastEvents,
  tasks,
} from "./db/schema.ts";
import { createPairingCode } from "./devices.ts";
import { upsertBasic } from "./basics.ts";
import { buildHistory, eventMinutes, recordDayStats } from "./history.ts";
import { applyImport } from "./import.ts";
import { markWork } from "./settings.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// 10:00 in New York on Monday 2027-01-11 (the default time zone, day boundary 05:00).
const NOW = new Date("2027-01-11T15:00:00.000Z");

async function setup() {
  const conn = testConnection();
  const dataDir = mkdtempSync(path.join(tmpdir(), "cairn-history-"));
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: [],
    now: () => NOW,
    dataDir,
  });
  const { code } = createPairingCode(conn.db, NOW);
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "desktop", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, url: string) =>
    app.request(url, { method, headers: { Authorization: `Bearer ${token}` } });
  return { db: conn.db, dataDir, call };
}

const event = (id: string, start: string, end: string, allDay = false) => ({
  googleEventId: id,
  calendarId: "primary",
  title: id,
  start,
  end,
  allDay,
  updatedAt: NOW.toISOString(),
});

const ev = (start: string, end: string, all_day = false) => ({
  id: start,
  calendar_id: "c",
  title: "x",
  all_day,
  busy_only: false,
  work: false,
  start,
  end,
  html_link: null,
  editable: false,
  recurring: false,
});

const task = (id: string, status: "done" | "dropped", completedAt: string | null) => ({
  id,
  title: id,
  status,
  source: "manual" as const,
  createdAt: "2027-01-09T12:00:00Z",
  completedAt,
});

/** An answered check-in. */
const checkin = (id: string, slot: "morning" | "evening", day: string, more: object) => ({
  id,
  slot,
  logicalDate: day,
  scheduledAt: `${day}T16:00:00Z`,
  respondedAt: `${day}T16:05:00Z`,
  status: "answered" as const,
  mood: 4,
  ...more,
});

/** A check-in's recording, or one that was never saved. */
const clip = (id: string, checkinId: string | null, transcript: string, createdAt: string) => ({
  id,
  path: path.join("audio", `${id}.webm`),
  mediaType: "audio/webm",
  durationS: 4,
  transcript,
  model: "m",
  checkinId,
  createdAt,
});

describe("history", () => {
  it("counts event minutes once where events overlap, inside the day only", () => {
    const from = new Date("2027-01-11T10:00:00Z");
    const to = new Date("2027-01-12T10:00:00Z");
    expect(
      eventMinutes(
        [
          ev("2027-01-11T14:00:00Z", "2027-01-11T15:00:00Z"),
          ev("2027-01-11T14:30:00Z", "2027-01-11T15:30:00Z"),
          ev("2027-01-12T09:30:00Z", "2027-01-12T11:00:00Z"),
          ev("2027-01-11", "2027-01-12", true),
        ],
        from,
        to,
      ),
    ).toBe(120);
  });

  it("snapshots the calendar's last 7 days after a sync, and never while disconnected", async () => {
    const { db } = await setup();
    db.insert(calendarCache)
      .values([
        event("standup", "2027-01-11T14:00:00Z", "2027-01-11T14:30:00Z"),
        event("trip", "2027-01-08", "2027-01-10", true),
      ])
      .run();
    expect(recordDayStats(db, NOW)).toBe(0);

    db.insert(googleAccount)
      .values({
        id: 1,
        refreshToken: "x",
        scope: "x",
        connectedAt: NOW.toISOString(),
        lastSyncedAt: NOW.toISOString(),
      })
      .run();
    expect(recordDayStats(db, NOW)).toBe(7);
    const rows = new Map(
      db
        .select()
        .from(dayStats)
        .all()
        .map((r) => [r.logicalDate, r]),
    );
    expect(rows.get("2027-01-11")).toMatchObject({ events: 1, eventMinutes: 30 });
    expect(rows.get("2027-01-09")).toMatchObject({ events: 1, eventMinutes: 0 });
    expect(rows.get("2027-01-05")).toMatchObject({ events: 0 });
    expect(rows.has("2027-01-04")).toBe(false);
    // No sync since: nothing is rewritten.
    expect(recordDayStats(db, new Date(NOW.getTime() + 60_000))).toBe(0);
  });

  it("keeps each day's events after the cache lets them go", async () => {
    const { db } = await setup();
    db.insert(calendarCache)
      .values([
        event("standup", "2027-01-11T14:00:00Z", "2027-01-11T14:30:00Z"),
        event("lunch", "2027-01-11T17:00:00Z", "2027-01-11T18:00:00Z"),
        event("trip", "2027-01-08", "2027-01-10", true),
      ])
      .run();
    const synced = (at: Date) =>
      db
        .insert(googleAccount)
        .values({
          id: 1,
          refreshToken: "x",
          scope: "x",
          connectedAt: NOW.toISOString(),
          lastSyncedAt: at.toISOString(),
        })
        .onConflictDoUpdate({ target: googleAccount.id, set: { lastSyncedAt: at.toISOString() } })
        .run();
    synced(NOW);
    recordDayStats(db, NOW);
    const list = (date: string) =>
      buildHistory(db, NOW, 10)
        .days.find((d) => d.logical_date === date)
        ?.event_list?.map((e) => e.title);

    expect(list("2027-01-11")).toEqual(["standup", "lunch"]);
    expect(
      buildHistory(db, NOW, 10).days.find((d) => d.logical_date === "2027-01-09")?.event_list,
    ).toMatchObject([{ all_day: true, start: "2027-01-08" }]);
    expect(list("2027-01-05")).toEqual([]);
    expect(list("2027-01-04")).toBeUndefined();

    // A week on, the cache holds none of it; the old days keep their events.
    const later = new Date(NOW.getTime() + 8 * 86_400_000);
    db.delete(calendarCache).run();
    synced(later);
    recordDayStats(db, later);
    const day = buildHistory(db, later, 10).days.find((d) => d.logical_date === "2027-01-11");
    expect(day?.event_list).toHaveLength(2);
    expect(day?.event_list?.[0]?.start).toBe("2027-01-11T14:00:00Z");
  });

  it("lists what each day held; deleted tasks and unanswered check-ins don't count", async () => {
    const { db, call } = await setup();
    db.insert(checkins)
      .values([
        {
          id: "c1",
          slot: "evening",
          logicalDate: "2027-01-10",
          scheduledAt: "2027-01-11T02:00:00Z",
          status: "answered",
          respondedAt: "2027-01-11T02:05:00Z",
          mood: 4,
          tags: '["work"]',
          note: "Long day.",
        },
        {
          id: "c2",
          slot: "morning",
          logicalDate: "2027-01-10",
          scheduledAt: "2027-01-10T14:00:00Z",
          status: "expired",
        },
      ])
      .run();
    db.insert(audio)
      .values({
        id: "clip-0001",
        path: path.join("audio", "clip-0001.webm"),
        mediaType: "audio/webm",
        durationS: 4,
        transcript: "Long day.",
        model: "m",
        checkinId: "c1",
        createdAt: "2027-01-11T02:04:00Z",
      })
      .run();
    db.insert(basics)
      .values({ id: "b1", label: "Drink water", window: "any", createdAt: NOW.toISOString() })
      .run();
    db.insert(basicsLog)
      .values({ logicalDate: "2027-01-10", basicId: "b1", doneAt: NOW.toISOString() })
      .run();
    db.insert(tasks)
      .values([
        // 01:00 New York on the 11th is still the logical day of the 10th.
        task("Call the dentist", "done", "2027-01-11T06:00:00Z"),
        task("Not needed after all", "dropped", null),
      ])
      .run();
    db.insert(dayStats)
      .values({
        logicalDate: "2027-01-10",
        events: 2,
        eventMinutes: 90,
        updatedAt: NOW.toISOString(),
      })
      .run();

    const res = await call("GET", "/api/history?to=2027-01-10&days=2");
    expect(res.status).toBe(200);
    const { days } = HistoryResponse.parse(await res.json());
    expect(days.map((d) => d.logical_date)).toEqual(["2027-01-09", "2027-01-10"]);
    expect(days[0]).toMatchObject({ checkins: [], tasks_done: [], events: null });
    expect(days[1]).toMatchObject({
      basics_done: ["Drink water"],
      tasks_done: ["Call the dentist"],
      events: { count: 2, minutes: 90 },
      checkins: [{ id: "c1", mood: 4, tags: ["work"], note: "Long day." }],
    });
    expect(days[1]?.checkins[0]?.clips.map((c) => c.id)).toEqual(["clip-0001"]);

    expect((await call("GET", "/api/history?days=0")).status).toBe(400);
    expect((await call("GET", "/api/history?days=121")).status).toBe(400);
    const recent = HistoryResponse.parse(await (await call("GET", "/api/history")).json());
    expect(recent.today).toBe("2027-01-11");
    expect(recent.days).toHaveLength(30);
    expect(recent.days.at(-1)?.logical_date).toBe("2027-01-11");
  });

  it("counts a day's events without the free/busy-only (work) ones too", async () => {
    const { db, call } = await setup();
    db.insert(dayStats)
      .values([
        { logicalDate: "2027-01-09", events: 4, eventMinutes: 300, updatedAt: NOW.toISOString() },
        { logicalDate: "2027-01-10", events: 3, eventMinutes: 150, updatedAt: NOW.toISOString() },
      ])
      .run();
    const past = (id: string, start: string, end: string, busyOnly: boolean) => ({
      logicalDate: "2027-01-10",
      calendarId: busyOnly ? "work" : "primary",
      googleEventId: id,
      title: busyOnly ? "Busy" : id,
      start,
      end,
      allDay: false,
      busyOnly,
      updatedAt: NOW.toISOString(),
    });
    db.insert(pastEvents)
      .values([
        // 9:00-10:00 and 9:30-11:00 New York: 120 minutes of the day, counted once.
        past("Gym", "2027-01-10T14:00:00Z", "2027-01-10T15:00:00Z", false),
        past("Lunch", "2027-01-10T14:30:00Z", "2027-01-10T16:00:00Z", false),
        past("w1", "2027-01-10T19:00:00Z", "2027-01-10T20:00:00Z", true),
      ])
      .run();

    const res = await call("GET", "/api/history?to=2027-01-10&days=2");
    const { days } = HistoryResponse.parse(await res.json());
    // The 9th has only its snapshot: no events kept, so no split.
    expect(days[0]?.events).toEqual({ count: 4, minutes: 300, without_busy: null });
    expect(days[1]?.events).toEqual({
      count: 3,
      minutes: 150,
      without_busy: { count: 2, minutes: 120 },
    });

    // Marking calendars counts for the past too.
    markWork(db, "primary", true);
    markWork(db, "work", false);
    const marked = HistoryResponse.parse(
      await (await call("GET", "/api/history?to=2027-01-10&days=2")).json(),
    ).days[1];
    expect(marked?.events?.without_busy).toEqual({ count: 1, minutes: 60 });
    expect(marked?.event_list?.map((e) => [e.id, e.work])).toEqual([
      ["Gym", true],
      ["Lunch", true],
      ["w1", false],
    ]);
  });

  it("lists what was typed and said at check-ins, newest first", async () => {
    const { db, call } = await setup();
    db.insert(checkins)
      .values([
        checkin("typed", "morning", "2027-01-08", { note: " Wrote to the landlord. " }),
        checkin("said", "evening", "2027-01-09", { note: "The landlord called back." }),
        checkin("cleared", "morning", "2027-01-09", { note: null, respondedAt: null }),
        checkin("silent", "morning", "2027-01-10", { note: null }),
        checkin("no-note", "evening", "2027-01-10", {}),
        checkin("skipped", "evening", "2027-01-07", { status: "skipped", note: "Not shown" }),
      ])
      .run();
    db.insert(audio)
      .values([
        clip("clip-said-2", "said", "called back", "2027-01-09T16:04:00Z"),
        clip("clip-said-1", "said", "The landlord", "2027-01-09T16:03:00Z"),
        clip("clip-cleared", "cleared", "Slept badly.", "2027-01-09T16:01:00Z"),
        clip("clip-silent", "silent", "", "2027-01-10T16:01:00Z"),
        // 04:30 in New York on the 11th is still the 10th's logical day.
        clip("clip-unsaved", null, "Closed too soon.", "2027-01-11T09:30:00Z"),
        clip("entry-0001", null, "A journal entry.", "2027-01-11T14:00:00Z"),
      ])
      .run();
    db.insert(journalEntries)
      .values({
        id: "entry-0001",
        logicalDate: "2027-01-11",
        recordedAt: "2027-01-11T14:00:00Z",
        text: "A journal entry.",
        status: "done",
        createdAt: "2027-01-11T14:00:00Z",
      })
      .run();

    const res = await call("GET", "/api/checkins/notes");
    const { notes } = CheckinNotesResponse.parse(await res.json());
    expect(
      notes.map((n) => [n.id, n.slot, n.logical_date, n.mood, n.text, n.clips.map((c) => c.id)]),
    ).toEqual([
      ["clip-unsaved", null, "2027-01-10", null, "Closed too soon.", ["clip-unsaved"]],
      [
        "said",
        "evening",
        "2027-01-09",
        4,
        "The landlord called back.",
        ["clip-said-1", "clip-said-2"],
      ],
      ["cleared", "morning", "2027-01-09", 4, "Slept badly.", ["clip-cleared"]],
      ["typed", "morning", "2027-01-08", 4, "Wrote to the landlord.", []],
    ]);
  });

  it("plays and deletes a clip", async () => {
    const { db, dataDir, call } = await setup();
    mkdirSync(path.join(dataDir, "audio"), { recursive: true });
    const file = path.join(dataDir, "audio", "clip-0001.webm");
    writeFileSync(file, "opus bytes");
    db.insert(audio)
      .values({
        id: "clip-0001",
        path: path.join("audio", "clip-0001.webm"),
        mediaType: "audio/webm",
        durationS: 4,
        transcript: "first try",
        model: "small",
        createdAt: NOW.toISOString(),
      })
      .run();

    const played = await call("GET", "/api/audio/clip-0001");
    expect(played.headers.get("Content-Type")).toBe("audio/webm");
    expect(await played.text()).toBe("opus bytes");

    expect((await call("DELETE", "/api/audio/clip-0001")).status).toBe(200);
    expect(existsSync(file)).toBe(false);
    expect((await call("GET", "/api/audio/clip-0001")).status).toBe(404);
    expect((await call("DELETE", "/api/audio/clip-0001")).status).toBe(404);
  });
  it("totals each day's basics: added by its end, not yet turned off, plus any ticked", () => {
    const { db } = testConnection();
    const basic = (id: string, active: boolean, at: string) =>
      upsertBasic(db, id, { label: id, active, sort: 0 }, new Date(at));
    // 04:30 in New York on the 9th is still the 8th's logical day.
    basic("early", true, "2027-01-09T09:30:00Z");
    // 05:30 on the 9th: the 9th.
    basic("ninth", true, "2027-01-09T10:30:00Z");
    // Turned off on the 10th (the 10th no longer has it); re-saving it off keeps that date.
    basic("dropped", true, "2027-01-08T15:00:00Z");
    basic("dropped", false, "2027-01-10T15:00:00Z");
    basic("dropped", false, "2027-01-11T15:00:00Z");
    // Turned off and back on: counted throughout.
    basic("back", true, "2027-01-08T15:00:00Z");
    basic("back", false, "2027-01-09T15:00:00Z");
    basic("back", true, "2027-01-10T15:00:00Z");
    // Off before dates were kept: only counted where ticked.
    db.insert(basics)
      .values({
        id: "old",
        label: "old",
        window: "any",
        active: false,
        createdAt: "2027-01-01T15:00:00Z",
      })
      .run();
    db.insert(basicsLog)
      .values({ logicalDate: "2027-01-09", basicId: "old", doneAt: "2027-01-09T15:00:00Z" })
      .run();

    const totals = buildHistory(db, NOW, 5).days.map((d) => [d.logical_date, d.basics_total]);
    expect(totals).toEqual([
      ["2027-01-07", 0],
      ["2027-01-08", 3],
      ["2027-01-09", 5],
      ["2027-01-10", 3],
      ["2027-01-11", 3],
    ]);
    // Which ones, for comparing mood basic by basic.
    const ninth = buildHistory(db, NOW, 5).days.find((d) => d.logical_date === "2027-01-09");
    expect(ninth?.basic_ids.toSorted()).toEqual(["back", "dropped", "early", "ninth", "old"]);
  });

  it("dates a basic's start by the logical day across the spring DST change", () => {
    const { db } = testConnection();
    // New York springs forward on 2027-03-14: 04:30 EDT is 08:30Z, still the 13th's day.
    upsertBasic(db, "b", { label: "b", active: true, sort: 0 }, new Date("2027-03-14T08:30:00Z"));
    const days = buildHistory(db, new Date("2027-03-15T15:00:00Z"), 4, "2027-03-14").days;
    expect(days.map((d) => [d.logical_date, d.basics_total])).toEqual([
      ["2027-03-11", 0],
      ["2027-03-12", 0],
      ["2027-03-13", 1],
      ["2027-03-14", 1],
    ]);
  });
});

describe("imported history", () => {
  it("lists imports on their days, and All starts at the first one", () => {
    const { db } = testConnection();
    applyImport(
      db,
      {
        entries: [
          {
            id: "daylio:2026-12-20T20:00",
            source: "daylio",
            logicalDate: "2026-12-20",
            at: "2026-12-21T01:00:00.000Z",
            mood: 5,
            tags: ["friends"],
            note: "Good day",
          },
        ],
        done: [{ source: "finch", logicalDate: "2026-12-28", label: "Stretch" }],
      },
      NOW,
    );
    const history = buildHistory(db, NOW, "all");
    expect(history.days[0]?.logical_date).toBe("2026-12-20");
    expect(history.days.at(-1)?.logical_date).toBe(history.today);
    expect(history.days[0]?.imported).toEqual([
      {
        source: "daylio",
        at: "2026-12-21T01:00:00.000Z",
        mood: 5,
        tags: ["friends"],
        note: "Good day",
      },
    ]);
    expect(history.days[0]?.checkins).toEqual([]);
    expect(history.days.find((d) => d.logical_date === "2026-12-28")?.imported_done).toEqual([
      { source: "finch", label: "Stretch" },
    ]);
  });

  it("All with nothing recorded is just today", () => {
    const { db } = testConnection();
    const history = buildHistory(db, NOW, "all");
    expect(history.days.map((d) => d.logical_date)).toEqual([history.today]);
  });
});
