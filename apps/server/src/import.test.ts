import { describe, expect, it } from "vitest";
import { importedDone, importedEntries } from "./db/schema.ts";
import {
  applyImport,
  parseClockText,
  parseCsv,
  parseDaylio,
  parseFinch,
  parseFinchTime,
  summarize,
} from "./import.ts";
import { testConnection } from "./test-helpers.ts";

const NY = "America/New_York";
const HEADER = "full_date,date,weekday,time,mood,activities,scales,note_title,note";

describe("parseCsv", () => {
  it("reads quoted commas, quotes and line breaks, and drops the BOM", () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi""\nthere"\n')).toEqual([
      ["a", "b"],
      ["x, y", 'say "hi"\nthere'],
    ]);
  });
});

describe("parseClockText", () => {
  it("reads Daylio's locale times", () => {
    expect(parseClockText("8:00 p.m.")).toBe("20:00");
    expect(parseClockText("12:15 a.m.")).toBe("00:15");
    expect(parseClockText("12:30 PM")).toBe("12:30");
    expect(parseClockText("07:05")).toBe("07:05");
    expect(() => parseClockText("13:00 p.m.")).toThrow(/Unreadable time/);
  });
});

describe("parseDaylio", () => {
  it("maps moods, activities and notes", () => {
    const csv = `${HEADER}\n2026-03-04,March 4,Wednesday,8:00 p.m.,rad,happy | friends | happy,,,"Long day<br>Good though &amp; done"\n`;
    const [entry] = parseDaylio(csv, NY, 5).entries;
    expect(entry).toEqual({
      id: "daylio:2026-03-04T20:00",
      source: "daylio",
      logicalDate: "2026-03-04",
      at: "2026-03-05T01:00:00.000Z",
      mood: 5,
      tags: ["happy", "friends"],
      note: "Long day\nGood though & done",
    });
  });

  it("puts an entry made after midnight on the day before, as the day boundary says", () => {
    const csv = `${HEADER}\n2026-03-05,,,1:30 a.m.,meh,,,,\n2026-03-05,,,5:00 a.m.,bad,,,,\n`;
    const [late, early] = parseDaylio(csv, NY, 5).entries;
    expect(late?.logicalDate).toBe("2026-03-04");
    expect(late?.mood).toBe(3);
    expect(early?.logicalDate).toBe("2026-03-05");
  });

  it("keeps the local time across a DST change", () => {
    // New York springs forward on 2026-03-08: 8 p.m. is EDT (UTC-4) that day.
    const csv = `${HEADER}\n2026-03-08,,,8:00 p.m.,good,,,,\n`;
    expect(parseDaylio(csv, NY, 5).entries[0]?.at).toBe("2026-03-09T00:00:00.000Z");
  });

  it("refuses moods it doesn't know", () => {
    const csv = `${HEADER}\n2026-03-04,,,8:00 PM,sleepy,,,,\n`;
    expect(() => parseDaylio(csv, NY, 5)).toThrow(/Unknown mood "sleepy"/);
  });
});

describe("parseFinch", () => {
  const bullets = JSON.stringify({
    data: [
      { bullet_type: 1, bullet_status: 1, dt: "Fri, 4 Sep 2026 01:00:00", text: "#Brush #teeth" },
      { bullet_type: 1, bullet_status: 0, dt: "Fri, 4 Sep 2026 01:00:00", text: "Drink #water" },
      { bullet_type: 1, bullet_status: 2, dt: "Fri, 4 Sep 2026 01:00:00", text: "Step outside" },
      { bullet_type: 4, bullet_status: 1, dt: "", text: "Template" },
      {
        bullet_type: 2,
        dt: "Wed, 2 Sep 2026 01:00:00",
        creation_time: "Wed, 2 Sep 2026 19:25:48",
        text: " A reflection ",
      },
    ],
  });

  it("keeps goals marked done and reflections, on Finch's own day", () => {
    expect(parseFinch(bullets, NY)).toEqual({
      done: [{ source: "finch", logicalDate: "2026-09-04", label: "Brush teeth" }],
      entries: [
        {
          id: "finch:2026-09-02T19:25",
          source: "finch",
          logicalDate: "2026-09-02",
          at: "2026-09-02T23:25:00.000Z",
          mood: null,
          tags: [],
          note: "A reflection",
        },
      ],
    });
  });

  it("reads Finch's dates", () => {
    expect(parseFinchTime("Tue, 18 Aug 2026 01:00:00")).toEqual({
      date: "2026-08-18",
      clock: "01:00",
    });
  });
});

describe("applyImport", () => {
  it("adds rows once; a second run adds nothing", () => {
    const { db } = testConnection();
    const csv = `${HEADER}\n2026-03-04,,,8:00 PM,good,walk,,,\n`;
    const batch = {
      ...parseDaylio(csv, NY, 5),
      done: [{ source: "finch" as const, logicalDate: "2026-09-04", label: "Brush teeth" }],
    };
    expect(summarize(db, batch)).toMatchObject({ newEntries: 1, newDone: 1 });
    applyImport(db, batch, new Date("2026-12-14T12:00:00Z"));
    expect(summarize(db, batch)).toMatchObject({
      entries: 1,
      newEntries: 0,
      done: 1,
      newDone: 0,
      first: "2026-03-04",
      last: "2026-09-04",
    });
    applyImport(db, batch, new Date("2026-12-15T12:00:00Z"));
    expect(db.select().from(importedEntries).all()).toHaveLength(1);
    expect(db.select().from(importedDone).all()).toHaveLength(1);
  });
});
