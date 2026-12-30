import { describe, expect, it } from "vitest";
import { journalEntries } from "./db/schema.ts";
import { journalWeek, WEEK_DIRECT_MAX } from "./journal-week.ts";
import type { Summarizer } from "./summary.ts";
import { silentLog, testConnection } from "./test-helpers.ts";
import { transcriptionsIdle } from "./voice.ts";

const MONDAY = "2027-01-11";
const NOW = new Date("2027-01-18T15:00:00.000Z");
const LONG = "word ".repeat(100).trim();

let n = 0;
type Entry = Partial<typeof journalEntries.$inferInsert>;
function add(db: ReturnType<typeof testConnection>["db"], entry: Entry) {
  n += 1;
  db.insert(journalEntries)
    .values({
      id: `entry-${n}`,
      logicalDate: MONDAY,
      recordedAt: `2027-01-11T2${n % 10}:00:00.000Z`,
      text: "Short day.",
      status: "done",
      createdAt: NOW.toISOString(),
      ...entry,
    })
    .run();
}

/** A summarizer that records what it was asked and answers in order. */
function model(...answers: (string[] | Error)[]) {
  const asked: { text: string; prompt: string | undefined }[] = [];
  const summarize: Summarizer = async (text, prompt) => {
    asked.push({ text, prompt });
    const answer = answers.shift() ?? ["Spare point"];
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, summarize };
}

describe("journalWeek", () => {
  it("is empty without entries, and leaves out other weeks and failed transcriptions", () => {
    const { db } = testConnection();
    add(db, { logicalDate: "2027-01-10" }); // the Sunday before
    add(db, { logicalDate: "2027-01-18" }); // the Monday after
    add(db, { status: "failed", text: "" });
    const deps = { db, log: silentLog, summarizer: () => model().summarize };
    expect(journalWeek(deps, MONDAY, NOW)).toEqual({ start: MONDAY, entries: 0, points: [] });
  });

  it("passes a few points on as they are: key points, or a short entry's text", () => {
    const { db } = testConnection();
    add(db, { text: LONG, keyPoints: ["Walked to the lake", "Plans to call home"] });
    add(db, { logicalDate: "2027-01-17", text: "Quiet Sunday." });
    const { asked, summarize } = model();
    const week = journalWeek({ db, log: silentLog, summarizer: () => summarize }, MONDAY, NOW);
    expect(week).toEqual({
      start: MONDAY,
      entries: 2,
      points: ["Walked to the lake", "Plans to call home", "Quiet Sunday."],
    });
    expect(asked).toHaveLength(0);
  });

  it("waits while an entry is being transcribed or summarized", () => {
    const { db } = testConnection();
    add(db, { status: "transcribing", text: "" });
    const deps = { db, log: silentLog, summarizer: () => model().summarize };
    expect(journalWeek(deps, MONDAY, NOW).points).toBeNull();

    const other = testConnection();
    add(other.db, { text: LONG }); // long, no key points yet
    expect(journalWeek({ ...deps, db: other.db }, MONDAY, NOW).points).toBeNull();
  });

  it("without a model, a long entry without key points shows its opening words", () => {
    const { db } = testConnection();
    add(db, { text: LONG });
    const week = journalWeek({ db, log: silentLog, summarizer: () => undefined }, MONDAY, NOW);
    expect(week.points).toEqual([`${"word ".repeat(20).trim()}…`]);
  });

  it("boils many points down once, by day, and again only when the entries change", async () => {
    const { db } = testConnection();
    const points = Array.from({ length: WEEK_DIRECT_MAX }, (_, i) => `Point ${i + 1}`);
    add(db, { text: LONG, keyPoints: points });
    add(db, { logicalDate: "2027-01-13", text: "Rained all day." });
    const { asked, summarize } = model(["The week in brief"], ["Rewritten"]);
    const deps = { db, log: silentLog, summarizer: () => summarize };

    expect(journalWeek(deps, MONDAY, NOW).points).toBeNull();
    expect(journalWeek(deps, MONDAY, NOW).points).toBeNull(); // asked once, not twice
    await transcriptionsIdle();
    await Promise.resolve();
    expect(journalWeek(deps, MONDAY, NOW).points).toEqual(["The week in brief"]);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.prompt).toMatch(/a week of someone's journal/);
    expect(asked[0]!.text).toBe(
      `Monday, Jan 11:\n- ${points.join("\n- ")}\n\nWednesday, Jan 13:\n- Rained all day.`,
    );

    add(db, { logicalDate: "2027-01-14", text: "Fixed the shelf." });
    expect(journalWeek(deps, MONDAY, NOW).points).toBeNull();
    await transcriptionsIdle();
    await Promise.resolve();
    expect(journalWeek(deps, MONDAY, NOW).points).toEqual(["Rewritten"]);
  });

  it("after a failure, shows the points as they are instead of waiting", async () => {
    const { db } = testConnection();
    const points = Array.from({ length: WEEK_DIRECT_MAX + 1 }, (_, i) => `Point ${i + 1}`);
    add(db, { text: LONG, keyPoints: points });
    const { summarize } = model(new Error("no GPU"));
    const deps = { db, log: silentLog, summarizer: () => summarize };
    expect(journalWeek(deps, MONDAY, NOW).points).toBeNull();
    await transcriptionsIdle();
    await Promise.resolve();
    expect(journalWeek(deps, MONDAY, NOW).points).toEqual(points);
  });
});
