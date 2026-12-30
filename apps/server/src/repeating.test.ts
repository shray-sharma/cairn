import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PairResponse, Task, TodayResponse, type TaskInput, type TaskRepeat } from "@cairn/shared";
import { createApp } from "./app.ts";
import { createPairingCode } from "./devices.ts";
import { getSettings, toSettingsPayload } from "./settings.ts";
import { nextTaskId, rollForward, startDay } from "./tasks.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// Monday 2027-01-11, 10:00 EST (America/New_York, the default zone).
const START = "2027-01-11T15:00:00.000Z";
/** 10:00 EST on a day. */
const at = (date: string) => `${date}T15:00:00.000Z`;

const tuesdays: TaskRepeat = {
  after_done: false,
  every: 1,
  unit: "week",
  weekdays: [2],
  month_day: null,
  from: "2027-01-12",
};
const afterDays = (every: number): TaskRepeat => ({
  after_done: true,
  every,
  unit: "day",
  weekdays: [],
  month_day: null,
  from: null,
});

const input = (overrides: Partial<TaskInput> = {}): TaskInput => ({
  title: "Trash",
  description: null,
  status: "open",
  parent_id: null,
  scheduled_date: null,
  due_date: null,
  starred: false,
  ...overrides,
});

async function setup() {
  const conn = testConnection();
  let current = new Date(START);
  const now = () => current;
  const set = (iso: string) => {
    current = new Date(iso);
  };
  const app = createApp({
    db: conn.db,
    log: silentLog,
    corsOrigins: [],
    now,
    dataDir: mkdtempSync(path.join(tmpdir(), "cairn-repeat-")),
  });
  const { code } = createPairingCode(conn.db, now());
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

  const ok = async (method: string, url: string, body?: unknown) => {
    const res = await call(method, url, body);
    expect(res.status).toBe(200);
    return Task.parse(await res.json());
  };
  const put = (id: string, overrides: Partial<TaskInput> = {}) =>
    ok("PUT", `/api/tasks/${id}`, input(overrides));
  const status = (id: string, value: string, doneOn?: string) =>
    ok("PUT", `/api/tasks/${id}/status`, { status: value, done_on: doneOn });
  const skip = (id: string, date: string | null) => ok("POST", `/api/tasks/${id}/skip`, { date });
  const today = async () => TodayResponse.parse(await (await call("GET", "/api/today")).json());
  /** What the scheduler does at a day's start. */
  const morning = (date: string) => {
    set(at(date));
    rollForward(conn.db, now());
    return startDay(conn.db, now());
  };
  const read = async (id: string) => {
    const t = await today();
    return [...t.picks, ...t.backlog, ...(t.repeating ?? [])].find((task) => task.id === id);
  };
  const count = () => conn.sqlite.prepare("SELECT count(*) FROM tasks").pluck().get();

  /** A task that repeats on Tuesdays, next due on the 12th. */
  const trash = () => put("trash-001", { scheduled_date: "2027-01-12", repeat: tuesdays });

  return { conn, set, call, ok, put, status, skip, today, morning, read, count, trash };
}

const NEXT = nextTaskId("trash-001");

