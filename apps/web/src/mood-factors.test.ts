import type { Basic, HistoryDay } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import {
  basicFactor,
  DAY_FACTORS,
  enough,
  GAMES_LONG_S,
  MIN_DAYS,
  moodByFactor,
} from "./mood-factors.ts";

const basic = (id: string): Basic => ({ id, label: id, active: true, sort: 0 });
const factor = (id: string) => DAY_FACTORS.find((f) => f.id === id)!;

let n = 0;
/** A day with one check-in of `mood` (or none), the basics there and the ones done. */
function day(
  mood: number | null,
  there: string[] = [],
  done: string[] = [],
  more: Partial<HistoryDay> = {},
): HistoryDay {
  n += 1;
  const date = new Date(Date.UTC(2027, 0, n)).toISOString().slice(0, 10);
  return {
    logical_date: date,
    checkins: mood === null ? [] : [{ slot: "evening", mood, responded_at: `${date}T21:00:00Z` }],
    imported: [],
    basic_ids: there,
    basic_ids_done: done,
    screen_time: null,
    phone_screen_time: null,
    events: null,
    ...more,
  } as unknown as HistoryDay;
}

describe("moodByFactor with basics", () => {
  const walk = [basicFactor(basic("walk"))];

  it("compares mood on done days with days the basic was there and not done", () => {
    const days = [
      day(5, ["walk"], ["walk"]),
      day(4, ["walk"], ["walk"]),
      day(2, ["walk", "meds"], ["meds"]),
    ];
    const [row] = moodByFactor(days, walk, "2027-02-01");
    expect(row).toMatchObject({ withDays: 2, withoutDays: 1, with: 4.5, without: 2 });
  });

  it("skips days without a mood, before the basic existed, with nothing ticked, and today", () => {
    const days = [
      day(1, []), // not there yet: not a "not done" day
      day(null, ["walk"], ["meds"]), // no check-in
      day(2, ["walk", "meds"]), // nothing ticked at all: likely not ticked, not undone
      day(4, ["walk"], ["walk"]),
      day(2, ["walk"], ["meds"]), // today: may still be ticked
    ];
    const today = days.at(-1)!.logical_date;
    const [row] = moodByFactor(days, walk, today);
    expect(row).toMatchObject({ withDays: 1, withoutDays: 0, without: null });
  });

  it(`puts factors with ${MIN_DAYS} days each way first, biggest lift first`, () => {
    const days = Array.from({ length: MIN_DAYS * 2 }, (_, i) =>
      day(i % 2 ? 4 : 3, ["a", "b", "c"], i % 2 ? ["a"] : ["b"]),
    );
    days.push(day(5, ["c"], ["c"]));
    const order = moodByFactor(
      days,
      ["c", "b", "a"].map((id) => basicFactor(basic(id))),
      "x",
    );
    expect(order.map((m) => [m.id, enough(m)])).toEqual([
      ["a", true],
      ["b", true],
      ["c", false],
    ]);
  });

  it("leaves out factors that never answer on a day with a mood", () => {
    const days = [day(3, ["walk"], ["walk"])];
    const factors = [basicFactor(basic("walk")), basicFactor(basic("new"))];
    expect(moodByFactor(days, factors, "x")).toHaveLength(1);
  });
});

/** PC and phone screen time with only games in it. */
const screen = (pcGames: number, phoneGames: number) => ({
  screen_time: { games: pcGames, youtube: 0, reddit: 0, other: 0 },
  phone_screen_time: {
    games: phoneGames,
    youtube: 0,
    twitch: 0,
    browser: 0,
    social: 0,
    video: 0,
    other: 0,
  },
});

/** A day's event counts, all and without free/busy-only ones. */
const events = (count: number, own: number | null) => ({
  events: {
    count,
    minutes: 0,
    without_busy: own === null ? null : { count: own, minutes: 0 },
  },
});

describe("day factors", () => {
  it("long games add the PC and the phone, and skip days neither recorded", () => {
    const games = factor("games");
    const half = GAMES_LONG_S / 2;
    expect(games.has(day(3, [], [], screen(half, half)), null)).toBe(true);
    expect(games.has(day(3, [], [], screen(half, 0)), null)).toBe(false);
    expect(games.has(day(3), null)).toBeNull();
  });

  it("a late night is an answered 02:00 check-in the day before", () => {
    const late = factor("late-night");
    const night = day(2);
    night.checkins.push({
      ...night.checkins[0]!,
      slot: "late_night",
      responded_at: `${night.logical_date}T07:00:00Z`,
    });
    const after = day(3);
    const early = day(4);
    const imported = day(null); // no Cairn check-ins: can't tell
    const afterImported = day(4);
    n += 1; // a gap in the list
    const afterGap = day(4);
    expect(late.has(after, night)).toBe(true);
    expect(late.has(early, after)).toBe(false);
    expect(late.has(afterImported, imported)).toBeNull();
    expect(late.has(afterGap, afterImported)).toBeNull();
    expect(late.has(after, null)).toBeNull();
  });

  it("work events count only where they were told apart", () => {
    const work = factor("work");
    expect(work.has(day(3, [], [], events(3, 2)), null)).toBe(true);
    expect(work.has(day(3, [], [], events(2, 2)), null)).toBe(false);
    expect(work.has(day(3, [], [], events(2, null)), null)).toBeNull();
    expect(work.has(day(3), null)).toBeNull();
  });
});
