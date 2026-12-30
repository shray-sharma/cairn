import { describe, expect, it } from "vitest";
import {
  ErrorResponse,
  PairResponse,
  PicksResponse,
  Task,
  TodayResponse,
  DaysResponse,
  type TaskInput,
} from "@cairn/shared";
import { createApp } from "./app.ts";
import { calendarCache } from "./db/schema.ts";
import { createPairingCode } from "./devices.ts";
import { rollForward } from "./tasks.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

// 2027-01-11 10:00 EST (America/New_York, the default zone). Logical day 2027-01-11.
const START = "2027-01-11T15:00:00.000Z";

async function setup(start = START) {
  const conn = testConnection();
  let current = new Date(start);
  const clock = {
    now: () => current,
    set: (iso: string) => {
      current = new Date(iso);
    },
  };
  const app = createApp({ db: conn.db, log: silentLog, corsOrigins: [], now: clock.now });
  const { code } = createPairingCode(conn.db, clock.now());
  const paired = await app.request("/api/pair", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code, name: "desktop", kind: "desktop" }),
  });
  const { token } = PairResponse.parse(await paired.json());
  const call = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  let n = 0;
  async function task(overrides: Partial<TaskInput> & { id?: string } = {}) {
    const { id = `task-${String(++n).padStart(4, "0")}`, ...rest } = overrides;
    const res = await call("PUT", `/api/tasks/${id}`, input(rest));
    expect(res.status).toBe(200);
    return Task.parse(await res.json());
  }
  const today = async (query = "") =>
    TodayResponse.parse(await (await call("GET", `/api/today${query}`)).json());
  const pick = (date: string, ids: string[]) =>
    call("PUT", `/api/days/${date}/picks`, { task_ids: ids });

  return { conn, clock, call, task, today, pick };
}

const input = (overrides: Partial<TaskInput> = {}): TaskInput => ({
  title: "A task",
  description: null,
  status: "open",
  parent_id: null,
  scheduled_date: null,
  due_date: null,
  starred: false,
  ...overrides,
});

