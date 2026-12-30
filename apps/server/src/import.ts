// Importing history from Daylio and Finch (M10). Run once from the CLI on the server host. The
// import only ever adds rows: ids come from the original entries, so a second run adds nothing.
import { and, eq } from "drizzle-orm";
import type { ImportSource } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { importedDone, importedEntries } from "./db/schema.ts";
import { logicalDateOf, zonedInstant } from "./time/logical-date.ts";

export type ImportEntry = {
  id: string;
  source: ImportSource;
  logicalDate: string;
  at: string;
  mood: number | null;
  tags: string[];
  note: string | null;
};
export type ImportDone = { source: ImportSource; logicalDate: string; label: string };
export type ImportBatch = { entries: ImportEntry[]; done: ImportDone[] };

/** Rows of a CSV file (RFC 4180: quoted fields may hold commas, quotes and line breaks). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

const DAYLIO_MOODS: Record<string, number> = { awful: 1, bad: 2, meh: 3, good: 4, rad: 5 };

/** "8:00 p.m.", "8:00 PM" or "20:00" (Daylio writes the phone's locale, spaces included). */
export function parseClockText(text: string): string {
  const t = text.replace(/[  ]/g, " ").trim();
  const m = /^(\d{1,2}):(\d{2})(?:\s*([ap])\.?\s*m\.?)?$/i.exec(t);
  if (!m) throw new Error(`Unreadable time "${text}"`);
  let hour = Number(m[1]);
  const minute = Number(m[2]);
  const half = m[3]?.toLowerCase();
  if (half) {
    if (hour < 1 || hour > 12) throw new Error(`Unreadable time "${text}"`);
    hour = (hour % 12) + (half === "p" ? 12 : 0);
  }
  if (hour > 23 || minute > 59) throw new Error(`Unreadable time "${text}"`);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** Daylio notes are HTML fragments: line breaks become new lines, other tags go. */
function noteText(html: string): string | null {
  const text = html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n")
    .trim();
  return text === "" ? null : text;
}

/**
 * A Daylio CSV export: one entry per row, with the mood, activities (as tags) and note. Each
 * entry's day comes from the logical-date rule, so one made after midnight counts for the day
 * before, as a check-in would.
 */
export function parseDaylio(text: string, timeZone: string, boundaryHour: number): ImportBatch {
  const [header, ...rows] = parseCsv(text);
  const col = (name: string) => {
    const i = header?.indexOf(name) ?? -1;
    if (i < 0) throw new Error(`Not a Daylio export: no "${name}" column`);
    return i;
  };
  const [date, time, mood, activities, title, note] = [
    col("full_date"),
    col("time"),
    col("mood"),
    col("activities"),
    col("note_title"),
    col("note"),
  ];
  const entries = rows.map((r): ImportEntry => {
    const day = r[date] ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error(`Unreadable date "${day}"`);
    const clock = parseClockText(r[time] ?? "");
    const level = DAYLIO_MOODS[(r[mood] ?? "").trim().toLowerCase()];
    if (level === undefined) {
      throw new Error(`Unknown mood "${r[mood]}" on ${day}. Known: rad, good, meh, bad, awful.`);
    }
    const at = zonedInstant(day, clock, timeZone);
    const tags = (r[activities] ?? "")
      .split("|")
      .map((a) => a.trim())
      .filter((a) => a !== "");
    const noteBody = [noteText(r[title] ?? ""), noteText(r[note] ?? "")].filter(Boolean).join("\n");
    return {
      id: `daylio:${day}T${clock}`,
      source: "daylio",
      logicalDate: logicalDateOf(at, timeZone, boundaryHour),
      at: at.toISOString(),
      mood: level,
      tags: [...new Set(tags)],
      note: noteBody === "" ? null : noteBody,
    };
  });
  return { entries, done: [] };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Finch's "Fri, 4 Sep 2026 19:25:48" as a date and a clock time (local, as Finch shows it). */
export function parseFinchTime(text: string): { date: string; clock: string } {
  const m = /^\w{3}, (\d{1,2}) (\w{3}) (\d{4}) (\d{2}):(\d{2}):\d{2}$/.exec(text.trim());
  const month = m ? MONTHS.indexOf(m[2] ?? "") : -1;
  if (!m || month < 0) throw new Error(`Unreadable Finch time "${text}"`);
  const date = `${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1]?.padStart(2, "0")}`;
  return { date, clock: `${m[4]}:${m[5]}` };
}

/** "#Brush #teeth" → "Brush teeth". */
const goalLabel = (text: string) => text.replace(/#/g, "").replace(/\s+/g, " ").trim();

type FinchBullet = {
  bullet_type?: number | string;
  bullet_status?: number | string | null;
  dt?: string;
  text?: string;
  creation_time?: string;
};

/**
 * Finch's Bullet.json (the rest of the export is game data). Kept: daily goals marked done, on
 * Finch's own day, and reflections (bullet type 2) as entries without a mood.
 */
export function parseFinch(bulletJson: string, timeZone: string): ImportBatch {
  const parsed = JSON.parse(bulletJson) as { data?: FinchBullet[] };
  if (!Array.isArray(parsed.data)) throw new Error("Not a Finch Bullet.json: no data list");
  const done = new Map<string, ImportDone>();
  const entries: ImportEntry[] = [];
  for (const b of parsed.data) {
    const type = Number(b.bullet_type);
    if (!b.dt || !b.text) continue;
    const day = parseFinchTime(b.dt).date;
    if (type === 1 && Number(b.bullet_status) === 1) {
      const label = goalLabel(b.text);
      if (label) done.set(`${day}|${label}`, { source: "finch", logicalDate: day, label });
    } else if (type === 2 && b.creation_time) {
      const made = parseFinchTime(b.creation_time);
      const note = b.text.trim();
      entries.push({
        id: `finch:${made.date}T${made.clock}`,
        source: "finch",
        logicalDate: day,
        at: zonedInstant(made.date, made.clock, timeZone).toISOString(),
        mood: null,
        tags: [],
        note: note === "" ? null : note,
      });
    }
  }
  return { entries, done: [...done.values()] };
}

export type ImportSummary = {
  entries: number;
  newEntries: number;
  done: number;
  newDone: number;
  first: string | null;
  last: string | null;
};

/** What `batch` would add: rows already imported are left as they are. */
export function summarize(db: Db, batch: ImportBatch): ImportSummary {
  const haveEntry = (id: string) =>
    db.select().from(importedEntries).where(eq(importedEntries.id, id)).get() !== undefined;
  const haveDone = (d: ImportDone) =>
    db
      .select()
      .from(importedDone)
      .where(
        and(
          eq(importedDone.source, d.source),
          eq(importedDone.logicalDate, d.logicalDate),
          eq(importedDone.label, d.label),
        ),
      )
      .get() !== undefined;
  const dates = [...batch.entries, ...batch.done].map((r) => r.logicalDate).toSorted();
  return {
    entries: batch.entries.length,
    newEntries: batch.entries.filter((e) => !haveEntry(e.id)).length,
    done: batch.done.length,
    newDone: batch.done.filter((d) => !haveDone(d)).length,
    first: dates[0] ?? null,
    last: dates.at(-1) ?? null,
  };
}

/** Adds the batch in one transaction. Rows already there are skipped, never changed. */
export function applyImport(db: Db, batch: ImportBatch, now: Date): void {
  const importedAt = now.toISOString();
  db.transaction((tx) => {
    for (const e of batch.entries) {
      tx.insert(importedEntries)
        .values({
          id: e.id,
          source: e.source,
          logicalDate: e.logicalDate,
          at: e.at,
          mood: e.mood,
          tags: JSON.stringify(e.tags),
          note: e.note,
          importedAt,
        })
        .onConflictDoNothing()
        .run();
    }
    for (const d of batch.done) {
      tx.insert(importedDone)
        .values({ ...d, importedAt })
        .onConflictDoNothing()
        .run();
    }
  });
}
