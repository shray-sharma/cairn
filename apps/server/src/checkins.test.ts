import { describe, expect, it } from "vitest";
import {
  AnswerResponse,
  BasicLogResponse,
  BasicsResponse,
  Checkin,
  ClaimResponse,
  ErrorResponse,
  Note,
  PairResponse,
  ScheduleResponse,
  Settings,
  TodayResponse,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { runCheckinTick } from "./checkins.ts";
import { appEvents, audio, checkins } from "./db/schema.ts";
import { createPairingCode } from "./devices.ts";
import { DEFAULT_SETTINGS, everyCheckin, putSettings, toSettingsPayload } from "./settings.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

const MIN = 60 * 1000;

// 2027-01-11 10:00 EST. Logical day 2027-01-11; morning slot 11:00 EST = 16:00Z.
const START = "2027-01-11T15:00:00.000Z";
const MORNING = "2027-01-11T16:00:00.000Z";
const AFTERNOON = "2027-01-11T21:00:00.000Z";
const TURNED_ON = "2027-01-10T00:00:00.000Z";

async function setup(options: { onboarded?: boolean } = {}) {
  const conn = testConnection();
  let current = new Date(START);
  const clock = {
    now: () => current,
    set: (iso: string) => {
      current = new Date(iso);
    },
    advance: (ms: number) => {
      current = new Date(current.getTime() + ms);
    },
  };
  const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [], now: clock.now });

  async function device(kind: "desktop" | "phone") {
    const { code } = createPairingCode(conn.db, clock.now());
    const res = await app.request("/api/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, name: kind, kind }),
    });
    const { token, device_id } = PairResponse.parse(await res.json());
    const call = (method: string, path: string, body?: unknown) =>
      app.request(path, {
        method,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    return { id: device_id, call };
  }

  if (options.onboarded ?? true) {
    putSettings(conn.db, { ...DEFAULT_SETTINGS, checkins_since: everyCheckin(TURNED_ON) });
  }
  return { conn, clock, device, desktop: await device("desktop"), phone: await device("phone") };
}

const answer = (overrides: Record<string, unknown> = {}) => ({
  slot: "morning",
  logical_date: "2027-01-11",
  answer_id: "answer-0001",
  responded_at: MORNING,
  mood: 4,
  ...overrides,
});

type Device = Awaited<ReturnType<typeof setup>>["phone"];
const schedule = async (device: Device) =>
  ScheduleResponse.parse(await (await device.call("GET", "/api/schedule")).json());

const readSettings = async (device: Device) =>
  Settings.parse(await (await device.call("GET", "/api/settings")).json());

describe("settings", () => {
  it("changes only what's sent, and rejects an unknown time zone", async () => {
    const { desktop, phone } = await setup({ onboarded: false });
    const initial = await readSettings(desktop);
    expect(initial).toEqual(toSettingsPayload(DEFAULT_SETTINGS));
    expect(initial.checkins_on).toEqual(everyCheckin(false));

    // Each from its own device, neither knowing of the other's.
    await phone.call("PATCH", "/api/settings", { checkin_times: { evening: "21:30" } });
    const res = await desktop.call("PATCH", "/api/settings", { timezone: "America/Chicago" });
    const changed = {
      ...initial,
      timezone: "America/Chicago",
      checkin_times: { ...initial.checkin_times, evening: "21:30" },
    };
    expect(await res.json()).toEqual(changed);
    expect(await readSettings(phone)).toEqual(changed);

    for (const bad of [{ timezone: "Mars/Olympus" }, { checkin_times: { evening: "9 PM" } }]) {
      expect((await desktop.call("PATCH", "/api/settings", bad)).status).toBe(400);
    }
  });

  it("takes them whole from an app from before M17, with one switch for every check-in", async () => {
    const { desktop, phone } = await setup();
    await phone.call("PATCH", "/api/settings", { checkins_on: { evening: false } });
    const { checkins_on: _, ...old } = await readSettings(desktop);
    expect(old.checkins_from).toBe(TURNED_ON);

    // Something else changed: the evening one stays off.
    const reasons = { ...old, late_night_reasons: ["Reading"] };
    await desktop.call("PUT", "/api/settings", reasons);
    expect(await readSettings(desktop)).toMatchObject({
      late_night_reasons: ["Reading"],
      checkins_on: { ...everyCheckin(true), evening: false },
    });
    await desktop.call("PUT", "/api/settings", { ...reasons, checkins_from: null });
    expect((await readSettings(desktop)).checkins_on).toEqual(everyCheckin(false));
    await desktop.call("PUT", "/api/settings", { ...reasons, checkins_from: START });
    expect((await readSettings(desktop)).checkins_on).toEqual(everyCheckin(true));
    const bad = { ...reasons, timezone: "Mars/Olympus" };
    expect((await desktop.call("PUT", "/api/settings", bad)).status).toBe(400);
  });
});

