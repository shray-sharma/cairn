// The journal part of the weekly look-back (SPEC 4.9d): what a week's entries said, in a few
// points. A few points are passed on as they are; more are boiled down by the local model, once,
// and kept with the text they came from, so a changed entry writes them again.
import { and, asc, eq, gte, lte, ne } from "drizzle-orm";
import type { JournalWeek } from "@cairn/shared";
import { journalEntries, journalWeeks } from "./db/schema.ts";
import { summaryFailed, type SummaryDeps } from "./journal.ts";
import { needsSummary, WEEK_PROMPT } from "./summary.ts";
import { addDays } from "./time/logical-date.ts";
import { enqueueGpu, Turn } from "./voice.ts";

/** Up to this many points are shown as they are, without the model. */
export const WEEK_DIRECT_MAX = 6;
/** Words kept from a long entry that has no key points (no model set up). */
const FALLBACK_WORDS = 20;

/** Weeks being written now, and weeks whose writing failed for their current text. */
const writing = new Set<string>();
const failed = new Map<string, string>();

const dayName = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  });

const opening = (text: string) => {
  const words = text.split(/\s+/).filter(Boolean);
  return words.length > FALLBACK_WORDS ? `${words.slice(0, FALLBACK_WORDS).join(" ")}…` : text;
};

export function journalWeek(deps: SummaryDeps, start: string, now: Date): JournalWeek {
  const { db } = deps;
  const summarize = deps.summarizer();
  const rows = db
    .select()
    .from(journalEntries)
    .where(
      and(
        gte(journalEntries.logicalDate, start),
        lte(journalEntries.logicalDate, addDays(start, 6)),
        ne(journalEntries.status, "failed"),
      ),
    )
    .orderBy(asc(journalEntries.logicalDate), asc(journalEntries.recordedAt))
    .all();
  const week = (points: string[] | null): JournalWeek => ({ start, entries: rows.length, points });

  // Each entry's points; null while one is still on its way.
  const byEntry: { date: string; points: string[] }[] = [];
  for (const r of rows) {
    if (r.status === "transcribing") return week(null);
    if (!r.text.trim()) continue;
    const points = r.keyPoints ?? (needsSummary(r.text) ? null : [r.text.trim()]);
    if (points === null && summarize && !summaryFailed(r.id, r.text)) return week(null);
    byEntry.push({ date: r.logicalDate, points: points ?? [opening(r.text)] });
  }
  const all = byEntry.flatMap((e) => e.points);
  if (all.length <= WEEK_DIRECT_MAX || !summarize) return week(all);

  const source = byEntry.map((e) => `${dayName(e.date)}:\n- ${e.points.join("\n- ")}`).join("\n\n");
  const kept = db.select().from(journalWeeks).where(eq(journalWeeks.start, start)).get();
  if (kept?.source === source) return week(kept.points);
  // The model failed on this very text: the points as they are, rather than waiting forever.
  if (failed.get(start) === source) return week(all);
  if (!writing.has(start)) {
    writing.add(start);
    enqueueGpu(() => summarize(source, WEEK_PROMPT), Turn.points)
      .then(
        (points) => {
          const row = { source, points, createdAt: now.toISOString() };
          db.insert(journalWeeks)
            .values({ start, ...row })
            .onConflictDoUpdate({ target: journalWeeks.start, set: row })
            .run();
          failed.delete(start);
        },
        (err: unknown) => {
          failed.set(start, source);
          deps.log.error("journal week failed", {
            start,
            message: err instanceof Error ? err.message : String(err),
          });
        },
      )
      .finally(() => writing.delete(start));
  }
  return week(null);
}
