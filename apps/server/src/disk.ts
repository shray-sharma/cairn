import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const DAY = 24 * 3600_000;
/** Not while the server starts. */
const AFTER_START = 30_000;

/** Runs a PowerShell command and gives what it printed. */
export type PowerShell = (command: string) => Promise<string>;

const powerShell: PowerShell = async (command) => {
  const args = ["-NoProfile", "-NonInteractive", "-Command", command];
  const { stdout } = await promisify(execFile)("powershell.exe", args, {
    timeout: 20_000,
    windowsHide: true,
  });
  return stdout;
};

/** Windows' System.Volume.BitLockerProtection: 1 is on. Null for what it doesn't say. */
export function parseProtection(output: string): boolean | null {
  const value = output.trim();
  if (value === "1") return true;
  return ["0", "2", "3", "4", "5", "8"].includes(value) ? false : null;
}

/** Whether the drive with a folder is encrypted, as Explorer shows it: that needs no admin rights. */
export async function readEncrypted(folder: string, run: PowerShell): Promise<boolean | null> {
  // Only ever one letter goes into the command.
  const drive = /^([A-Za-z]):[\\/]/.exec(folder)?.[1];
  if (!drive) return null;
  try {
    return parseProtection(
      await run(
        `(New-Object -ComObject Shell.Application).NameSpace('${drive}:').Self.ExtendedProperty('System.Volume.BitLockerProtection')`,
      ),
    );
  } catch {
    return null;
  }
}

/** Reads it a little after the start, then daily. Null until it's known, and always on Linux. */
export class DiskEncryption {
  encrypted: boolean | null = null;
  #startedAt: number | null = null;
  #readAt: number | null = null;
  readonly #folder: string;
  readonly #run: PowerShell;
  readonly #platform: NodeJS.Platform;

  constructor(
    folder: string,
    options: { run?: PowerShell; platform?: NodeJS.Platform | undefined } = {},
  ) {
    this.#folder = path.resolve(folder);
    this.#run = options.run ?? powerShell;
    this.#platform = options.platform ?? process.platform;
  }

  /** Called every minute by the scheduler. */
  async tick(now: () => Date): Promise<void> {
    if (this.#platform !== "win32") return;
    const at = now().getTime();
    this.#startedAt ??= at;
    if (at - this.#startedAt < AFTER_START) return;
    if (this.#readAt !== null && at - this.#readAt < DAY) return;
    this.#readAt = at;
    this.encrypted = await readEncrypted(this.#folder, this.#run);
  }
}
