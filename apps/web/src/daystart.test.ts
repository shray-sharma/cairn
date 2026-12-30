import type { CalendarEvent, Task, TodayResponse } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { dayPlan } from "./daystart.ts";
import { clock, clockRange } from "./time-text.ts";

const event = (o: Partial<CalendarEvent>): CalendarEvent => ({
  id: "e",
  calendar_id: "c",
  title: "Standup",
  all_day: false,
  busy_only: false,
  work: false,
  html_link: null,
  editable: false,
  recurring: false,
  start: "2027-01-11T15:00:00.000Z",
  end: "2027-01-11T15:15:00.000Z",
  ...o,
});

const task = (title: string, o: Partial<Task> = {}): Task => ({
  id: title,
  title,
  description: null,
  status: "open",
  parent_id: null,
  scheduled_date: null,
  due_date: null,
  starred: false,
  pick_date: null,
  pick_order: null,
  rolled_count: 0,
  source: "manual",
  created_at: "2027-01-01T00:00:00.000Z",
  completed_at: null,
  ...o,
});

const day = (o: Partial<TodayResponse>): TodayResponse => ({
  logical_date: "2027-01-11",
  is_today: true,
  starts_at: "2027-01-11T10:00:00.000Z",
  ends_at: "2027-01-12T10:00:00.000Z",
  events: [],
  picks: [],
  backlog: [],
  goals: [],
  phone_screen_time: null,
  subtasks: [],
  basics: [],
  done_basic_ids: [],
  next: null,
  ...o,
});

const morning = new Date("2027-01-11T13:00:00.000Z");

describe("dayPlan", () => {
  it("lists what isn't over yet: all-day events first, then by start", () => {
    const over = event({ id: "0", end: "2027-01-11T12:00:00.000Z" });
    expect(dayPlan(day({ events: [over] }), morning).events).toEqual([]);

    const standup = event({});
    const trip = event({ id: "3", title: "Trip", all_day: true, start: "2027-01-11" });
    const busy = event({ id: "4", busy_only: true, start: "2027-01-11T14:00:00.000Z" });
    const plan = dayPlan(day({ events: [standup, over, trip, busy] }), morning);
    expect(plan.events.map((e) => [e.title, e.time])).toEqual([
      ["Trip", "All day"],
      ["Busy", clockRange(busy.start, busy.end)],
      ["Standup", clockRange(standup.start, standup.end)],
    ]);
    expect(plan.moreEvents).toBe(0);
  });

  it("says when one that's on ends, since last night too", () => {
    const shift = event({ start: "2027-01-11T04:00:00.000Z", end: "2027-01-11T16:00:00.000Z" });
    expect(dayPlan(day({ events: [shift] }), morning).events).toMatchObject([
      { time: `until ${clock(shift.end)}`, now: true },
    ]);
  });

  it("counts what it leaves out", () => {
    const events = ["1", "2", "3", "4", "5"].map((id) => event({ id }));
    const picks = ["A", "B", "C", "D", "E", "F"].map((x) => task(x));
    const plan = dayPlan(day({ events, picks }), morning);
    expect([plan.events.length, plan.moreEvents]).toEqual([3, 2]);
    expect([plan.picks.length, plan.morePicks]).toEqual([5, 1]);
  });

  it("each pick takes a backlog row's place, down to 3", () => {
    const backlog = ["A", "B", "C", "D", "E", "F"].map((x) => task(x));
    const rows = (n: number) =>
      dayPlan(day({ backlog, picks: backlog.slice(0, n) }), morning).tasks.map((x) => x.title);
    expect(rows(0)).toEqual(["A", "B", "C", "D", "E"]);
    expect(rows(1)).toHaveLength(4);
    expect(rows(4)).toHaveLength(3);
  });

  it("counts the backlog's open tasks only", () => {
    const backlog = [task("A"), task("B", { status: "done" })];
    expect(dayPlan(day({ backlog }), morning).backlog).toBe(1);
  });
});