/** Turns check-ins on or off. */
const turn = (device: Device, on: Record<string, boolean>) =>
  device.call("PATCH", "/api/settings", { checkins_on: on });
const claimSlot = (device: Device, slot: string) =>
  device.call("POST", "/api/checkins/claim", { slot, logical_date: "2027-01-11" });

describe("a check-in that's turned off", () => {
  it("leaves the schedule, and isn't recorded, shown or offered", async () => {
    const { conn, clock, desktop, phone } = await setup();
    await turn(desktop, { afternoon: false });
    const { checkins_on, slots } = await schedule(phone);
    expect(checkins_on).toBe(true);
    expect([...new Set(slots.map((s) => s.slot))]).toEqual(["morning", "evening", "late_night"]);

    clock.set(AFTERNOON);
    runCheckinTick(conn.db, clock.now());
    const recorded = conn.db.select().from(checkins).all();
    expect(recorded.map((r) => r.slot)).not.toContain("afternoon");
    expect((await claimSlot(phone, "afternoon")).status).toBe(409);
  });

  it("starts with its next time when it's turned on again", async () => {
    const { conn, clock, desktop, phone } = await setup();
    await turn(desktop, { morning: false, late_night: false });
    clock.set("2027-01-13T17:00:00.000Z"); // two mornings later, an hour after it
    await turn(desktop, { morning: true });
    runCheckinTick(conn.db, clock.now());
    const kept = conn.db.select().from(checkins).all();
    expect(kept.map((r) => r.slot)).not.toContain("morning");
    const { slots } = await schedule(phone);
    expect(slots.find((s) => s.slot === "morning")).toMatchObject({ logical_date: "2027-01-14" });
    expect(slots.map((s) => s.slot)).not.toContain("late_night");
    // The others were on all along.
    expect(kept.filter((r) => r.slot === "evening")).toHaveLength(4);
  });

  it("isn't offered any more, but an answer from a device that hadn't heard still counts", async () => {
    const { conn, clock, desktop, phone } = await setup();
    clock.set(MORNING);
    await claimSlot(phone, "morning");
    expect(await unanswered(desktop)).toMatchObject({ slot: "morning" });
    await turn(desktop, { morning: false, afternoon: false });
    expect(await unanswered(desktop)).toBeNull();
    expect((await schedule(phone)).slots.map((s) => s.slot)).not.toContain("morning");

    clock.set(AFTERNOON);
    for (const [slot, id] of [
      ["morning", "answer-0001"],
      ["afternoon", "answer-0002"],
    ]) {
      const res = await phone.call("POST", "/api/checkins/answer", answer({ slot, answer_id: id }));
      expect(AnswerResponse.parse(await res.json())).toMatchObject({
        accepted: true,
        checkin: { slot, status: "answered", mood: 4 },
      });
    }
    expect(
      conn.db
        .select()
        .from(checkins)
        .all()
        .filter((r) => r.status === "answered"),
    ).toHaveLength(2);
  });

  it("still expires, with all of them off", async () => {
    const { conn, clock, desktop, phone } = await setup();
    clock.set(MORNING);
    await claimSlot(phone, "morning");
    await turn(desktop, everyCheckin(false));
    const { checkins_on, slots } = await schedule(phone);
    expect([checkins_on, slots]).toEqual([false, []]);
    clock.advance(90 * MIN);
    runCheckinTick(conn.db, clock.now());
    expect(
      conn.db
        .select()
        .from(checkins)
        .all()
        .map((r) => [r.slot, r.status]),
    ).toEqual([["morning", "expired"]]);
  });
});

