import { openDatabase } from "./db/client.ts";
import { runMigrations } from "./db/migrate.ts";

/** A migrated in-memory database. */
export function testConnection() {
  const conn = openDatabase(":memory:");
  runMigrations(conn, { snapshotDir: null });
  return conn;
}

export const silentLog = { info: () => {}, warn: () => {}, error: () => {} };
