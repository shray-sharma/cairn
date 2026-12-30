import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// PowerShell takes a second or two to start, longer on a busy PC.
vi.setConfig({ testTimeout: 60_000 });

const run = promisify(execFile);
const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
const CUDA = ["voice/parakeet-cli.exe", "voice/ggml-parakeet-tdt-0.6b-v3-q8_0.bin", "ffmpeg.exe"];
const LLM = ["llm/llama-server.exe", "llm/gemma-4-26B-A4B-it-UD-Q4_K_M.gguf"];
const CPU = ["parakeet-cli.exe", "parakeet.dll", "ggml.dll", "ggml-base.dll", "ggml-cpu-x64.dll"];

/** Empty files in a folder, which it gives back. */
const make = (folder: string, ...files: string[]) => {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), "");
  }
  return folder;
};
/** A display device, as Windows lists them. */
const card = (id: string) => `[pscustomobject]@{ DeviceID = 'PCI\\${id}&DEV_7D45&SUBSYS_1' }`;

describe.runIf(process.platform === "win32").concurrent("the Windows service's scripts", () => {
  let base: string;
  let zip: string;
  beforeAll(async () => {
    base = mkdtempSync(path.join(tmpdir(), "cairn-deploy-"));
    const release = path.join(base, "zip", "Release");
    mkdirSync(release, { recursive: true });
    for (const name of [...CPU, "whisper.dll"]) writeFileSync(path.join(release, name), name);
    zip = path.join(base, "whisper-bin-x64.zip");
    await run(tar, ["-a", "-cf", zip, "-C", path.dirname(release), "Release"]);
  });
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  /** Runs commands with common.ps1's functions, on a PC whose ProgramData is a folder of its own. */
  async function powershell(name: string, commands: string): Promise<string> {
    const script = path.join(import.meta.dirname, "common.ps1");
    const data = path.join(base, name);
    // Set in PowerShell itself: the one from the Store starts with Windows' own value again, and
    // then this would be the live service's folder. Nothing runs unless it's this one.
    const start = `$ErrorActionPreference = 'Stop'\n$env:ProgramData = '${data}'\n. '${script}'
      if ($Root -ne '${path.join(data, "cairn")}') { throw "This is $Root" }`;
    const { stdout } = await run("pwsh", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `${start}\n${commands}`,
    ]);
    return stdout.trim();
  }
  /** What a deploy does for voice and key points, and the settings that the service gets from it. */
  const deploy = (name: string, before: string) =>
    powershell(
      name,
      `${before}\n$VisualCpp = @()\nInstall-Voice\nInstall-Llm
      New-Item -ItemType Directory -Force $ServiceDir | Out-Null\nWrite-ServiceXml
      ([xml](Get-Content "$ServiceDir\\$ServiceId.xml" -Raw)).service.env |
        Where-Object name -match 'PARAKEET|FFMPEG|LLM' | ForEach-Object { "$($_.name)=$($_.value)" }`,
    );
  /** The runtime folder, with these files already in it. */
  const runtime = (name: string, files: string[]) =>
    make(path.join(base, name, "cairn", "runtime"), ...files);

  it("offer voice and key points as downloads without an NVIDIA card", async () => {
    // Also where a card was taken out: what was there for it isn't used any more.
    const dir = runtime("no-card", [...CUDA, ...LLM]);
    const out = await deploy("no-card", `$NvidiaCard = $false\n$VoiceCpuZip = '${zip}'`);
    const voice = path.join(dir, "voice-cpu");
    expect(out.split(/\r?\n/).slice(1)).toEqual([
      `CAIRN_PARAKEET_BIN=${path.join(voice, "parakeet-cli.exe")}`,
    ]);
    expect(readdirSync(voice).toSorted()).toEqual(CPU.toSorted());
  });

  it("say what's missing for that", async () => {
    const none = `$NvidiaCard = $false\n$VoiceCpuZip = '${path.join(base, "none.zip")}'`;
    expect(await deploy("no-zip", none)).toMatch(/none\.zip is missing; voice and key points stay/);
    const noFiles = await powershell(
      "no-files",
      `$NvidiaCard = $false\n$VoiceCpuZip = '${zip}'\n$VisualCpp = 'cairn-none.dll'\nInstall-Voice`,
    );
    expect(noFiles).toMatch(/Windows has no cairn-none\.dll; .*Microsoft\.VCRedist\.2015\+\.x64/);
    expect(existsSync(path.join(base, "no-files", "cairn"))).toBe(false);
  });

  it("use the card where there is one", async () => {
    const dir = runtime("card", [...CUDA, ...LLM]);
    // Nothing new to copy: what's in the runtime folder stays, and is what the service gets.
    const none = path.join(base, "none");
    const out = await deploy(
      "card",
      `$NvidiaCard = $true\n$VoiceCpuZip = '${zip}'\n$SttSource = $LlmSource = '${none}'`,
    );
    const names = ["PARAKEET_BIN", "PARAKEET_MODEL", "FFMPEG_BIN", "LLM_BIN", "LLM_MODEL"];
    expect(out.split(/\r?\n/).slice(2)).toEqual(
      [...CUDA, ...LLM].map((file, i) => `CAIRN_${names[i]}=${path.join(dir, file)}`),
    );
    expect(existsSync(path.join(dir, "voice-cpu"))).toBe(false);
  });

  /** Asks twice, on a PC with these cards. */
  const answer = (cards: string) =>
    powershell(
      "cards",
      `function Get-CimInstance { ${cards} }\nTest-NvidiaCard 3>$null; Test-NvidiaCard`,
    );

  it("take an NVIDIA card for granted if Windows can't say", async () => {
    expect(await answer(card("VEN_8086"))).toMatch(/^False\s+False$/);
    expect(await answer(`${card("VEN_8086")}; ${card("VEN_10DE")}`)).toMatch(/^True\s+True$/);
    expect(await answer("throw 'broken'")).toMatch(/^True\s+True$/);
  });

  it("mirror the off-site copy only into a folder without other files", async () => {
    const drive = path.join(base, "Google Drive");
    mkdirSync(path.join(drive, "empty"), { recursive: true });
    const copy = make(path.join(drive, "copy"), "config", "data/00/a");
    make(drive, "thesis.docx");
    const repository = make(path.join(base, "restic"), "config");

    // Only looks at the folders: nothing is copied, and no task is made.
    const resolve = async (folder: string, from = repository) =>
      powershell(
        "offsite",
        `$BackupRepo = '${from}'\n$OffsiteDefault = '${copy}'
        try { Resolve-OffsiteFolder '${folder}' } catch { "$_" }`,
      );
    expect(await resolve("")).toBe(copy);
    expect(await resolve(copy)).toBe(copy);
    // A backslash before the closing quote would end up in the task's folder.
    expect(await resolve(`${drive}\\empty\\`)).toBe(path.join(drive, "empty"));
    expect(await resolve(path.join(drive, "new"))).toBe(path.join(drive, "new"));
    expect(await resolve(drive)).toContain("There are other files in");
    expect(await resolve(path.join(base, "nowhere", "copy"))).toContain("isn't there");
    expect(await resolve("Cairn backup")).toContain("Give the whole path");
    expect(await resolve("C:\\")).toContain("Give the whole path");
    expect(await resolve(copy, path.join(base, "none"))).toContain("can't read a backup");
  });
});