describe("ticking a repeating task", () => {
  it("makes the next one once, whatever is replayed", async () => {
    const { trash, put, status, read, count } = await setup();
    await trash();
    await put("trash-001", {
      scheduled_date: "2027-01-12",
      repeat: tuesdays,
      starred: true,
      description: "Both bins",
    });

    const done = await status("trash-001", "done");
    expect(done.next_date).toBe("2027-01-19");
    expect(NEXT).toMatch(/^[0-9a-f]{32}$/);
    expect(await read(NEXT)).toMatchObject({
      title: "Trash",
      description: "Both bins",
      starred: true,
      status: "open",
      scheduled_date: "2027-01-19",
      pick_date: null,
      repeat: tuesdays,
      next_date: null,
    });

    await put(NEXT, { scheduled_date: "2027-01-21", repeat: tuesdays });
    await status("trash-001", "done");
    expect((await read(NEXT))?.scheduled_date).toBe("2027-01-21");
    expect(count()).toBe(2);
  });

  it("takes the next one away when unticked, and brings it back", async () => {
    const { trash, status, read, count, set, conn } = await setup();
    await trash();
    await status("trash-001", "done");
    expect((await status("trash-001", "open")).next_date).toBeNull();
    expect(await read(NEXT)).toBeUndefined();
    const stored = conn.sqlite.prepare("SELECT status FROM tasks WHERE id = ?").pluck().get(NEXT);
    expect(stored).toBe("dropped");

    set(at("2027-01-20"));
    await status("trash-001", "done");
    expect((await read(NEXT))?.scheduled_date).toBe("2027-01-26");
    expect(count()).toBe(2);
  });

  it("ends the rule on an unticked task whose next one is done", async () => {
    const { trash, status, count } = await setup();
    await trash();
    await status("trash-001", "done");
    await status(NEXT, "done");
    expect((await status("trash-001", "open")).repeat).toBeNull();
    await status("trash-001", "done");
    expect(count()).toBe(3);
  });

  it.each([
    ["a day early", "2027-01-11", "2027-01-19"],
    ["three days late", "2027-01-15", "2027-01-19"],
    ["a week late", "2027-01-19", "2027-01-26"],
  ])("counts from the later day when ticked %s", async (_, ticked, next) => {
    const { trash, status, set } = await setup();
    await trash();
    set(at(ticked));
    expect((await status("trash-001", "done")).next_date).toBe(next);
  });

  it.each([
    ["04:59", "2027-01-15T09:59:00.000Z", "2027-01-15"],
    ["05:00", "2027-01-15T10:00:00.000Z", "2027-01-16"],
    ["04:59 after the clocks go forward", "2027-03-14T08:59:00.000Z", "2027-03-14"],
    ["05:00 after the clocks go forward", "2027-03-14T09:00:00.000Z", "2027-03-15"],
    ["04:59 after the clocks go back", "2027-11-07T09:59:00.000Z", "2027-11-07"],
    ["05:00 after the clocks go back", "2027-11-07T10:00:00.000Z", "2027-11-08"],
  ])("goes by the logical date at %s", async (_, instant, next) => {
    const { put, status, set } = await setup();
    await put("sheets-01", { repeat: afterDays(1) });
    set(instant);
    expect((await status("sheets-01", "done")).next_date).toBe(next);
  });

  it("counts from the day a late tick was made, unless that's after today", async () => {
    const { put, status, set } = await setup();
    await put("sheets-01", { repeat: afterDays(7) });
    await put("sheets-02", { repeat: afterDays(7) });
    set(at("2027-01-14"));
    expect((await status("sheets-01", "done", "2027-01-12")).next_date).toBe("2027-01-19");
    expect((await status("sheets-02", "done", "2027-02-01")).next_date).toBe("2027-01-21");
  });

  it("leaves today's to do when yesterday's tick comes after the day began", async () => {
    const { put, ok, morning, today } = await setup();
    const daily = { ...tuesdays, weekdays: [0, 1, 2, 3, 4, 5, 6], from: "2027-01-11" };
    await put("pills-001", { scheduled_date: "2027-01-11", repeat: daily });
    morning("2027-01-11");
    morning("2027-01-13");
    const tick = { status: "done", done_on: "2027-01-11", seen_date: "2027-01-11" };
    const done = await ok("PUT", "/api/tasks/pills-001/status", tick);
    expect(done.next_date).toBe("2027-01-13");
    const next = (await today()).picks.find((t) => t.id === nextTaskId("pills-001"));
    expect(next).toMatchObject({ status: "open", scheduled_date: "2027-01-13" });
  });

  it("goes to the time after its own when ticked early and sent on its day", async () => {
    const { trash, ok, morning } = await setup();
    await trash();
    morning("2027-01-12");
    const tick = { status: "done", done_on: "2027-01-11", seen_date: "2027-01-12" };
    const done = await ok("PUT", "/api/tasks/trash-001/status", tick);
    expect(done.next_date).toBe("2027-01-19");
  });

  it("keeps the rule through a save without one, and clears it for a goal or null", async () => {
    const { trash, put, status, call } = await setup();
    await trash();
    expect((await put("trash-001", { title: "Trash out" })).repeat).toEqual(tuesdays);
    const patched = await call("PATCH", "/api/tasks/trash-001", { title: "Trash" });
    expect(Task.parse(await patched.json()).repeat).toEqual(tuesdays);
    expect((await status("trash-001", "dropped")).repeat).toEqual(tuesdays);
    expect((await status("trash-001", "someday")).repeat).toBeNull();
    await trash();
    expect((await put("trash-001", { repeat: null })).repeat).toBeNull();
    const alone = await call("PATCH", "/api/tasks/trash-001", { done_on: "2027-01-11" });
    expect(alone.status).toBe(400);
  });
});

describe("skip this time", () => {
  it("counts from the day a late skip was made", async () => {
    const { put, ok, set } = await setup();
    await put("sheets-01", { scheduled_date: "2027-01-11", repeat: afterDays(3) });
    set(at("2027-01-13"));
    const skipped = await ok("POST", "/api/tasks/sheets-01/skip", {
      date: "2027-01-11",
      on: "2027-01-11",
    });
    expect(skipped.scheduled_date).toBe("2027-01-14");
  });

  it("moves to the next day once", async () => {
    const { trash, skip, morning } = await setup();
    await trash();
    morning("2027-01-12");
    const skipped = await skip("trash-001", "2027-01-12");
    expect(skipped).toMatchObject({
      status: "open",
      scheduled_date: "2027-01-19",
      pick_date: null,
      pick_order: null,
      rolled_count: 0,
    });
    expect((await skip("trash-001", "2027-01-12")).scheduled_date).toBe("2027-01-19");
  });

  it("counts from today for an overdue one, and leaves one that doesn't repeat", async () => {
    const { trash, put, skip, set, call } = await setup();
    await trash();
    await put("once-0001", { scheduled_date: "2027-01-12" });
    set(at("2027-01-27"));
    expect((await skip("trash-001", "2027-01-12")).scheduled_date).toBe("2027-02-02");
    expect((await skip("once-0001", "2027-01-12")).scheduled_date).toBe("2027-01-12");
    const missing = await call("POST", "/api/tasks/nothing-1/skip", { date: null });
    expect(missing.status).toBe(404);
  });
});

