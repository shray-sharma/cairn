import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// PowerShell takes a second or two to start, longer on a busy PC.
vi.setConfig({ testTimeout: 60_000 });

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, "../..");
const system = process.env.SystemRoot ?? "C:\\Windows";
const users = path.dirname(process.env.PUBLIC ?? "C:\\Users\\Public");
const inUsers = (dir: string) => dir.toLowerCase().startsWith(`${users.toLowerCase()}\\`);

/** Null if the folder is fine, else what the person gets to read. */
async function folder(dir: string, ...more: string[]): Promise<string | null> {
  const script = path.join(import.meta.dirname, "folder.ps1");
  const powershell = path.join(system, "System32/WindowsPowerShell/v1.0/powershell.exe");
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
  try {
    await run(powershell, [...args, "-Folder", dir, ...more]);
    return null;
  } catch (err) {
    return (err as { stdout: string }).stdout.trim();
  }
}
/** Who may do what in it, as Windows' own tool says. */
const rights = async (dir: string) =>
  (await run(path.join(system, "System32/icacls.exe"), [dir])).stdout;

describe.runIf(process.platform === "win32").concurrent("a folder that Cairn can't use", () => {
  it.each([
    ["a share", "\\\\server\\share\\Cairn", "Choose a folder on a drive of this PC."],
    ["a drive itself", "C:\\", "Choose a folder on a drive of this PC."],
    ["an accent", "C:\\Spiele für mich\\Cairn", "Cairn can't use this folder's name."],
    ["a variable", "C:\\%TEMP%\\Cairn", "Cairn can't use this folder's name."],
    ["a long path", `C:\\${"a".repeat(150)}\\Cairn`, "This folder's path is too long."],
    ["a person's folders", path.join(tmpdir(), "Cairn"), `Cairn can't be installed in ${users}.`],
    ["Windows", path.join(system, "Cairn"), `Cairn can't be installed in ${system}.`],
    ["the data's folder", `${process.env.ProgramData}\\Cairn`, "Cairn can't be installed in"],
  ])("%s", async (_, dir, message) => {
    expect((await folder(dir))?.toLowerCase()).toContain(message.toLowerCase());
  });
});

// Cairn doesn't go into anyone's own folders, so these need the repo to be somewhere else.
describe.runIf(process.platform === "win32" && !inUsers(root))("a chosen folder", () => {
  let base: string;
  beforeAll(() => {
    base = mkdtempSync(path.join(root, "node_modules", ".cairn-folder-"));
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  it.concurrent("is made with no rights from around it, and closed again if they change", async () => {
    const dir = path.join(base, "Cairn Test");
    expect(await folder(dir, "-Mine")).toBeNull();
    expect(await folder(dir, "-Mine", "-Make")).toBeNull();
    const closed = await rights(dir);
    // (I) is a right that comes from the folder around it.
    expect(closed).not.toContain("(I)");
    expect(closed).toContain("(OI)(CI)(RX)");

    // An install that was cut off left files in it.
    writeFileSync(path.join(dir, "node.exe"), "");
    expect(await folder(dir, "-Mine", "-Make")).toBeNull();

    await run(path.join(system, "System32/icacls.exe"), [dir, "/grant", "*S-1-1-0:(OI)(CI)M"]);
    expect(await rights(dir)).not.toBe(closed);
    expect(await folder(dir, "-Mine", "-Keep")).toBeNull();
    expect(await rights(dir)).toBe(closed);
  });

  it.concurrent("can be there already, if it's empty", async () => {
    const dir = path.join(base, "empty");
    mkdirSync(dir);
    expect(await folder(dir, "-Mine", "-Make")).toBeNull();
    expect(await rights(dir)).not.toContain("(I)");
  });

  it.concurrent("isn't one with other files", async () => {
    const dir = path.join(base, "full");
    mkdirSync(dir);
    writeFileSync(path.join(dir, "mine.txt"), "");
    const before = await rights(dir);
    const message = `There are other files in ${dir}. Choose another folder.`;
    expect(await folder(dir, "-Mine")).toBe(message);
    expect(await folder(dir, "-Mine", "-Make")).toBe(message);
    // Somebody put this one in the place of Cairn's.
    expect(await folder(dir, "-Keep")).toContain("belongs to another account");
    expect(await rights(dir)).toBe(before);
  });

  it.concurrent("isn't behind a link", async () => {
    mkdirSync(path.join(base, "real"));
    const link = path.join(base, "link");
    symlinkSync(path.join(base, "real"), link, "junction");
    expect(await folder(path.join(link, "Cairn"))).toContain(`${link} is a link`);
  });
});
