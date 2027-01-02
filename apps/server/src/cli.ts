// Admin commands, run on the server host against the same data folder as the server.
//   node src/cli.ts pair-code          print a one-time pairing code (valid 10 min)
//   node src/cli.ts pair               print what connects a device (in a container)
//   node src/cli.ts key                print the key that opens the backups
//   node src/cli.ts devices            list paired devices
//   node src/cli.ts revoke <device-id> stop a device's token from working
//   node src/cli.ts verify-db <file>   check a restored backup (read-only)
//   node src/cli.ts import daylio <export.csv> [--yes]
//   node src/cli.ts import finch <export folder> [--yes]
//                                      show what an import adds; with --yes, snapshot and add it
// Set CAIRN_DATA_DIR to target the service's data (see deploy/windows).
// Exits by setting process.exitCode, so output is never cut off on a Windows terminal.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { renderUnicodeCompact } from "uqr";
import { BackupService } from "./backup.ts";
import { loadCertificate } from "./certificate.ts";
import { databasePath, loadConfig } from "./config.ts";
import { openDatabase, type Connection } from "./db/client.ts";
import { assertNotNewerThanBuild, migrationStatus } from "./db/migrate.ts";
import { createPairingCode, listDevices, revokeDevice } from "./devices.ts";
import { applyImport, parseDaylio, parseFinch, summarize, type ImportBatch } from "./import.ts";
import { log } from "./log.ts";
import { waysIn } from "./phone-link.ts";
import { getSettings } from "./settings.ts";

const USAGE =
  "Usage: cli pair | pair-code | key | devices | revoke <device-id> | verify-db <file> | " +
  "import daylio <file.csv> [--yes] | import finch <folder> [--yes]";

/** Opens a database read-only and reports whether it is intact and what it holds. */
function verifyDb(file: string): number {
  const sqlite = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const integrity = sqlite.pragma("integrity_check", { simple: true });
    console.log(`Integrity: ${String(integrity)}`);
    for (const table of ["devices", "checkins", "basics", "basics_log"]) {
      const row = sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number };
      console.log(`${table}: ${row.n}`);
    }
    const last = sqlite.prepare("SELECT max(responded_at) AS at FROM checkins").get() as {
      at: string | null;
    };
    console.log(`Last answered check-in: ${last.at ?? "none"}`);
    return integrity === "ok" ? 0 : 1;
  } finally {
    sqlite.close();
  }
}

/** Dark on light whatever the terminal's own colors are: cameras don't read it the other way round. */
function qrCode(text: string): string {
  const rows = renderUnicodeCompact(text, { border: 2 }).split("\n");
  return rows.map((row) => `  \x1b[97;40m${row}\x1b[0m`).join("\n");
}

/**
 * Shows what an import adds and, with --yes, snapshots the database and adds it. Only ever adds
 * rows; a second run adds nothing.
 */
