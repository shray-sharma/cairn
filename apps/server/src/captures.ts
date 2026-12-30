// Quick capture (SPEC §4.1): store, parse, then on confirm write tasks, Google events and notes.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq, isNotNull, lt } from "drizzle-orm";
import {
  CaptureItem,
  MAX_CAPTURE_ITEMS,
  type Capture,
  type CaptureImage,
  type CaptureRequest,
} from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { captures, createdEvents, notes, tasks } from "./db/schema.ts";
import type { GoogleCalendar, NewEvent } from "./google.ts";
import { errorFields, type Logger } from "./log.ts";
import type { ParsedItem, Parser } from "./parser.ts";
import { currentLogicalDate } from "./schedule.ts";
import { getSettings } from "./settings.ts";
import { addDays, localIso, zonedInstant } from "./time/logical-date.ts";

/** Screenshots are deleted after this long (SPEC §4.1). */
export const IMAGE_RETENTION_DAYS = 30;
const IMAGES_DIR = "captures";
const HOUR_MS = 3600_000;

export type CaptureDeps = {
  db: Db;
  log: Logger;
  dataDir: string;
  /** Without one (no ANTHROPIC_API_KEY), captures are stored but can't be parsed. */
  parser: Parser | undefined;
  google: GoogleCalendar;
  now: Date;
};

const EXTENSIONS: Record<CaptureImage["media_type"], string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

type Row = typeof captures.$inferSelect;

function toCapture(row: Row): Capture {
  const json = row.status === "confirmed" ? row.confirmedJson : row.proposalJson;
  return {
    id: row.id,
    status: row.status,
    items: json ? (JSON.parse(json) as CaptureItem[]) : [],
    created_at: row.createdAt,
    resolved_at: row.resolvedAt,
  };
}

const LOCAL_DATE_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;

/** A local time without an offset gets the zone's offset; anything else is left as it is. */
function withOffset(value: string | null, timeZone: string): string | null {
  const m = value === null ? null : LOCAL_DATE_TIME.exec(value);
  if (!m?.[1] || !m[2]) return value;
  return localIso(zonedInstant(m[1], m[2], timeZone), timeZone);
}

const dateOnly = (value: string | null) =>
  value === null ? null : (DATE_PREFIX.exec(value)?.[1] ?? value);

/**
 * The model's items made valid: small format slips are fixed (a missing offset, a time where a
 * date belongs), and an item whose date can't be read keeps its title as an undated task marked
 * for checking, so nothing is silently dropped or guessed.
 */
export function normalizeItems(parsed: ParsedItem[], timeZone: string): CaptureItem[] {
  const items: CaptureItem[] = [];
  for (const p of parsed.slice(0, MAX_CAPTURE_ITEMS)) {
    const title = p.title.trim().slice(0, 200);
    if (!title) continue;
    const base = {
      type: p.type,
      title,
      start: p.start,
      end: p.end,
      all_day: p.all_day,
      date_confidence: p.date_confidence,
      date_reasoning: p.date_reasoning?.trim().slice(0, 500) || null,
      notes: p.notes?.trim().slice(0, 4000) || null,
    };
    let item: CaptureItem;
    if (p.type === "note") {
      item = { ...base, start: null, end: null, all_day: false };
    } else if (p.type === "task") {
      item = { ...base, start: dateOnly(p.start), end: null, all_day: false };
    } else if (p.all_day) {
      item = { ...base, start: dateOnly(p.start), end: dateOnly(p.end) };
    } else {
      item = { ...base, start: withOffset(p.start, timeZone), end: withOffset(p.end, timeZone) };
    }
    if (!CaptureItem.safeParse(item).success) {
      item = {
        ...item,
        type: item.type === "note" ? "note" : "task",
        start: null,
        end: null,
        all_day: false,
        date_confidence: "low",
        date_reasoning: "Couldn't read the date.",
      };
    }
    if (CaptureItem.safeParse(item).success) items.push(item);
  }
  return items;
}

export type CreateResult =
  | { kind: "ok"; capture: Capture }
  | { kind: "not_configured" }
  | { kind: "parse_failed"; message: string };