describe("note", () => {
  it("is empty at first, then keeps what was saved for every device", async () => {
    const { desktop, phone } = await setup();
    expect(await (await phone.call("GET", "/api/note")).json()).toEqual({
      text: "",
      updated_at: null,
    });
    expect((await desktop.call("PUT", "/api/note", { text: "Call the landlord" })).status).toBe(
      200,
    );
    const note = Note.parse(await (await phone.call("GET", "/api/note")).json());
    expect(note.text).toBe("Call the landlord");
    expect(note.updated_at).not.toBeNull();
    expect((await desktop.call("PUT", "/api/note", { text: "x".repeat(20_001) })).status).toBe(400);
  });
});

describe("schedule", () => {
  it("has no slots before onboarding", async () => {
    const { phone } = await setup({ onboarded: false });
    const s = await schedule(phone);
    expect(s.checkins_on).toBe(false);
    expect(s.slots).toEqual([]);
    expect(s.days).toHaveLength(9);
  });

  it("lists exact instants, with the 2am slot on the previous logical day", async () => {
    const { phone } = await setup();
    const s = await schedule(phone);
    expect(s.checkins_on).toBe(true);
    expect(s.slots.slice(0, 4)).toEqual([
      expect.objectContaining({ slot: "morning", logical_date: "2027-01-11", at: MORNING }),
      expect.objectContaining({ slot: "afternoon", at: "2027-01-11T21:00:00.000Z" }),
      expect.objectContaining({ slot: "evening", at: "2027-01-12T02:00:00.000Z" }),
      expect.objectContaining({
        slot: "late_night",
        logical_date: "2027-01-11",
        at: "2027-01-12T07:00:00.000Z",
      }),
    ]);
    expect(s.slots).toHaveLength(28);
    expect(s.today.logical_date).toBe("2027-01-11");
    expect(s.days[0]?.logical_date).toBe("2027-01-10");
    expect(s.days[1]).toEqual({
      logical_date: "2027-01-11",
      starts_at: "2027-01-11T10:00:00.000Z",
      ends_at: "2027-01-12T10:00:00.000Z",
    });
  });

  it("keeps a slot that is still open", async () => {
    const { phone, clock } = await setup();
    clock.set("2027-01-11T17:00:00.000Z"); // an hour after the morning slot
    const s = await schedule(phone);
    expect(s.slots[0]).toMatchObject({ slot: "morning", expires_at: "2027-01-11T17:30:00.000Z" });
  });
});

describe("check-in tick", () => {
  it("creates due check-ins and expires them after 90 minutes", async () => {
    const { conn, clock, phone } = await setup();
    clock.set(MORNING);
    runCheckinTick(conn.db, clock.now());
    const claim = ClaimResponse.parse(
      await (
        await phone.call("POST", "/api/checkins/claim", {
          slot: "morning",
          logical_date: "2027-01-11",
        })
      ).json(),
    );
    expect(claim.checkin.status).toBe("pending");

    clock.advance(90 * MIN);
    runCheckinTick(conn.db, clock.now());
    const row = conn.db.query.checkins.findFirst();
    expect(row.sync()?.status).toBe("expired");
  });

  it("records slots missed while the server was down as expired, never pending", async () => {
    const { conn, clock } = await setup();
    clock.set("2027-01-12T12:00:00.000Z"); // down since before the morning slot on the 11th
    runCheckinTick(conn.db, clock.now());
    const rows = conn.db.query.checkins.findMany().sync();
    // 4 slots of the 11th, plus the 10th's, from after they were turned on.
    expect(rows.map((r) => r.status)).toEqual(Array(rows.length).fill("expired"));
    expect(rows.filter((r) => r.logicalDate === "2027-01-11")).toHaveLength(4);
    expect(rows.some((r) => r.scheduledAt < "2027-01-10T00:00:00.000Z")).toBe(false);
  });

  it("does nothing before onboarding", async () => {
    const { conn, clock } = await setup({ onboarded: false });
    clock.set("2027-01-12T12:00:00.000Z");
    runCheckinTick(conn.db, clock.now());
    expect(conn.db.query.checkins.findMany().sync()).toEqual([]);
  });
});

