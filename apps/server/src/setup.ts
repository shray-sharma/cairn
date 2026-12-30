import type { SetupRequest } from "@cairn/shared";
import { upsertBasic } from "./basics.ts";
import type { Db } from "./db/client.ts";
import { firstSettings, isSetUp, putSettings } from "./settings.ts";

/** Saves the answers to a new server's first questions, all or none. False if it's already set up. */
export function setUp(db: Db, answers: SetupRequest, now: Date): boolean {
  return db.transaction((tx) => {
    if (isSetUp(tx)) return false;
    putSettings(tx, firstSettings(answers, now));
    // An id that's there twice counts once, where it came first.
    const labels = new Map<string, string>();
    for (const { id, label } of answers.basics) if (!labels.has(id)) labels.set(id, label);
    for (const [sort, [id, label]] of [...labels].entries()) {
      upsertBasic(tx, id, { label, active: true, sort }, now);
    }
    return true;
  });
}