describe("tasks", () => {
  it("creates, edits and completes a task; replaying a PUT is harmless", async () => {
    const { task, call, clock } = await setup();
    const created = await task({ id: "task-a000", title: "Write report" });
    expect(created).toMatchObject({ status: "open", source: "manual", rolled_count: 0 });
    expect(created.created_at).toBe(START);

    clock.set("2027-01-11T16:00:00.000Z");
    const done = await task({ id: "task-a000", title: "Write report", status: "done" });
    expect(done.completed_at).toBe("2027-01-11T16:00:00.000Z");
    expect(done.created_at).toBe(START);

    clock.set("2027-01-11T17:00:00.000Z");
    const again = await task({ id: "task-a000", title: "Write report", status: "done" });
    expect(again.completed_at).toBe("2027-01-11T16:00:00.000Z");

    const reopened = await task({ id: "task-a000", title: "Write report" });
    expect(reopened.completed_at).toBeNull();

    const bad = await call("PUT", "/api/tasks/task-a000", input({ title: "  " }));
    expect(bad.status).toBe(400);
  });

  it("a status sent on its own leaves edits made since alone", async () => {
    const { task, call, pick, today, clock } = await setup();
    const status = (id: string, value: string) =>
      call("PUT", `/api/tasks/${id}/status`, { status: value });
    await task({ id: "task-a000", title: "Call dentist" });
    await pick("2027-01-11", ["task-a000"]);
    // Edited on the PC while the phone, offline, still has the old title and ticks it.
    await task({ id: "task-a000", title: "Call dentist about the crown", description: "Friday" });

    clock.set("2027-01-11T16:00:00.000Z");
    const res = await status("task-a000", "done");
    expect(res.status).toBe(200);
    const done = Task.parse(await res.json());
    expect(done).toMatchObject({
      title: "Call dentist about the crown",
      description: "Friday",
      status: "done",
      completed_at: "2027-01-11T16:00:00.000Z",
      pick_date: "2027-01-11",
    });

    // Sent twice: still done at the first time. Then reopened, and dropped out of the picks.
    clock.set("2027-01-11T17:00:00.000Z");
    const again = Task.parse(await (await status("task-a000", "done")).json());
    expect(again.completed_at).toBe("2027-01-11T16:00:00.000Z");
    expect(Task.parse(await (await status("task-a000", "open")).json()).completed_at).toBeNull();
    await status("task-a000", "dropped");
    expect((await today()).picks).toEqual([]);

    expect((await status("nobody-01", "done")).status).toBe(404);
    expect((await status("task-a000", "finished")).status).toBe(400);
  });

  it("changes sent late touch only their own fields", async () => {
    const { task, call, pick, today, clock } = await setup();
    const change = (id: string, body: unknown) => call("PATCH", `/api/tasks/${id}`, body);
    await task({ id: "task-a000", title: "Order ink", description: "Black" });
    // The PC gives it a day and a due date, and picks it. The phone, offline since before, renames it.
    await task({
      id: "task-a000",
      title: "Order ink",
      description: "Black",
      scheduled_date: "2027-01-13",
      due_date: "2027-01-15",
    });
    await pick("2027-01-11", ["task-a000"]);

    const res = await change("task-a000", { title: "Order printer ink", description: null });
    expect(res.status).toBe(200);
    expect(Task.parse(await res.json())).toMatchObject({
      title: "Order printer ink",
      description: null,
      status: "open",
      scheduled_date: "2027-01-13",
      due_date: "2027-01-15",
      pick_date: "2027-01-11",
    });

    // The status means the same here as on its own: done at the first time, and Goals aren't picks.
    clock.set("2027-01-11T16:00:00.000Z");
    await change("task-a000", { status: "done" });
    clock.set("2027-01-11T17:00:00.000Z");
    const done = Task.parse(await (await change("task-a000", { status: "done" })).json());
    expect(done.completed_at).toBe("2027-01-11T16:00:00.000Z");
    await change("task-a000", { status: "someday", starred: true });
    const day = await today();
    expect(day.picks).toEqual([]);
    expect(day.goals[0]).toMatchObject({ starred: true, completed_at: null });

    expect((await change("nobody-01", { title: "x" })).status).toBe(404);
    expect((await change("task-a000", {})).status).toBe(400);
    expect((await change("task-a000", { title: " " })).status).toBe(400);
  });

  it("rejects a missing parent and a parent loop", async () => {
    const { task, call } = await setup();
    await task({ id: "parent-01" });
    await task({ id: "child-001", parent_id: "parent-01" });

    const loop = await call("PUT", "/api/tasks/parent-01", input({ parent_id: "child-001" }));
    expect(loop.status).toBe(400);
    expect(ErrorResponse.parse(await loop.json()).message).toMatch(/loop/);

    const missing = await call("PUT", "/api/tasks/child-002", input({ parent_id: "nobody-01" }));
    expect(missing.status).toBe(400);
  });
});