function runImport(conn: Connection, args: string[], dataDir: string, now: Date): number {
  const [kind, target] = args;
  const yes = args.includes("--yes");
  if ((kind !== "daylio" && kind !== "finch") || !target) {
    console.error(USAGE);
    return 2;
  }
  const settings = getSettings(conn.db);
  let batch: ImportBatch;
  try {
    batch =
      kind === "daylio"
        ? parseDaylio(readFileSync(target, "utf8"), settings.timezone, settings.day_boundary_hour)
        : parseFinch(readFileSync(path.join(target, "Bullet.json"), "utf8"), settings.timezone);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
  const s = summarize(conn.db, batch);
  const name = kind === "daylio" ? "Daylio" : "Finch";
  console.log(`${name}: ${s.first ?? "nothing"} to ${s.last ?? "nothing"}`);
  console.log(`  entries: ${s.entries} (${s.newEntries} new)`);
  if (kind === "finch") console.log(`  goals done: ${s.done} (${s.newDone} new)`);
  if (s.newEntries + s.newDone === 0) {
    console.log("Nothing new to add.");
    return 0;
  }
  if (!yes) {
    console.log("Nothing written. Run again with --yes to add these.");
    return 0;
  }
  const dir = path.join(dataDir, "backups", "pre-import");
  mkdirSync(dir, { recursive: true });
  const snapshot = path.join(dir, `pre-import-${now.toISOString().replace(/[:.]/g, "-")}.db`);
  conn.sqlite.prepare("VACUUM INTO ?").run(snapshot);
  console.log(`Snapshot: ${snapshot}`);
  applyImport(conn.db, batch, now);
  console.log("Added.");
  return 0;
}

function run(conn: Connection, command: string, arg: string | undefined): number {
  const { db } = conn;
  const now = new Date();
  switch (command) {
    case "pair-code": {
      const { code, expiresAt } = createPairingCode(db, now);
      console.log(`Pairing code: ${code}`);
      console.log(`Expires: ${new Date(expiresAt).toLocaleString()}`);
      return 0;
    }
    case "pair": {
      const { homeAddress, homePort, port, serverDir } = loadConfig();
      if (!homeAddress || !homePort) {
        console.error("CAIRN_ADDRESS isn't set: this machine's address on your home network.");
        return 1;
      }
      const { sha256 } = loadCertificate(serverDir, now);
      const { code } = createPairingCode(db, now);
      const link = waysIn(homeAddress, { port: homePort, sha256 }, code);
      const here = `http://localhost:${port}/#${link.code}`;
      console.log(`In a browser on this machine, open this:\n\n  ${here}\n`);
      console.log(
        `On another computer, open this, or paste it into Cairn for Windows:\n\n  ${link.url}\n`,
      );
      console.log(`On a phone, scan this:\n\n${qrCode(link.url)}\n`);
      console.log(`Or type the code ${link.code}.`);
      console.log("It works once, for 10 minutes.");
      return 0;
    }
    case "key": {
      const { dataDir, serverDir } = loadConfig();
      const backups = new BackupService({ conn, log, dataDir, serverDir });
      const key = backups.key();
      if (key) {
        console.log(key);
        return 0;
      }
      console.error(
        backups.status().state === "fixed"
          ? "The key is the RESTIC_PASSWORD that this server was given."
          : "Backups aren't set up yet, so there's no key.",
      );
      return 1;
    }
    case "devices": {
      const rows = listDevices(db);
      if (rows.length === 0) console.log("No devices.");
      for (const d of rows) {
        const state = d.revokedAt ? "revoked" : `last active ${d.lastActiveAt ?? "never"}`;
        console.log(`${d.id}  ${d.kind.padEnd(7)}  ${d.name}  (${state})`);
      }
      return 0;
    }
    case "revoke": {
      if (!arg) {
        console.error(USAGE);
        return 2;
      }
      if (revokeDevice(db, arg, now)) {
        console.log("Revoked.");
        return 0;
      }
      console.error("No active device with that id.");
      return 1;
    }
    default:
      console.error(USAGE);
      return 2;
  }
}

function main(): number {
  const [command, arg] = process.argv.slice(2);
  if (!command) {
    console.error(USAGE);
    return 2;
  }
  if (command === "verify-db") {
    if (!arg) {
      console.error(USAGE);
      return 2;
    }
    return verifyDb(arg);
  }

  const file = databasePath(loadConfig());
  if (!existsSync(file)) {
    console.error(`No database at ${file}. Start the server once first.`);
    return 1;
  }

  const conn = openDatabase(file, { mustExist: true });
  try {
    const status = migrationStatus(conn);
    assertNotNewerThanBuild(status);
    if (status.applied < status.total) {
      console.error("The database has pending migrations. Restart the server to apply them first.");
      return 1;
    }
    if (command === "import") {
      return runImport(conn, process.argv.slice(3), loadConfig().dataDir, new Date());
    }
    return run(conn, command, arg);
  } finally {
    conn.sqlite.close();
  }
}

try {
  process.exitCode = main();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
