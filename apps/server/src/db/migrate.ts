import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { Connection } from "./client.ts";

export const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));

function journalLength(folder: string): number {
  const journal = JSON.parse(readFileSync(path.join(folder, "meta", "_journal.json"), "utf8")) as {
    entries: unknown[];
  };
  return journal.entries.length;
}

function appliedCount(sqlite: Connection["sqlite"]): number {
  const table = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'",
    )
    .get();
  if (!table) return 0;
  const row = sqlite.prepare("SELECT count(*) AS n FROM __drizzle_migrations").get() as {
    n: number;
  };
  return row.n;
}

export type MigrationStatus = { applied: number; total: number };

/** How many migrations the database has applied vs. how many this build ships. */
export function migrationStatus(conn: Connection, folder = migrationsFolder): MigrationStatus {
  return { applied: appliedCount(conn.sqlite), total: journalLength(folder) };
}

/** Throws if the database has migrations this build doesn't know (e.g. after a rollback). */
export function assertNotNewerThanBuild(status: MigrationStatus): void {
  if (status.applied > status.total) {
    throw new Error(
      `The database has ${status.applied} migrations applied but this build only has ${status.total}. ` +
        "It was migrated by a newer build; run that build or restore a pre-migrate snapshot.",
    );
  }
}

export type MigrationResult = { pending: number; snapshot: string | null };

/**
 * Applies pending migrations. If the database already has migrations applied
 * (so it may hold user data), it first writes a VACUUM INTO snapshot to
 * `snapshotDir`. Snapshots are never deleted here. Throws if the database is
 * newer than this build.
 */
export function runMigrations(
  conn: Connection,
  options: { snapshotDir: string | null; now?: () => Date; migrationsFolder?: string },
): MigrationResult {
  const folder = options.migrationsFolder ?? migrationsFolder;
  const status = migrationStatus(conn, folder);
  assertNotNewerThanBuild(status);
  const { applied } = status;
  const pending = status.total - applied;
  if (pending === 0) return { pending: 0, snapshot: null };

  let snapshot: string | null = null;
  if (applied > 0 && options.snapshotDir) {
    mkdirSync(options.snapshotDir, { recursive: true });
    const stamp = (options.now?.() ?? new Date()).toISOString().replace(/[:.]/g, "-");
    snapshot = path.join(options.snapshotDir, `pre-migrate-${stamp}.db`);
    conn.sqlite.prepare("VACUUM INTO ?").run(snapshot);
  }

  migrate(conn.db, { migrationsFolder: folder });
  return { pending, snapshot };
}