describe("claim", () => {
  const morning = { slot: "morning", logical_date: "2027-01-11" };

  it("gives the check-in to the first device only", async () => {
    const { clock, desktop, phone } = await setup();
    clock.set(MORNING);
    const first = ClaimResponse.parse(
      await (await desktop.call("POST", "/api/checkins/claim", morning)).json(),
    );
    expect(first.claimed).toBe(true);
    expect(first.checkin.delivered_to).toBe(desktop.id);

    clock.advance(30 * 1000);
    const second = ClaimResponse.parse(
      await (await phone.call("POST", "/api/checkins/claim", morning)).json(),
    );
    expect(second.claimed).toBe(false);

    const again = ClaimResponse.parse(
      await (await desktop.call("POST", "/api/checkins/claim", morning)).json(),
    );
    expect(again.claimed).toBe(true);
  });

  it("moves a released check-in to the next device that claims it", async () => {
    const { conn, clock, desktop, phone } = await setup();
    clock.set(MORNING);
    const { checkin } = ClaimResponse.parse(
      await (await desktop.call("POST", "/api/checkins/claim", morning)).json(),
    );

    expect((await phone.call("POST", `/api/checkins/${checkin.id}/release`)).status).toBe(409);
    clock.advance(12 * MIN);
    const released = Checkin.parse(
      await (await desktop.call("POST", `/api/checkins/${checkin.id}/release`)).json(),
    );
    expect(released.released_at).not.toBeNull();

    clock.advance(3 * MIN);
    const taken = ClaimResponse.parse(
      await (await phone.call("POST", "/api/checkins/claim", morning)).json(),
    );
    expect(taken).toMatchObject({
      claimed: true,
      checkin: { delivered_to: phone.id, released_at: null },
    });
    const events = conn.db.select().from(appEvents).all();
    expect(events.map((e) => e.kind)).toContain("checkin_handoff");
  });

  it("is held again by the device that let go of it, if it asks first", async () => {
    const { clock, desktop, phone } = await setup();
    clock.set(MORNING);
    const claim = async (device: typeof phone) =>
      ClaimResponse.parse(await (await device.call("POST", "/api/checkins/claim", morning)).json());
    const { checkin } = await claim(desktop);
    await desktop.call("POST", `/api/checkins/${checkin.id}/release`);
    expect(await claim(desktop)).toMatchObject({ claimed: true, checkin: { released_at: null } });
    expect((await claim(phone)).claimed).toBe(false);
  });

  it("moves on from a PC that isn't heard from any more", async () => {
    const { clock, desktop, phone } = await setup();
    clock.set(MORNING);
    const claim = async (device: typeof phone) =>
      ClaimResponse.parse(await (await device.call("POST", "/api/checkins/claim", morning)).json());
    await claim(desktop);
    // It waits for changes, so it's on.
    for (let i = 0; i < 4; i++) {
      clock.advance(MIN);
      await desktop.call("GET", "/api/devices/me");
    }
    expect((await claim(phone)).claimed).toBe(false);
    clock.advance(4 * MIN);
    expect(await claim(phone)).toMatchObject({
      claimed: true,
      checkin: { delivered_to: phone.id },
    });
    // A phone is quiet between its syncs, and keeps the one it asks.
    clock.advance(10 * MIN);
    expect((await claim(desktop)).claimed).toBe(false);
  });

  it("frees a removed device's check-in for the next one", async () => {
    const { clock, desktop, phone } = await setup();
    clock.set(MORNING);
    await desktop.call("POST", "/api/checkins/claim", morning);
    const claim = async () =>
      ClaimResponse.parse(await (await phone.call("POST", "/api/checkins/claim", morning)).json());
    expect((await claim()).claimed).toBe(false);

    expect((await phone.call("DELETE", `/api/devices/${desktop.id}`)).status).toBe(200);
    expect(await claim()).toMatchObject({ claimed: true, checkin: { delivered_to: phone.id } });
  });

  it("refuses a slot that isn't due yet, and doesn't hand out an expired one", async () => {
    const { clock, phone } = await setup();
    const early = await phone.call("POST", "/api/checkins/claim", morning);
    expect(early.status).toBe(409);
    expect(ErrorResponse.parse(await early.json()).error).toBe("not_due");

    clock.set("2027-01-11T17:31:00.000Z");
    const late = ClaimResponse.parse(
      await (await phone.call("POST", "/api/checkins/claim", morning)).json(),
    );
    expect(late).toMatchObject({ claimed: false, checkin: { status: "expired" } });
  });
});

