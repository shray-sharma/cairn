import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { openDatabase } from "../db/client.ts";
import { createSetupKey } from "../devices.ts";
import {
  install,
  logUnexpected,
  MESSAGES,
  SetupError,
  uninstall,
  type Edition,
  type InstallOptions,
  type Options,
} from "./install.ts";
import type { System } from "./system.ts";

export function createKey(database: string, now: Date): string {
  const conn = openDatabase(database, { mustExist: true });
  try {
    return createSetupKey(conn.db, now);
  } finally {
    conn.sqlite.close();
  }
}

/**
 * Runs one command. The installer shows the last line of the output when the exit code isn't 0,
 * so on failure that is the message for the person.
 */
export async function main(
  sys: System,
  argv: string[],
  more: Partial<InstallOptions> = {},
): Promise<number> {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { program: { type: "string" }, slot: { type: "string" } },
  });
  const { program, slot } = values;
  // Bundled into <server folder>\app\dist.
  const file = fileURLToPath(new URL("../../edition.json", import.meta.url));
  const o: Options = {
    edition: JSON.parse(readFileSync(file, "utf8")) as Edition,
    program: program ?? "",
    programData: process.env.ProgramData ?? "C:\\ProgramData",
    say: (line) => console.log(line),
    ...more,
  };
  try {
    if (positionals[0] === "install" && program && (slot === "a" || slot === "b")) {
      await install(sys, { ...o, slot, createKey, ...more });
      return 0;
    }
    if (positionals[0] === "uninstall" && program) {
      await uninstall(sys, o);
      return 0;
    }
    console.log("Usage: setup install --program <dir> --slot a|b | uninstall --program <dir>");
    return 2;
  } catch (err) {
    if (err instanceof SetupError) console.log(err.message);
    else {
      const failed = positionals[0] === "uninstall" ? MESSAGES.notRemoved : MESSAGES.failed;
      console.log(failed(logUnexpected(sys, o, err)));
    }
    return 1;
  }
}