describe("the start of a day", () => {
  it("picks what was planned for it, after the picks already there", async () => {
    const { put, call, morning, today } = await setup();
    await put("mine-0001");
    await put("later-001", { scheduled_date: "2027-01-12" });
    await put("star-0001", { scheduled_date: "2027-01-12", starred: true });
    await put("past-0001", { scheduled_date: "2027-01-08" });
    await call("PUT", "/api/days/2027-01-12/picks", { task_ids: ["mine-0001"] });

    expect(morning("2027-01-12")).toBe(2);
    expect((await today()).picks.map((t) => t.id)).toEqual(["mine-0001", "star-0001", "later-001"]);
  });

  it("counts yesterday as handled the first time", async () => {
    const { put, morning, today } = await setup();
    await put("today-001", { scheduled_date: "2027-01-11" });
    await put("past-0001", { scheduled_date: "2027-01-10" });
    expect(morning("2027-01-11")).toBe(1);
    expect((await today()).picks.map((t) => t.id)).toEqual(["today-001"]);
  });

  it("leaves a task moved back to the backlog there", async () => {
    const { put, call, morning, today } = await setup();
    await put("later-001", { scheduled_date: "2027-01-12" });
    morning("2027-01-12");
    await call("DELETE", "/api/days/2027-01-12/picks/later-001");
    expect(morning("2027-01-12")).toBe(0);
    expect((await today()).backlog.map((t) => t.id)).toEqual(["later-001"]);
  });

  it("catches up on the days the server was off", async () => {
    const { put, morning, today } = await setup();
    morning("2027-01-11");
    await put("one-00001", { scheduled_date: "2027-01-12" });
    await put("three-001", { scheduled_date: "2027-01-14" });
    await put("four-0001", { scheduled_date: "2027-01-15" });
    expect(morning("2027-01-14")).toBe(2);
    expect((await today()).picks.map((t) => t.id)).toEqual(["one-00001", "three-001"]);
  });

  it("moves an unfinished repeating task to its latest day", async () => {
    const { trash, put, morning, read, count } = await setup();
    morning("2027-01-11");
    await trash();
    await put("sheets-01", { scheduled_date: "2027-01-12", repeat: afterDays(7) });
    morning("2027-01-27");
    expect(await read("trash-001")).toMatchObject({
      scheduled_date: "2027-01-26",
      pick_date: "2027-01-27",
    });
    expect((await read("sheets-01"))?.scheduled_date).toBe("2027-01-12");
    expect(count()).toBe(2);
    // Unfinished, it goes back to the backlog like any pick, and waits there.
    morning("2027-01-28");
    expect(await read("trash-001")).toMatchObject({ pick_date: null, rolled_count: 1 });
  });

  it("keeps its marker out of the settings", async () => {
    const { conn, morning } = await setup();
    morning("2027-01-12");
    expect(JSON.stringify(toSettingsPayload(getSettings(conn.db)))).not.toContain("day_start");
  });
});

describe("the Repeating list", () => {
  it("holds the ones still to come, by date then title, and not in the backlog", async () => {
    const { put, today } = await setup();
    await put("b-000001", { title: "Sheets", scheduled_date: "2027-01-19", repeat: tuesdays });
    await put("a-000001", { title: "Trash", scheduled_date: "2027-01-12", repeat: tuesdays });
    await put("c-000001", { title: "Plants", scheduled_date: "2027-01-19", repeat: tuesdays });
    await put("d-000001", { title: "Now", scheduled_date: "2027-01-11", repeat: afterDays(2) });
    await put("e-000001", { title: "Once", scheduled_date: "2027-01-19" });
    const t = await today();
    expect(t.repeating?.map((task) => task.title)).toEqual(["Trash", "Plants", "Sheets"]);
    expect(t.backlog.map((task) => task.title).toSorted()).toEqual(["Now", "Once"]);
  });
});

describe("capture", () => {
  const item = {
    type: "task",
    title: "Rent",
    start: "2027-02-01",
    end: null,
    all_day: false,
    date_confidence: "high",
    date_reasoning: null,
    notes: null,
    repeat: { ...tuesdays, unit: "month", weekdays: [], month_day: 1, from: "2027-02-01" },
  };

  it("saves a repeating task added by hand, and only a task repeats", async () => {
    const { call, read } = await setup();
    const note = { ...item, type: "note", start: null };
    const refused = await call("POST", "/api/captures/capture-0001/confirm", { items: [note] });
    expect(refused.status).toBe(400);
    const saved = await call("POST", "/api/captures/capture-0001/confirm", { items: [item] });
    expect(saved.status).toBe(200);
    expect((await read("capture-0001-1"))?.repeat).toEqual(item.repeat);
  });
});