/**
 * Stores a capture and parses it. Sending the same id again returns the stored proposal, or
 * retries the parse if the last one failed.
 */
export async function createCapture(
  deps: CaptureDeps,
  request: CaptureRequest,
  deviceId: string,
): Promise<CreateResult> {
  const { db, now } = deps;
  let row = db.select().from(captures).where(eq(captures.id, request.id)).get();
  if (row?.proposalJson || (row && row.status !== "pending")) {
    return { kind: "ok", capture: toCapture(row) };
  }

  let image = request.image;
  if (!row) {
    let imagePath: string | null = null;
    if (image) {
      mkdirSync(path.join(deps.dataDir, IMAGES_DIR), { recursive: true });
      imagePath = path.join(IMAGES_DIR, `${request.id}.${EXTENSIONS[image.media_type]}`);
      writeFileSync(path.join(deps.dataDir, imagePath), Buffer.from(image.data, "base64"));
    }
    row = db
      .insert(captures)
      .values({
        id: request.id,
        rawText: request.text || null,
        context: request.context || null,
        imagePath,
        status: "pending",
        deviceId,
        createdAt: now.toISOString(),
      })
      .returning()
      .get();
  } else if (row.imagePath) {
    // A retry: parse what was stored the first time.
    const ext = path.extname(row.imagePath).slice(1);
    const mediaType = Object.entries(EXTENSIONS).find(([, e]) => e === ext)?.[0];
    image = {
      media_type: (mediaType ?? "image/png") as CaptureImage["media_type"],
      data: readFileSync(path.join(deps.dataDir, row.imagePath)).toString("base64"),
    };
  }

  if (!deps.parser) return { kind: "not_configured" };
  const settings = getSettings(db);
  let parsed: ParsedItem[];
  try {
    parsed = await deps.parser({
      text: row.rawText,
      context: row.context,
      image,
      now,
      timeZone: settings.timezone,
    });
  } catch (err) {
    deps.log.warn("capture parse failed", { capture_id: row.id, ...errorFields(err) });
    return { kind: "parse_failed", message: err instanceof Error ? err.message : String(err) };
  }
  const items = normalizeItems(parsed, settings.timezone);
  const saved = db
    .update(captures)
    .set({ proposalJson: JSON.stringify(items) })
    .where(eq(captures.id, row.id))
    .returning()
    .get();
  deps.log.info("capture parsed", { capture_id: row.id, items: items.length });
  return { kind: "ok", capture: toCapture(saved ?? row) };
}

/** The Google event for an item, in the user's zone. */
function toNewEvent(item: CaptureItem, timeZone: string): NewEvent {
  const start = item.start ?? "";
  if (item.all_day) {
    return {
      title: item.title,
      description: item.notes,
      start: { date: start },
      // Google's all-day end is exclusive; ours is the last day.
      end: { date: addDays(item.end ?? start, 1) },
    };
  }
  const end = item.end ?? localIso(new Date(Date.parse(start) + HOUR_MS), timeZone);
  return {
    title: item.title,
    description: item.notes,
    start: { dateTime: start, timeZone },
    end: { dateTime: end, timeZone },
  };
}

export type ConfirmResult =
  | { kind: "ok"; capture: Capture }
  | { kind: "discarded" }
  | { kind: "calendar_not_connected" }
  | { kind: "calendar_failed"; error: unknown };

/**
 * Saves the confirmed items. Events go first: if Google fails part way, nothing else is written
 * and a retry finds the events already made (their ids are derived from the capture), even one whose
 * answer never arrived, and gives them what's confirmed now.
 * An id that was never parsed is a capture made by hand: it's stored here, with nothing to read.
 */
