import { asc, eq, sql } from "drizzle-orm";
import type {
  Break,
  BreakInput,
  Game,
  GameInput,
  GameSession,
  GameSessionInput,
  PhoneScreenTimeDay,
  ScreenTimeDay,
  WorthIt,
} from "@cairn/shared";
import { PHONE_CATEGORIES, startsWithBreaks } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { breaks, games, gameSessions, phoneScreenTime, screenTime } from "./db/schema.ts";
import { getSettings } from "./settings.ts";
import { logicalDateOf } from "./time/logical-date.ts";

// The desktop's activity records (SPEC 4.6–4.6b): games, play sessions, screen time and breaks.
// The desktop decides what happened; the server stores it.

type GameRow = typeof games.$inferSelect;
type SessionRow = typeof gameSessions.$inferSelect;

function toGame(row: GameRow): Game {
  const programs = JSON.parse(row.processNames) as string[];
  return {
    id: row.id,
    name: row.name,
    process_names: programs,
    match_process: row.matchProcess,
    watched: row.watched,
    breaks_during: row.breaksDuring ?? startsWithBreaks(programs),
    active: row.active,
  };
}

export function listGames(db: Db): Game[] {
  return db.select().from(games).orderBy(asc(games.name), asc(games.createdAt)).all().map(toGame);
}

export function upsertGame(db: Db, id: string, input: GameInput, now: Date): Game {
  const values = {
    name: input.name,
    processNames: JSON.stringify(input.process_names),
    matchProcess: input.match_process,
    watched: input.watched,
    // Left out (a new game, or an app from before this): what was chosen stays.
    breaksDuring: input.breaks_during,
    active: input.active,
  };
  db.insert(games)
    .values({ id, ...values, createdAt: now.toISOString() })
    .onConflictDoUpdate({ target: games.id, set: values })
    .run();
  return toGame(db.select().from(games).where(eq(games.id, id)).get()!);
}

export function gameExists(db: Db, id: string): boolean {
  return db.select({ id: games.id }).from(games).where(eq(games.id, id)).get() !== undefined;
}

function toSession(row: SessionRow): GameSession {
  return {
    id: row.id,
    game_id: row.gameId,
    started_at: row.startedAt,
    ended_at: row.endedAt,
    logical_date: row.logicalDate,
    worth_it: row.worthIt,
  };
}

/** Idempotent. The logical day is the one the session started on. A worth-it answer is kept. */
export function putSession(db: Db, id: string, input: GameSessionInput): GameSession {
  const settings = getSettings(db);
  const logicalDate = logicalDateOf(
    new Date(input.started_at),
    settings.timezone,
    settings.day_boundary_hour,
  );
  const values = {
    gameId: input.game_id,
    startedAt: input.started_at,
    endedAt: input.ended_at,
    logicalDate,
  };
  db.insert(gameSessions)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: gameSessions.id, set: values })
    .run();
  return toSession(db.select().from(gameSessions).where(eq(gameSessions.id, id)).get()!);
}

/** Null when there's no such session. */
export function setWorthIt(db: Db, id: string, worthIt: WorthIt): GameSession | null {
  db.update(gameSessions).set({ worthIt }).where(eq(gameSessions.id, id)).run();
  const row = db.select().from(gameSessions).where(eq(gameSessions.id, id)).get();
  return row ? toSession(row) : null;
}

const CATEGORIES = ["games", "youtube", "reddit", "other"] as const;

/**
 * Totals only grow: each category keeps the larger of the stored and the sent value, so a replay
 * or a desktop that lost its count can't lower a day. Returns the stored totals.
 */
export function putScreenTime(db: Db, logicalDate: string, day: ScreenTimeDay): ScreenTimeDay {
  for (const category of CATEGORIES) {
    db.insert(screenTime)
      .values({ logicalDate, category, seconds: day[category] })
      .onConflictDoUpdate({
        target: [screenTime.logicalDate, screenTime.category],
        set: { seconds: sql`max(${screenTime.seconds}, excluded.seconds)` },
      })
      .run();
  }
  return getScreenTime(db, logicalDate);
}

export function getScreenTime(db: Db, logicalDate: string): ScreenTimeDay {
  const day: ScreenTimeDay = { games: 0, youtube: 0, reddit: 0, other: 0 };
  for (const row of db
    .select()
    .from(screenTime)
    .where(eq(screenTime.logicalDate, logicalDate))
    .all()) {
    day[row.category] = row.seconds;
  }
  return day;
}

/** The phone's day (SPEC 4.6c). Totals only grow, as on the PC. */
export function putPhoneScreenTime(
  db: Db,
  logicalDate: string,
  day: PhoneScreenTimeDay,
): PhoneScreenTimeDay {
  for (const category of PHONE_CATEGORIES) {
    if (day[category] === 0) continue;
    db.insert(phoneScreenTime)
      .values({ logicalDate, category, seconds: day[category] })
      .onConflictDoUpdate({
        target: [phoneScreenTime.logicalDate, phoneScreenTime.category],
        set: { seconds: sql`max(${phoneScreenTime.seconds}, excluded.seconds)` },
      })
      .run();
  }
  return getPhoneScreenTime(db, logicalDate) ?? emptyPhoneDay();
}

export const emptyPhoneDay = (): PhoneScreenTimeDay =>
  Object.fromEntries(PHONE_CATEGORIES.map((c) => [c, 0])) as PhoneScreenTimeDay;

/** The phone's day; null where it sent nothing. */
export function getPhoneScreenTime(db: Db, logicalDate: string): PhoneScreenTimeDay | null {
  const rows = db
    .select()
    .from(phoneScreenTime)
    .where(eq(phoneScreenTime.logicalDate, logicalDate))
    .all();
  if (rows.length === 0) return null;
  const day = emptyPhoneDay();
  for (const row of rows) day[row.category] = row.seconds;
  return day;
}

/** Idempotent: the latest write for an id wins. */
export function putBreak(db: Db, id: string, input: BreakInput): Break {
  const values = {
    dueAt: input.due_at,
    deliveredAt: input.delivered_at,
    outcome: input.outcome,
    deferredForGame: input.deferred_for_game,
    resolvedAt: input.resolved_at,
  };
  db.insert(breaks)
    .values({ id, ...values })
    .onConflictDoUpdate({ target: breaks.id, set: values })
    .run();
  return { id, ...input };
}
