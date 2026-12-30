import { and, asc, eq, sql } from "drizzle-orm";
import type { Basic, BasicChanges, BasicInput } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { basics, basicsLog } from "./db/schema.ts";

type BasicRow = typeof basics.$inferSelect;

function toBasic({ id, label, active, sort }: Pick<BasicRow, keyof BasicInput | "id">): Basic {
  return { id, label, window: "any", active, sort };
}

export function listBasics(db: Db, options: { activeOnly?: boolean } = {}): Basic[] {
  const rows = db
    .select()
    .from(basics)
    .where(options.activeOnly ? eq(basics.active, true) : undefined)
    .orderBy(asc(basics.sort), asc(basics.createdAt))
    .all();
  return rows.map(toBasic);
}

export function upsertBasic(db: Db, id: string, input: BasicInput, now: Date): Basic {
  const at = now.toISOString();
  db.insert(basics)
    .values({ id, ...input, window: "any", createdAt: at, deactivatedAt: input.active ? null : at })
    .onConflictDoUpdate({
      target: basics.id,
      set: {
        ...input,
        // Stamped when it goes from on to off (the old row's values), cleared when turned back on.
        deactivatedAt: input.active
          ? null
          : sql`CASE WHEN ${basics.active} THEN ${at} ELSE ${basics.deactivatedAt} END`,
      },
    })
    .run();
  return toBasic({ id, ...input });
}

/** Null if there's no such basic. */
export function changeBasic(db: Db, id: string, changes: BasicChanges, now: Date): Basic | null {
  return db.transaction((tx) => {
    const row = tx.select().from(basics).where(eq(basics.id, id)).get();
    if (!row) return null;
    const { label, active, sort } = row;
    return upsertBasic(tx, id, { label, active, sort, ...changes }, now);
  });
}

/** Lists these first, in this order. */
export function orderBasics(db: Db, ids: string[]): void {
  db.transaction((tx) => {
    for (const [sort, id] of ids.entries()) {
      tx.update(basics).set({ sort }).where(eq(basics.id, id)).run();
    }
  });
}

export function basicExists(db: Db, id: string): boolean {
  return db.select({ id: basics.id }).from(basics).where(eq(basics.id, id)).get() !== undefined;
}

/** Idempotent: ticking twice keeps the first time; unticking removes the row. */
export function setBasicDone(
  db: Db,
  input: { basicId: string; logicalDate: string; done: boolean; at: string; deviceId: string },
): void {
  if (input.done) {
    db.insert(basicsLog)
      .values({
        logicalDate: input.logicalDate,
        basicId: input.basicId,
        doneAt: input.at,
        source: input.deviceId,
      })
      .onConflictDoNothing()
      .run();
  } else {
    db.delete(basicsLog)
      .where(
        and(eq(basicsLog.logicalDate, input.logicalDate), eq(basicsLog.basicId, input.basicId)),
      )
      .run();
  }
}

export function doneBasicIds(db: Db, logicalDate: string): string[] {
  return db
    .select({ id: basicsLog.basicId })
    .from(basicsLog)
    .where(eq(basicsLog.logicalDate, logicalDate))
    .all()
    .map((r) => r.id);
}