export async function confirmCapture(
  deps: CaptureDeps,
  id: string,
  items: CaptureItem[],
  deviceId: string,
): Promise<ConfirmResult> {
  const { db, now } = deps;
  const row =
    db.select().from(captures).where(eq(captures.id, id)).get() ??
    db
      .insert(captures)
      .values({ id, status: "pending", deviceId, createdAt: now.toISOString() })
      .returning()
      .get();
  if (row.status === "confirmed") return { kind: "ok", capture: toCapture(row) };
  if (row.status === "discarded") return { kind: "discarded" };

  const settings = getSettings(db);
  const itemId = (i: number) => `${id}-${i + 1}`;
  const events = items.flatMap((item, i) => (item.type === "event" ? [{ item, i }] : []));
  if (events.length > 0 && !deps.google.status().connected) {
    return { kind: "calendar_not_connected" };
  }
  for (const { item, i } of events) {
    try {
      const created = await deps.google.createEvent(toNewEvent(item, settings.timezone), {
        id: itemId(i),
      });
      db.insert(createdEvents)
        .values({
          id: itemId(i),
          captureId: id,
          googleEventId: created.googleEventId,
          calendarId: created.calendarId,
          createdAt: now.toISOString(),
        })
        .onConflictDoNothing()
        .run();
    } catch (err) {
      deps.log.warn("capture event failed", { capture_id: id, ...errorFields(err) });
      return { kind: "calendar_failed", error: err };
    }
  }

  const at = now.toISOString();
  const logicalDate = currentLogicalDate(settings, now);
  const saved = db.transaction((tx) => {
    items.forEach((item, i) => {
      if (item.type === "task") {
        tx.insert(tasks)
          .values({
            id: itemId(i),
            title: item.title,
            description: item.notes,
            status: "open",
            scheduledDate: item.start,
            repeatJson: item.repeat ? JSON.stringify(item.repeat) : null,
            source: "capture",
            captureId: id,
            createdAt: at,
          })
          .onConflictDoNothing()
          .run();
      } else if (item.type === "note") {
        tx.insert(notes)
          .values({
            id: itemId(i),
            logicalDate,
            text: item.notes ? `${item.title}\n\n${item.notes}` : item.title,
            source: "capture",
            captureId: id,
            createdAt: at,
          })
          .onConflictDoNothing()
          .run();
      }
    });
    return tx
      .update(captures)
      .set({ status: "confirmed", confirmedJson: JSON.stringify(items), resolvedAt: at })
      .where(eq(captures.id, id))
      .returning()
      .get();
  });
  deps.log.info("capture confirmed", { capture_id: id, items: items.length });
  return { kind: "ok", capture: toCapture(saved ?? row) };
}

export type DiscardResult =
  | { kind: "ok"; capture: Capture }
  | { kind: "not_found" }
  | { kind: "confirmed" };

export function discardCapture(db: Db, id: string, now: Date): DiscardResult {
  const row = db.select().from(captures).where(eq(captures.id, id)).get();
  if (!row) return { kind: "not_found" };
  if (row.status === "confirmed") return { kind: "confirmed" };
  if (row.status === "discarded") return { kind: "ok", capture: toCapture(row) };
  const saved = db
    .update(captures)
    .set({ status: "discarded", resolvedAt: now.toISOString() })
    .where(eq(captures.id, id))
    .returning()
    .get();
  return { kind: "ok", capture: toCapture(saved ?? row) };
}

/** Deletes screenshots older than 30 days (SPEC §4.1); the capture row stays. Returns the count. */
export function deleteOldCaptureImages(db: Db, dataDir: string, now: Date): number {
  const cutoff = new Date(now.getTime() - IMAGE_RETENTION_DAYS * 24 * HOUR_MS).toISOString();
  const old = db
    .select({ id: captures.id, imagePath: captures.imagePath })
    .from(captures)
    .where(and(isNotNull(captures.imagePath), lt(captures.createdAt, cutoff)))
    .all();
  for (const { id, imagePath } of old) {
    // Only files inside the captures folder, whatever the row says.
    const file = path.resolve(dataDir, imagePath ?? "");
    if (path.dirname(file) === path.resolve(dataDir, IMAGES_DIR)) rmSync(file, { force: true });
    db.update(captures).set({ imagePath: null }).where(eq(captures.id, id)).run();
  }
  return old.length;
}
