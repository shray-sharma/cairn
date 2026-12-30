import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { copyDatabases, finishRestore, restoreDatabases } from "./databases.ts";

let base: string;
let people: string;
let copies: string;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "cairn-databases-"));
  people = path.join(base, "people");
  copies = path.join(base, "before-update");
  mkdirSync(copies);
  write("1", { "cairn.db": "old\0one", "cairn.db-wal": "old wal" });
  write("2", { "cairn.db": "old two" });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function write(id: string, files: Record<string, string>) {
  mkdirSync(path.join(people, id), { recursive: true });
  for (const [name, text] of Object.entries(files))
    writeFileSync(path.join(people, id, name), text);
}

function read(dir: string): Record<string, string> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir).map((name) => [name, readFileSync(path.join(dir, name), "utf8")]),
  );
}

/** What a new version did before it failed: no wal for the first person, one for the second. */
function change() {
  rmSync(path.join(people, "1", "cairn.db-wal"));
  write("1", { "cairn.db": "new one" });
  write("2", { "cairn.db": "new two", "cairn.db-wal": "new wal" });
}
const all = (dir: string) => ({ 1: read(path.join(dir, "1")), 2: read(path.join(dir, "2")) });
const OLD = {
  1: { "cairn.db": "old\0one", "cairn.db-wal": "old wal" },
  2: { "cairn.db": "old two" },
};
const NEW = {
  1: { "cairn.db": "new one" },
  2: { "cairn.db": "new two", "cairn.db-wal": "new wal" },
};

describe("copying", () => {
  it("copies nobody's database when there is none", () => {
    rmSync(people, { recursive: true });
    expect(copyDatabases(people, copies, "t1")).toBeNull();
  });

  it("clears what an interrupted copy left", () => {
    mkdirSync(path.join(copies, "t0.unfinished"));
    expect(copyDatabases(people, copies, "t1")).toBe(path.join(copies, "t1"));
    expect(readdirSync(copies)).toEqual(["t1"]);
  });
});

describe("putting a copy back", () => {
  it("restores every person and keeps what was there", () => {
    const copy = copyDatabases(people, copies, "t1")!;
    change();
    restoreDatabases(people, copies, copy);
    expect(all(people)).toEqual(OLD);
    expect(all(path.join(copy, "changed"))).toEqual(NEW);
    expect(finishRestore(people, copies)).toBe(false);
  });

  it("is finished after a power cut while the changed files were moved", () => {
    const copy = copyDatabases(people, copies, "t1")!;
    change();
    writeFileSync(
      path.join(copies, "restore.json"),
      JSON.stringify({ from: copy, movedAside: false }),
    );
    mkdirSync(path.join(copy, "changed", "1"), { recursive: true });
    renameSync(path.join(people, "1", "cairn.db"), path.join(copy, "changed", "1", "cairn.db"));
    expect(finishRestore(people, copies)).toBe(true);
    expect(all(people)).toEqual(OLD);
    expect(all(path.join(copy, "changed"))).toEqual(NEW);
  });

  it("is finished after a power cut while the copy was written", () => {
    const copy = copyDatabases(people, copies, "t1")!;
    change();
    renameSync(people, path.join(copy, "changed"));
    writeFileSync(
      path.join(copies, "restore.json"),
      JSON.stringify({ from: copy, movedAside: true }),
    );
    write("1", { "cairn.db": "ol" });
    expect(finishRestore(people, copies)).toBe(true);
    expect(all(people)).toEqual(OLD);
    expect(all(path.join(copy, "changed"))).toEqual(NEW);
  });
});
