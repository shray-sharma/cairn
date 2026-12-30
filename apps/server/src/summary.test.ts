import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  askForPoints,
  cleanPoints,
  entryPoints,
  inParts,
  needsSummary,
  SUMMARY_MIN_WORDS,
} from "./summary.ts";

const words = (n: number) => Array.from({ length: n }, () => "word").join(" ");

/** A point as long as one can be. */
const long = (end: string) => "Walked around the lake; ".padEnd(160 - end.length, "x") + end;

describe("journal key points", () => {
  it("keeps one plain line per point, without bullets, numbers, end periods or blanks", () => {
    expect(
      cleanPoints(["- Worked on the app.", "2) Plans to  cook\nat home", "  ", "• Walked"]),
    ).toEqual(["Worked on the app", "Plans to cook at home", "Walked"]);
  });

  it("ends one that ran into the longest length where it last finished saying something", () => {
    expect(cleanPoints([long("; will make a list this week; noted "), long(", and a no")])).toEqual(
      [
        long("; will make a list this week; noted ").slice(0, -"; noted ".length),
        long(", and a no").slice(0, -", and a no".length),
      ],
    );
    // Nothing to end it at but a word.
    expect(cleanPoints(["word ".repeat(32)])).toEqual(["word ".repeat(32).trim()]);
    expect(cleanPoints(["a".repeat(159)])).toEqual(["a".repeat(159)]);
  });

  it("leaves short entries without", () => {
    expect(needsSummary(words(SUMMARY_MIN_WORDS - 1))).toBe(false);
    expect(needsSummary(words(SUMMARY_MIN_WORDS))).toBe(true);
  });
});

/** Sentences of 10 words, numbered. */
const sentences = (n: number) =>
  Array.from({ length: n }, (_, i) => `${i + 1} ${words(8)} end.`).join(" ");
const count = (text: string) => text.split(/\s+/).filter(Boolean).length;

describe("a long entry", () => {
  it("is cut after sentences, into parts of about the same size", () => {
    expect(inParts(sentences(80))).toHaveLength(1);
    const text = sentences(450);
    const parts = inParts(text);
    expect(parts).toHaveLength(7);
    expect(parts.join("")).toBe(text);
    for (const part of parts) {
      expect(part.trimEnd().endsWith("end.")).toBe(true);
      expect(count(part)).toBeGreaterThan(550);
      expect(count(part)).toBeLessThan(750);
    }
  });

  it("is cut between words where there are no sentences", () => {
    const parts = inParts(words(2000));
    expect(parts.map(count).reduce((a, b) => a + b)).toBe(2000);
    expect(parts.length).toBe(3);
  });

  it("fails without any point, so the entry shows its text", async () => {
    await expect(entryPoints(() => Promise.resolve([]), sentences(10))).rejects.toThrow(
      "no points",
    );
  });

  it("gets points from every part, and a plan that comes up again once", async () => {
    const asked: [string, number][] = [];
    const ask = async (system: string, part: string, most: number) => {
      asked.push([part, most]);
      expect(system).toContain(`Up to ${most} points`);
      return ["Plans to rest", `From sentence ${part.split(" ")[0]}`];
    };
    expect(await entryPoints(ask, "Short.")).toEqual(["Plans to rest", "From sentence Short."]);
    expect(asked).toEqual([["Short.", 7]]);

    asked.length = 0;
    const points = await entryPoints(ask, sentences(150));
    expect(asked.map(([, most]) => most)).toEqual([5, 5, 5]);
    expect(points).toHaveLength(4);
    expect(points.filter((p) => p === "Plans to rest")).toHaveLength(1);

    asked.length = 0;
    // Half an hour.
    await entryPoints(ask, sentences(500));
    const most = asked.reduce((sum, [, n]) => sum + n, 0);
    expect(most).toBeLessThanOrEqual(16);
  });
});

it("holds the model to the reply's shape from its first character", async () => {
  const asked: { url: string; body: Record<string, unknown> }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      asked.push({ url: req.url ?? "", body: JSON.parse(body) as Record<string, unknown> });
      const reply =
        req.url === "/apply-template"
          ? { prompt: "<system>…<entry>…" }
          : { content: '{"points": ["- Walked to the lake."]}' };
      res.end(JSON.stringify(reply));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  expect(await askForPoints(base, "Pick points", "I walked to the lake.", 5)).toEqual([
    "Walked to the lake",
  ]);
  expect(asked.map(({ url }) => url)).toEqual(["/apply-template", "/completion"]);
  expect(asked[0]!.body).toEqual({
    messages: [
      { role: "system", content: "Pick points" },
      { role: "user", content: "I walked to the lake." },
    ],
  });
  expect(asked[1]!.body).toMatchObject({
    prompt: "<system>…<entry>…",
    json_schema: { properties: { points: { maxItems: 5 } } },
  });
});