describe("picks", () => {
  it("keeps any number in order and returns the rest to the backlog", async () => {
    const { task, pick, today } = await setup();
    const [a, b, c, d] = [await task(), await task(), await task(), await task()];

    const res = await pick("2027-01-11", [c.id, a.id, b.id]);
    expect(res.status).toBe(200);
    expect(PicksResponse.parse(await res.json()).picks.map((t) => t.id)).toEqual([
      c.id,
      a.id,
      b.id,
    ]);

    // No cap of 3 any more (owner's call, 2026-12-14).
    const four = await pick("2027-01-11", [a.id, b.id, c.id, d.id]);
    expect(four.status).toBe(200);
    expect(PicksResponse.parse(await four.json()).picks).toHaveLength(4);
    expect((await pick("2027-01-11", [a.id, a.id])).status).toBe(400);

    await pick("2027-01-11", [b.id]);
    const day = await today();
    expect(day.picks.map((t) => t.id)).toEqual([b.id]);
    expect(day.backlog.map((t) => t.id).toSorted()).toEqual([a.id, c.id, d.id].toSorted());
  });

  it("adds, moves and removes one pick without touching the others", async () => {
    const { task, pick, call, today } = await setup();
    const [a, b, c, d] = [await task(), await task(), await task(), await task()];
    const place = (id: string, before: string | null, date = "2027-01-11") =>
      call("PUT", `/api/days/${date}/picks/${id}`, { before });
    const remove = (id: string, date = "2027-01-11") =>
      call("DELETE", `/api/days/${date}/picks/${id}`);
    const order = async () => (await today()).picks.map((t) => t.id);
    await pick("2027-01-11", [a.id, b.id]);

    expect((await place(c.id, null)).status).toBe(200);
    expect(await order()).toEqual([a.id, b.id, c.id]);
    await place(c.id, a.id);
    expect(await order()).toEqual([c.id, a.id, b.id]);
    // Sent twice, or before itself: the same.
    await place(c.id, a.id);
    expect(await order()).toEqual([c.id, a.id, b.id]);
    // The PC sent that one back meanwhile: last.
    await remove(a.id);
    await place(d.id, a.id);
    expect(await order()).toEqual([c.id, b.id, d.id]);

    // Not a pick, or not one of that day's: nothing changes.
    expect((await remove(a.id)).status).toBe(200);
    await remove(c.id, "2027-01-12");
    expect(await order()).toEqual([c.id, b.id, d.id]);
    // From another day it moves here.
    await place(a.id, null, "2027-01-12");
    await place(a.id, c.id);
    expect(await order()).toEqual([a.id, c.id, b.id, d.id]);

    expect((await place(a.id, null, "2027-01-10")).status).toBe(400);
    expect((await remove(a.id, "2027-01-10")).status).toBe(400);
    expect((await place("missing-1", null)).status).toBe(404);
    const goal = await task({ status: "someday" });
    expect((await place(goal.id, null)).status).toBe(409);
    expect(await order()).toEqual([a.id, c.id, b.id, d.id]);
  });

  it("a ticked pick keeps its place when others move", async () => {
    const { task, pick, call, today } = await setup();
    const [a, b, c] = [await task(), await task(), await task()];
    await pick("2027-01-11", [a.id, b.id, c.id]);
    await call("PATCH", `/api/tasks/${a.id}`, { status: "done" });
    await call("PUT", `/api/days/2027-01-11/picks/${c.id}`, { before: b.id });
    expect((await today()).picks.map((t) => [t.id, t.status])).toEqual([
      [c.id, "open"],
      [b.id, "open"],
      [a.id, "done"],
    ]);
    await call("PATCH", `/api/tasks/${a.id}`, { status: "open" });
    expect((await today()).picks.map((t) => t.id)).toEqual([a.id, c.id, b.id]);
  });

  it("lists done picks after the open ones, each in pick order", async () => {
    const { task, pick, today } = await setup();
    const [a, b, c] = [await task(), await task(), await task()];
    await pick("2027-01-11", [a.id, b.id, c.id]);
    await task({ id: a.id, status: "done" });
    expect((await today()).picks.map((t) => t.id)).toEqual([b.id, c.id, a.id]);
    await task({ id: a.id, status: "open" });
    expect((await today()).picks.map((t) => t.id)).toEqual([a.id, b.id, c.id]);
  });

  it("refuses past days, missing tasks, and tasks that aren't open", async () => {
    const { task, pick } = await setup();
    const a = await task();
    const someday = await task({ status: "someday" });

    expect((await pick("2027-01-10", [a.id])).status).toBe(400);
    expect((await pick("2027-01-11", ["missing-1"])).status).toBe(404);
    expect((await pick("2027-01-11", [someday.id])).status).toBe(409);
    // A future day is fine.
    expect((await pick("2027-01-12", [a.id])).status).toBe(200);
  });

  it("keeps a done pick ticked, and drops a pick that moves to someday", async () => {
    const { task, pick, today } = await setup();
    const a = await task({ id: "task-done" });
    const b = await task({ id: "task-later" });
    await pick("2027-01-11", [a.id, b.id]);

    await task({ id: a.id, status: "done" });
    await task({ id: b.id, status: "someday" });
    const day = await today();
    expect(day.picks.map((t) => [t.id, t.status])).toEqual([[a.id, "done"]]);

    expect(day.backlog).toEqual([]);
    // Re-sending the picks with the done one in it still works.
    expect((await pick("2027-01-11", [a.id])).status).toBe(200);
  });

  it("lists Goals apart from the backlog, starred first, and back again", async () => {
    const { task, today } = await setup();
    const plain = await task({ id: "goal-plain", title: "Learn to weld" });
    await task({ id: "goal-star1", title: "Run a 10k", status: "someday", starred: true });
    await task({ id: plain.id, title: "Learn to weld", status: "someday" });
    await task({ id: "task-open1" });

    let day = await today();
    expect(day.goals.map((t) => t.id)).toEqual(["goal-star1", "goal-plain"]);
    expect(day.backlog.map((t) => t.id)).toEqual(["task-open1"]);

    await task({ id: plain.id, title: "Learn to weld", status: "open" });
    day = await today();
    expect(day.goals.map((t) => t.id)).toEqual(["goal-star1"]);
    expect(day.backlog.map((t) => t.id).toSorted()).toEqual(["goal-plain", "task-open1"]);
  });
});

