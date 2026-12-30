import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { openDatabase } from "./client.ts";
import { migrationsFolder, runMigrations } from "./migrate.ts";
import * as schema from "./schema.ts";

const dirs: string[] = [];
function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "cairn-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("runMigrations", () => {
  it("migrates a fresh database without a snapshot, then is a no-op", () => {
    const dir = tempDir();
    const conn = openDatabase(path.join(dir, "cairn.db"));
    const snapshotDir = path.join(dir, "snapshots");

    const first = runMigrations(conn, { snapshotDir });
    expect(first.pending).toBeGreaterThan(0);
    expect(first.snapshot).toBeNull();
    expect(existsSync(snapshotDir)).toBe(false);

    expect(runMigrations(conn, { snapshotDir })).toEqual({ pending: 0, snapshot: null });
    conn.sqlite.close();
  });

  it("snapshots a database that already has data before applying a new migration", () => {
    const dir = tempDir();
    // A copy of the real migrations, plus one extra migration added later.
    const folder = path.join(dir, "drizzle");
    cpSync(migrationsFolder, folder, { recursive: true });

    const conn = openDatabase(path.join(dir, "cairn.db"));
    const snapshotDir = path.join(dir, "snapshots");
    runMigrations(conn, { snapshotDir, migrationsFolder: folder });
    conn.sqlite
      .prepare("INSERT INTO settings (key, value) VALUES ('tz', 'America/New_York')")
      .run();

    const journalFile = path.join(folder, "meta", "_journal.json");
    const journal = JSON.parse(readFileSync(journalFile, "utf8")) as {
      entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
    };
    const last = journal.entries.at(-1)!;
    const tag = "9999_test_extra";
    journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag });
    writeFileSync(journalFile, JSON.stringify(journal));
    writeFileSync(path.join(folder, `${tag}.sql`), "CREATE TABLE `extra` (`x` text);");

    const result = runMigrations(conn, {
      snapshotDir,
      migrationsFolder: folder,
      now: () => new Date("2026-12-04T15:00:00Z"),
    });
    conn.sqlite.close();

    expect(result).toEqual({
      pending: 1,
      snapshot: path.join(snapshotDir, "pre-migrate-2026-12-04T15-00-00-000Z.db"),
    });
    const snap = openDatabase(result.snapshot!, { mustExist: true });
    expect(snap.sqlite.prepare("SELECT value FROM settings WHERE key = 'tz'").get()).toEqual({
      value: "America/New_York",
    });
    snap.sqlite.close();
  });
});

describe("runMigrations on a database from a newer build", () => {
  it("refuses to start", () => {
    const dir = tempDir();
    const conn = openDatabase(path.join(dir, "cairn.db"));
    runMigrations(conn, { snapshotDir: null });
    conn.sqlite
      .prepare("INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('from-newer-build', ?)")
      .run(Date.now());
    expect(() => runMigrations(conn, { snapshotDir: null })).toThrow(/newer build/);
    conn.sqlite.close();
  });
});

describe("schema.ts", () => {
  it("has no changes missing from the committed migrations (run pnpm db:generate)", async () => {
    const meta = path.join(migrationsFolder, "meta");
    const snapshots = readdirSync(meta)
      .filter((f) => f.endsWith("_snapshot.json"))
      .toSorted();
    const latest = snapshots.at(-1);
    expect(latest).toBeDefined();
    const prev = JSON.parse(readFileSync(path.join(meta, latest!), "utf8"));
    const cur = await generateSQLiteDrizzleJson(schema, prev.id);
    expect(await generateSQLiteMigration(prev, cur)).toEqual([]);
  });
});

describe("0012_late_night_tags", () => {
  it("renames the old reason ids to their text and leaves other tags alone", () => {
    const conn = openDatabase(":memory:");
    runMigrations(conn, { snapshotDir: null });
    conn.db
      .insert(schema.checkins)
      .values({
        id: "c1",
        slot: "late_night",
        logicalDate: "2027-01-10",
        scheduledAt: "2027-01-11T07:00:00Z",
        tags: JSON.stringify(["work", "cant_sleep", "other", "Reading", "network"]),
      })
      .run();
    const sql = readFileSync(path.join(migrationsFolder, "0012_late_night_tags.sql"), "utf8");
    conn.sqlite.exec(sql);
    const row = conn.db.select().from(schema.checkins).get();
    expect(JSON.parse(row?.tags ?? "[]")).toEqual([
      "Work",
      "Can't sleep",
      "Other",
      "Reading",
      "network",
    ]);
  });
});