describe("answer", () => {
  it("stores an answer without a claim (offline phone)", async () => {
    const { clock, phone } = await setup();
    clock.set("2027-01-11T16:01:00.000Z");
    const res = AnswerResponse.parse(
      await (
        await phone.call("POST", "/api/checkins/answer", answer({ energy: 2, tags: ["work"] }))
      ).json(),
    );
    expect(res.accepted).toBe(true);
    expect(res.checkin).toMatchObject({
      status: "answered",
      mood: 4,
      energy: 2,
      // An old id arrives (an older app's offline queue) and is stored as its text.
      tags: ["Work"],
      delivered_to: phone.id,
      responded_at: MORNING,
    });
  });

  it("adds a dictated note to the same answer and links its clip", async () => {
    const { conn, clock, desktop } = await setup();
    clock.set("2027-01-11T16:01:00.000Z");
    await desktop.call("POST", "/api/checkins/answer", answer());
    conn.db
      .insert(audio)
      .values({
        id: "clip-0001",
        path: "audio/clip-0001.webm",
        mediaType: "audio/webm",
        durationS: 8,
        transcript: "Slept badly.",
        model: "large-v3-turbo",
        deleteAfter: "2027-01-18T16:01:00.000Z",
        createdAt: "2027-01-11T16:01:00.000Z",
      })
      .run();
    const res = AnswerResponse.parse(
      await (
        await desktop.call(
          "POST",
          "/api/checkins/answer",
          answer({ mood: undefined, note: "Slept badly.", audio_ids: ["clip-0001"] }),
        )
      ).json(),
    );
    expect(res.checkin).toMatchObject({ mood: 4, note: "Slept badly." });
    const clip = conn.db.select().from(audio).get();
    expect(clip?.checkinId).toBe(res.checkin.id);
  });

  it("lets a late answer replace expired", async () => {
    const { conn, clock, phone } = await setup();
    clock.set("2027-01-11T20:00:00.000Z");
    runCheckinTick(conn.db, clock.now());
    const res = AnswerResponse.parse(
      await (await phone.call("POST", "/api/checkins/answer", answer())).json(),
    );
    expect(res.checkin.status).toBe("answered");
  });

  it("requires a mood, or late_night for the 2am check-in, unless skipped", async () => {
    const { clock, phone } = await setup();
    clock.set("2027-01-12T07:05:00.000Z");
    expect(
      (await phone.call("POST", "/api/checkins/answer", answer({ mood: undefined }))).status,
    ).toBe(400);
    const late = answer({ slot: "late_night", mood: undefined, answer_id: "answer-0002" });
    expect((await phone.call("POST", "/api/checkins/answer", late)).status).toBe(400);
    const skipped = AnswerResponse.parse(
      await (await phone.call("POST", "/api/checkins/answer", { ...late, skipped: true })).json(),
    );
    expect(skipped.checkin.status).toBe("skipped");
  });

  it("updates with the same answer_id (the 2am follow-up) and keeps omitted fields", async () => {
    const { clock, phone } = await setup();
    clock.set("2027-01-12T07:01:00.000Z");
    const base = {
      slot: "late_night",
      answer_id: "late-0001",
      responded_at: "2027-01-12T07:01:00.000Z",
    };
    await phone.call(
      "POST",
      "/api/checkins/answer",
      answer({ ...base, mood: undefined, late_night: "intentional" }),
    );
    clock.advance(MIN);
    const res = AnswerResponse.parse(
      await (
        await phone.call(
          "POST",
          "/api/checkins/answer",
          answer({ ...base, responded_at: "2027-01-12T07:02:00.000Z", mood: 3, tags: ["gaming"] }),
        )
      ).json(),
    );
    expect(res.checkin).toMatchObject({
      late_night: "intentional",
      mood: 3,
      tags: ["Gaming"],
      responded_at: "2027-01-12T07:01:00.000Z",
    });
  });

  it("keeps the first answer when a second device answers too", async () => {
    const { conn, clock, desktop, phone } = await setup();
    clock.set("2027-01-11T16:10:00.000Z");
    await phone.call("POST", "/api/checkins/answer", answer({ mood: 2 }));
    const res = AnswerResponse.parse(
      await (
        await desktop.call(
          "POST",
          "/api/checkins/answer",
          answer({ answer_id: "answer-0009", mood: 5 }),
        )
      ).json(),
    );
    expect(res).toMatchObject({ accepted: false, checkin: { mood: 2 } });
    const kinds = conn.db
      .select()
      .from(appEvents)
      .all()
      .map((e) => e.kind);
    expect(kinds).toContain("checkin_duplicate_answer");
  });

  it("refuses an answer for a slot that hasn't come yet", async () => {
    const { phone } = await setup();
    expect((await phone.call("POST", "/api/checkins/answer", answer())).status).toBe(409);
  });
});