async function rollAround(pickDay: string, before: string, after: string) {
  const { conn, task, pick, clock, today } = await setup(before);
  const open = await task({ id: "open-pick" });
  const done = await task({ id: "done-pick" });
  expect((await pick(pickDay, [open.id, done.id])).status).toBe(200);
  await task({ id: done.id, status: "done" });

  expect(rollForward(conn.db, clock.now())).toBe(0);
  clock.set(after);
  expect(rollForward(conn.db, clock.now())).toBe(1);
  expect(rollForward(conn.db, clock.now())).toBe(0);

  const day = await today();
  expect(day.picks).toEqual([]);
  // The done pick stays on its day.
  const past = await today(`?date=${pickDay}`);
  expect(past.picks.map((t) => t.id)).toEqual([done.id]);
  return day.backlog.map((t) => [t.id, t.rolled_count, t.pick_date]);
}

describe("roll-forward", () => {
  it("rolls unfinished picks at 05:00, not before", async () => {
    // 04:59 EST and 05:00 EST on 2027-01-12.
    expect(
      await rollAround("2027-01-11", "2027-01-12T09:59:00.000Z", "2027-01-12T10:00:00.000Z"),
    ).toEqual([["open-pick", 1, null]]);
  });

  it("rolls at 05:00 on the spring-forward day", async () => {
    // DST starts 2027-03-14 02:00; 04:59 EDT = 08:59Z, 05:00 EDT = 09:00Z.
    expect(
      await rollAround("2027-03-13", "2027-03-14T08:59:00.000Z", "2027-03-14T09:00:00.000Z"),
    ).toEqual([["open-pick", 1, null]]);
  });

  it("rolls at 05:00 on the fall-back day", async () => {
    // DST ends 2027-11-07 02:00; 04:59 EST = 09:59Z, 05:00 EST = 10:00Z.
    expect(
      await rollAround("2027-11-06", "2027-11-07T09:59:00.000Z", "2027-11-07T10:00:00.000Z"),
    ).toEqual([["open-pick", 1, null]]);
  });

  it("counts several missed days once, and Keep resets the count", async () => {
    const { conn, task, pick, clock, call } = await setup();
    const a = await task({ id: "rolling-1" });
    for (let i = 0; i < 3; i++) {
      const day = `2027-01-${String(11 + i * 2)}`;
      clock.set(`${day}T15:00:00.000Z`);
      expect((await pick(day, [a.id])).status).toBe(200);
      clock.set(`2027-01-${String(13 + i * 2)}T12:00:00.000Z`);
      rollForward(conn.db, clock.now());
    }
    const rolled = Task.parse(await (await call("PUT", `/api/tasks/${a.id}`, input())).json());
    expect(rolled.rolled_count).toBe(3);

    const kept = await call("POST", `/api/tasks/${a.id}/keep`);
    expect(Task.parse(await kept.json()).rolled_count).toBe(0);
    expect((await call("POST", "/api/tasks/missing-1/keep")).status).toBe(404);
  });
});

