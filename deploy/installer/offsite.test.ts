import { execFile } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// PowerShell takes a second or two to start, longer on a busy PC.
vi.setConfig({ testTimeout: 60_000 });

const run = promisify(execFile);
const system = process.env.SystemRoot ?? "C:\\Windows";
const powershell = path.join(system, "System32/WindowsPowerShell/v1.0/powershell.exe");

/** What the task does. No task is made. Gives the log's last line without its time. */
async function copy(from: string, to: string, wait = 0): Promise<{ code: number; log: string }> {
  const script = path.join(import.meta.dirname, "offsite.ps1");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
  const code = await run(powershell, [
    ...args,
    "-From",
    from,
    "-To",
    to,
    "-Run",
    "-Wait",
    `${wait}`,
  ]).then(
    () => 0,
    (err: { code: number }) => err.code,
  );
  const lines = readFileSync(`${from.replace(/\\$/, "")}-offsite.log`, "utf8")
    .trim()
    .split("\r\n");
  // The server reads this time.
  expect(lines.at(-1)).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d /);
  return { code, log: lines.at(-1)!.slice(20) };
}
const filesIn = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((each) => each.isFile())
    .map((each) => path.relative(folder, path.join(each.parentPath, each.name)))
    .toSorted();

describe.runIf(process.platform === "win32").concurrent("the off-site copy", () => {
  let base: string;
  beforeAll(() => {
    base = mkdtempSync(path.join(tmpdir(), "cairn-offsite-"));
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** Files with these contents, in a new folder. */
  const make = (name: string, files: Record<string, string>) => {
    const folder = path.join(base, name);
    mkdirSync(folder, { recursive: true });
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
      writeFileSync(path.join(folder, file), text);
    }
    return folder;
  };
  const backups = (name: string, more: Record<string, string> = {}) =>
    make(path.join(name, "Cairn backup"), { config: name, "snapshots/1": "1", ...more });

  it("is the same as the backups, also after old ones were cleared", async () => {
    const from = backups("same", { "data/00/a": "a", "data/01/b": "b" });
    const to = path.join(make("same-drive", {}), "Cairn backup");
    // A backslash at the end, as when the folder is completed with Tab.
    expect(await copy(`${from}\\`, `${to}\\`)).toEqual({ code: 0, log: "copied (robocopy 1)" });
    expect(filesIn(to)).toEqual(filesIn(from));

    rmSync(path.join(from, "data", "00"), { recursive: true });
    writeFileSync(path.join(from, "data", "01", "c"), "c");
    expect((await copy(from, to)).code).toBe(0);
    expect(filesIn(to)).toEqual(filesIn(from));
    expect(readFileSync(path.join(to, "data", "01", "c"), "utf8")).toBe("c");
    expect((await copy(from, to)).log).toBe("copied (robocopy 0)");
  });

  it("leaves a folder alone that has something else in it", async () => {
    const from = backups("mine");
    const documents = make("documents", { "thesis.docx": "thesis" });
    const refused = await copy(from, documents);
    expect(refused).toMatchObject({ code: 1, log: expect.stringContaining("other files in") });
    expect(filesIn(documents)).toEqual(["thesis.docx"]);

    // Backups with another key, such as those from before a move to a new PC.
    const others = backups("others");
    expect((await copy(from, others)).log).toContain("other backups in");
    expect(readFileSync(path.join(others, "config"), "utf8")).toBe("others");
  });

  it("isn't emptied when the backups are gone", async () => {
    const from = backups("gone");
    const to = path.join(make("gone-drive", {}), "Cairn backup");
    expect((await copy(from, to)).code).toBe(0);
    rmSync(from, { recursive: true });
    expect((await copy(from, to)).log).toContain("There's no backup in");
    mkdirSync(from);
    expect((await copy(from, to)).log).toContain("There's no backup in");
    writeFileSync(path.join(from, "config"), "gone");
    expect((await copy(from, to)).log).toContain("There's no backup in");
    expect(filesIn(to)).toEqual(["config", path.join("snapshots", "1")]);
  });

  it("waits for a backup to end", async () => {
    const from = backups("busy", { "locks/1": "" });
    const to = path.join(make("busy-drive", {}), "Cairn backup");
    expect(await copy(from, to, 1)).toEqual({ code: 1, log: "a backup was still running" });
    expect(existsSync(to)).toBe(false);

    const copied = copy(from, to, 20);
    await new Promise((resolve) => setTimeout(resolve, 4000));
    expect(existsSync(to)).toBe(false);
    writeFileSync(path.join(from, "snapshots", "2"), "2");
    rmSync(path.join(from, "locks", "1"));
    expect((await copied).code).toBe(0);
    expect(filesIn(to)).toEqual(filesIn(from));
  });

  it("needs a folder that it can go into", async () => {
    const from = backups("places");
    expect((await copy(from, "Cairn backup")).log).toContain("Give the whole path");
    expect((await copy(from, "G:\\")).log).toContain("Give the whole path");
    expect((await copy(from, path.join(from, "copy"))).log).toContain("outside of the backups");
    const nowhere = path.join(base, "nowhere");
    expect((await copy(from, path.join(nowhere, "Cairn backup"))).log).toBe(
      `${nowhere} isn't there. Is Google Drive running and signed in on this PC?`,
    );
    expect(existsSync(nowhere)).toBe(false);
  });
});