describe("basics", () => {
  const input = { label: "Meds", active: true, sort: 0 };

  it("creates, edits and lists basics, including inactive ones", async () => {
    const { desktop, phone } = await setup();
    expect((await desktop.call("PUT", "/api/basics/basic-meds", input)).status).toBe(200);
    await desktop.call("PUT", "/api/basics/basic-water", { ...input, label: "Water", sort: 1 });
    await desktop.call("PUT", "/api/basics/basic-water", {
      ...input,
      label: "Water",
      sort: 1,
      active: false,
    });

    const all = BasicsResponse.parse(await (await desktop.call("GET", "/api/basics")).json());
    expect(all.basics.map((b) => [b.label, b.active])).toEqual([
      ["Meds", true],
      ["Water", false],
    ]);
    const s = await schedule(phone);
    expect(s.basics.map((b) => b.label)).toEqual(["Meds"]);
  });

  it("changes only what's sent, and puts them in order", async () => {
    const { desktop, phone } = await setup();
    const ids = ["basic-meds", "basic-water", "basic-walk"];
    for (const [sort, id] of ids.entries()) {
      await desktop.call("PUT", `/api/basics/${id}`, { ...input, label: id, sort });
    }
    await phone.call("PATCH", "/api/basics/basic-water", { label: "Water" });
    const res = await desktop.call("PATCH", "/api/basics/basic-water", { active: false });
    const water = { id: "basic-water", label: "Water", window: "any", active: false, sort: 1 };
    expect(await res.json()).toEqual(water);
    expect((await desktop.call("PATCH", "/api/basics/basic-none", { sort: 1 })).status).toBe(404);

    const order = ["basic-walk", "basic-meds", "basic-water"];
    const sorted = await phone.call("PUT", "/api/basics/order", { ids: order });
    expect(BasicsResponse.parse(await sorted.json()).basics.map((b) => b.id)).toEqual(order);
  });

  it("leaves out the time of day that apps from before 1.0.2 send", async () => {
    const { phone } = await setup();
    const evening = { ...input, window: "evening" };
    const saved = await phone.call("PUT", "/api/basics/basic-meds", evening);
    expect(await saved.json()).toEqual({ id: "basic-meds", ...input, window: "any" });
    const changed = await phone.call("PATCH", "/api/basics/basic-meds", { window: "morning" });
    expect(await changed.json()).toEqual({ id: "basic-meds", ...input, window: "any" });
  });

  it("logs done and not done idempotently", async () => {
    const { desktop, phone } = await setup();
    await desktop.call("PUT", "/api/basics/basic-meds", input);
    const tick = { logical_date: "2027-01-11", done: true, at: START };
    for (let i = 0; i < 2; i++) {
      const res = await phone.call("PUT", "/api/basics/basic-meds/log", tick);
      expect(BasicLogResponse.parse(await res.json()).done).toBe(true);
    }
    let s = await schedule(phone);
    expect(s.today.done_basic_ids).toEqual(["basic-meds"]);

    await phone.call("PUT", "/api/basics/basic-meds/log", { ...tick, done: false });
    s = await schedule(phone);
    expect(s.today.done_basic_ids).toEqual([]);
  });

  it("rejects an unknown basic, a bad id and a future day", async () => {
    const { desktop } = await setup();
    await desktop.call("PUT", "/api/basics/basic-meds", input);
    const tick = { logical_date: "2027-01-11", done: true, at: START };
    expect((await desktop.call("PUT", "/api/basics/basic-none/log", tick)).status).toBe(404);
    expect((await desktop.call("PUT", "/api/basics/x/log", tick)).status).toBe(400);
    const future = { ...tick, logical_date: "2027-01-12" };
    expect((await desktop.call("PUT", "/api/basics/basic-meds/log", future)).status).toBe(400);
  });
});

/** What `GET /api/today` offers as the last unanswered check-in. */
const unanswered = async (device: {
  call: (method: string, path: string) => Response | Promise<Response>;
}) => TodayResponse.parse(await (await device.call("GET", "/api/today")).json()).unanswered_checkin;