describe("today", () => {
  it("sorts the backlog: starred, due, scheduled, oldest", async () => {
    const { task, today, clock } = await setup();
    const at = (min: number) => clock.set(new Date(Date.parse(START) + min * 60_000).toISOString());
    at(0);
    const oldest = await task({ title: "oldest" });
    at(1);
    const scheduled = await task({ title: "scheduled", scheduled_date: "2027-01-20" });
    at(2);
    const dueLate = await task({ title: "due late", due_date: "2027-02-01" });
    at(3);
    const dueSoon = await task({ title: "due soon", due_date: "2027-01-15" });
    at(4);
    const starred = await task({ title: "starred", starred: true });
    at(5);
    const sub = await task({ title: "sub", parent_id: oldest.id });

    const day = await today();
    expect(day.backlog.map((t) => t.title)).toEqual([
      starred.title,
      dueSoon.title,
      dueLate.title,
      scheduled.title,
      oldest.title,
    ]);
    expect(day.subtasks.map((t) => t.id)).toEqual([sub.id]);
  });

  it("keeps tasks done today in the backlog until the 05:00 boundary", async () => {
    const { task, today, clock } = await setup();
    const kept = await task({ title: "kept" });
    const sub = await task({ title: "sub", parent_id: kept.id });
    // Finished at 23:30 the night before: a different logical day.
    clock.set("2027-01-11T04:30:00.000Z");
    const yesterday = await task({ title: "yesterday", status: "done" });
    clock.set(START);
    await task({ id: kept.id, title: "kept", status: "done" });
    await task({ id: sub.id, title: "sub", parent_id: kept.id, status: "done" });

    let day = await today();
    expect(day.backlog.map((t) => [t.title, t.status])).toEqual([["kept", "done"]]);
    expect(day.subtasks.map((t) => t.id)).toEqual([sub.id]);
    expect(day.backlog.map((t) => t.id)).not.toContain(yesterday.id);

    // Done tasks sort below open ones, even starred.
    await task({ id: kept.id, title: "kept", status: "done", starred: true });
    const later = await task({ title: "later" });
    expect((await today()).backlog.map((t) => t.id)).toEqual([later.id, kept.id]);

    // 04:59 next morning (EST) is still the same logical day; 05:00 starts the next.
    clock.set("2027-01-12T09:59:00.000Z");
    expect((await today()).backlog).toHaveLength(2);
    clock.set("2027-01-12T10:00:00.000Z");
    day = await today();
    expect(day.backlog.map((t) => t.id)).toEqual([later.id]);
    expect(day.subtasks).toEqual([]);
  });

  it("suggests an event within 30 min, then the first open pick's smallest step, then a scheduled task", async () => {
    const { conn, task, pick, today, clock } = await setup();
    expect((await today()).next).toBeNull();

    const scheduled = await task({ title: "scheduled", scheduled_date: "2027-01-11" });
    expect((await today()).next).toMatchObject({ kind: "task", reason: "scheduled" });
    expect((await today()).next).toMatchObject({ task: { id: scheduled.id } });

    const first = await task({ id: "pick-0001" });
    const second = await task({ id: "pick-0002" });
    const step = await task({ id: "step-0001", parent_id: second.id });
    await pick("2027-01-11", [first.id, second.id]);
    expect((await today()).next).toMatchObject({ kind: "task", task: { id: first.id } });

    await task({ id: first.id, status: "done" });
    expect((await today()).next).toMatchObject({
      kind: "task",
      reason: "pick",
      task: { id: step.id },
    });

    conn.db
      .insert(calendarCache)
      .values({
        googleEventId: "event-1",
        calendarId: "primary",
        title: "Dentist",
        start: "2027-01-11T15:30:00.000Z",
        end: "2027-01-11T16:30:00.000Z",
        allDay: false,
        updatedAt: START,
      })
      .run();
    clock.set("2027-01-11T14:59:00.000Z");
    expect((await today()).next).toMatchObject({ kind: "task" });
    clock.set("2027-01-11T15:00:00.000Z");
    expect((await today()).next).toMatchObject({ kind: "event", event: { title: "Dentist" } });

    // Another day never suggests anything.
    expect((await today("?date=2027-01-12")).next).toBeNull();
  });

  it("lists events of the logical day, all-day first; a 1am event belongs to the day before", async () => {
    const { conn, today, call } = await setup();
    const event = (id: string, start: string, end: string, allDay = false) =>
      conn.db
        .insert(calendarCache)
        .values({
          googleEventId: id,
          calendarId: "primary",
          title: id,
          start,
          end,
          allDay,
          updatedAt: START,
        })
        .run();
    event("late-night", "2027-01-12T06:00:00.000Z", "2027-01-12T07:00:00.000Z"); // 01:00 EST on the 12th
    event("lunch", "2027-01-11T17:00:00.000Z", "2027-01-11T18:00:00.000Z");
    event("holiday", "2027-01-11", "2027-01-12", true);
    event("trip", "2027-01-10", "2027-01-13", true);
    event("tomorrow", "2027-01-12", "2027-01-13", true);
    event("yesterday", "2027-01-10T17:00:00.000Z", "2027-01-10T18:00:00.000Z");

    const day = await today();
    expect(day.events.map((e) => e.id)).toEqual(["trip", "holiday", "lunch", "late-night"]);
    expect(day.starts_at).toBe("2027-01-11T10:00:00.000Z");

    expect((await call("GET", "/api/today?date=2027-1-1")).status).toBe(400);
  });
});

