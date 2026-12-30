import { describe, expect, it } from "vitest";
import { fitAgenda, fitTasks } from "./glance-fit.ts";

const rows = (count: number, height = 40) =>
  Array.from({ length: count }, () => ({ height, kept: false }));

const day = (events: number) => ({ date: 48, events: Array.from({ length: events }, () => 50) });

describe("the backlog", () => {
  it("shows every task when there's room", () => {
    expect(fitTasks(rows(5), 10, 240, 30)).toEqual({ tasks: 5, hidden: 0, height: 240 });
  });

  it("leaves out the last ones, and has room for the line that says so", () => {
    // Four tasks are 190 high, and the line makes it 220; five with it would be 270.
    expect(fitTasks(rows(12), 10, 230, 30)).toEqual({ tasks: 4, hidden: 8, height: 220 });
  });

  it("goes by each task's own height", () => {
    const tall = rows(6).with(1, { height: 90, kept: false });
    expect(fitTasks(tall, 10, 230, 30).tasks).toBe(3);
  });

  it("keeps a task that was just added, in place of another", () => {
    const list = rows(12).with(11, { height: 40, kept: true });
    expect(fitTasks(list, 10, 230, 30)).toEqual({ tasks: 3, hidden: 8, height: 220 });
  });

  it("shows three in a window that's too short", () => {
    expect(fitTasks(rows(12), 10, -100, 30)).toMatchObject({ tasks: 3, hidden: 9 });
    expect(fitTasks(rows(2), 10, -100, 30)).toMatchObject({ tasks: 2, hidden: 0 });
    expect(fitTasks([], 10, -100, 30)).toEqual({ tasks: 0, hidden: 0, height: 0 });
  });
});

describe("the agenda", () => {
  const gap = { day: 8, event: 4 };

  it("shows the days that fit whole", () => {
    // 104 for the first day, 58 more for each of the others.
    const days = [day(2), day(1), day(1)];
    expect(fitAgenda(days, gap, 220, 30)).toMatchObject({ days: 3, events: 2 });
    expect(fitAgenda(days, gap, 170, 30)).toEqual({ days: 2, events: 2, height: 162 });
    expect(fitAgenda(days, gap, 110, 30)).toMatchObject({ days: 1, events: 2 });
  });

  it("cuts a long first day short, with room for the line that says so", () => {
    // Four events are 212 high, and the line makes it 246.
    expect(fitAgenda([day(7), day(1)], gap, 250, 30)).toEqual({ days: 1, events: 4, height: 246 });
  });

  it("always shows the next three events", () => {
    expect(fitAgenda([day(7)], gap, 0, 30)).toMatchObject({ days: 1, events: 3 });
    expect(fitAgenda([day(3), day(1)], gap, -50, 30)).toEqual({ days: 1, events: 3, height: 158 });
    expect(fitAgenda([day(1)], gap, 0, 30)).toEqual({ days: 1, events: 1, height: 50 });
    expect(fitAgenda([], gap, 0, 30)).toEqual({ days: 0, events: 0, height: 0 });
  });
});