describe("the last unanswered check-in", () => {
  it("is today's latest one, expired or not, until it's answered or skipped", async () => {
    const { conn, clock, desktop, phone } = await setup();
    runCheckinTick(conn.db, clock.now());
    expect(await unanswered(desktop)).toBeNull();

    // Due, and shown on the phone: the PC can offer it too.
    clock.set(MORNING);
    await phone.call("POST", "/api/checkins/claim", {
      slot: "morning",
      logical_date: "2027-01-11",
    });
    expect(await unanswered(desktop)).toEqual({
      slot: "morning",
      logical_date: "2027-01-11",
      at: MORNING,
      expires_at: "2027-01-11T17:30:00.000Z",
    });

    clock.set("2027-01-11T20:00:00.000Z"); // expired
    runCheckinTick(conn.db, clock.now());
    expect(await unanswered(desktop)).toMatchObject({ slot: "morning" });
    await desktop.call("POST", "/api/checkins/answer", answer());
    expect(await unanswered(desktop)).toBeNull();

    clock.set("2027-01-11T21:00:00.000Z");
    runCheckinTick(conn.db, clock.now());
    expect(await unanswered(desktop)).toMatchObject({ slot: "afternoon" });
    await desktop.call(
      "POST",
      "/api/checkins/answer",
      answer({ slot: "afternoon", answer_id: "answer-0002", mood: undefined, skipped: true }),
    );
    expect(await unanswered(desktop)).toBeNull();
  });

  it("is never the 2am one, and none is left once the day is over", async () => {
    const { conn, clock, desktop } = await setup();
    // 1:59 AM: the evening one still counts as today's.
    clock.set("2027-01-12T06:57:00.000Z");
    runCheckinTick(conn.db, clock.now());
    expect(await unanswered(desktop)).toMatchObject({
      slot: "evening",
      logical_date: "2027-01-11",
    });
    clock.set("2027-01-12T07:00:00.000Z");
    runCheckinTick(conn.db, clock.now());
    expect(await unanswered(desktop)).toBeNull();

    // 4:59 AM, then 5:00 AM: a new day with nothing due yet.
    const late = await setup();
    late.conn.db.delete(checkins).run();
    putSettings(late.conn.db, {
      ...DEFAULT_SETTINGS,
      checkins_since: everyCheckin(TURNED_ON),
      checkin_times: { ...DEFAULT_SETTINGS.checkin_times, evening: "04:00", late_night: "04:30" },
    });
    late.clock.set("2027-01-12T09:15:00.000Z");
    runCheckinTick(late.conn.db, late.clock.now());
    expect(await unanswered(late.desktop)).toMatchObject({ slot: "evening" });
    late.clock.set("2027-01-12T10:00:00.000Z");
    runCheckinTick(late.conn.db, late.clock.now());
    expect(await unanswered(late.desktop)).toBeNull();
  });
});

describe("correcting a mood", () => {
  it("changes the mood and leaves the rest of the answer", async () => {
    const { clock, desktop, phone } = await setup();
    clock.set("2027-01-11T16:01:00.000Z");
    const { checkin } = AnswerResponse.parse(
      await (
        await phone.call("POST", "/api/checkins/answer", answer({ note: "Slow start.", energy: 2 }))
      ).json(),
    );
    clock.advance(3 * 24 * 60 * MIN);
    const path = `/api/checkins/${checkin.id}/mood`;
    const changed = Checkin.parse(await (await desktop.call("PUT", path, { mood: 2 })).json());
    expect(changed).toEqual({ ...checkin, mood: 2 });
    expect((await desktop.call("PUT", path, { mood: 6 })).status).toBe(400);
  });

  it("needs an answered mood", async () => {
    const { conn, clock, desktop } = await setup();
    expect((await desktop.call("PUT", "/api/checkins/none/mood", { mood: 2 })).status).toBe(404);
    clock.set("2027-01-11T20:00:00.000Z");
    runCheckinTick(conn.db, clock.now());
    const missed = conn.db.select().from(checkins).get();
    const res = await desktop.call("PUT", `/api/checkins/${missed?.id}/mood`, { mood: 2 });
    expect(res.status).toBe(409);
    expect(conn.db.select().from(checkins).get()?.mood).toBeNull();
  });
});