describe("week", () => {
  it("returns 7 days of events and scheduled top-level tasks", async () => {
    const { conn, task, call } = await setup();
    await task({ title: "Mon", scheduled_date: "2027-01-11" });
    await task({ title: "Sun", scheduled_date: "2027-01-17" });
    await task({ title: "Too late", scheduled_date: "2027-01-18" });
    await task({ title: "Dropped", scheduled_date: "2027-01-12", status: "dropped" });
    conn.db
      .insert(calendarCache)
      .values({
        googleEventId: "trip",
        calendarId: "primary",
        title: "Trip",
        start: "2027-01-12",
        end: "2027-01-14",
        allDay: true,
        updatedAt: START,
      })
      .run();

    const week = DaysResponse.parse(await (await call("GET", "/api/days")).json());
    expect(week.days.map((d) => d.logical_date)).toEqual([
      "2027-01-11",
      "2027-01-12",
      "2027-01-13",
      "2027-01-14",
      "2027-01-15",
      "2027-01-16",
      "2027-01-17",
    ]);
    expect(week.days.map((d) => d.tasks.map((t) => t.title))).toEqual([
      ["Mon"],
      [],
      [],
      [],
      [],
      [],
      ["Sun"],
    ]);
    expect(week.days.map((d) => d.events.length)).toEqual([0, 1, 1, 0, 0, 0, 0]);

    const later = DaysResponse.parse(
      await (await call("GET", "/api/days?start=2027-01-18")).json(),
    );
    expect(later.days[0]?.tasks.map((t) => t.title)).toEqual(["Too late"]);
    expect(later.today).toBe("2027-01-11");
  });

  it("returns a month grid of up to 42 days, across the DST change", async () => {
    const { call } = await setup();
    const res = await call("GET", "/api/days?start=2027-02-28&count=42");
    const grid = DaysResponse.parse(await res.json());
    expect(grid.days).toHaveLength(42);
    expect(grid.days[14]?.logical_date).toBe("2027-03-14");
    expect(grid.days.at(-1)?.logical_date).toBe("2027-04-10");

    expect((await call("GET", "/api/days?count=43")).status).toBe(400);
    expect((await call("GET", "/api/days?count=0")).status).toBe(400);
    expect((await call("GET", "/api/days?count=two")).status).toBe(400);
  });
});
