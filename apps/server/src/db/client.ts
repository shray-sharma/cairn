import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import type { BaseSQLiteDatabase } from "drizzle-orm/sqlite-core";
import * as schema from "./schema.ts";

export function openDatabase(file: string, options: { mustExist?: boolean } = {}) {
  const sqlite = new Database(file, { fileMustExist: options.mustExist ?? false });
  sqlite.pragma("journal_mode = WAL");
  sqlite.pragma("synchronous = NORMAL");
  sqlite.pragma("foreign_keys = ON");
  sqlite.pragma("busy_timeout = 5000");
  const db = drizzle(sqlite, { schema });
  return { sqlite, db };
}

export type Connection = ReturnType<typeof openDatabase>;
/** The database or a transaction on it; both run the same queries. */
export type Db = BaseSQLiteDatabase<"sync", Database.RunResult, typeof schema>;
