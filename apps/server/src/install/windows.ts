// The real Windows behind setup. Everything is addressed by SID, exit code or number, because the
// names and texts of Windows' tools differ per language.
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import path from "node:path";
import { DESCRIPTION } from "./service-xml.ts";
import type { FirewallRule, ServiceConfig, System } from "./system.ts";

const ADMINS = "S-1-5-32-544";
const SYSTEM = "S-1-5-18";
const LOCAL_SERVICE = "S-1-5-19";
const EVERYTHING_BELOW = "(OI)(CI)";

const SERVICE_MISSING = 1060;
const ALREADY_RUNNING = 1056;
const DELETE_PENDING = 1072;
const STOPPED = 1;

const system32 = (...parts: string[]) =>
  path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);

/** What sc.exe gets. The inner quotes matter: without them Windows tries `C:\Program.exe` first. */
export function putServiceArgs(config: ServiceConfig, exists: boolean): string[] {
  return [
    exists ? "config" : "create",
    config.name,
    "type=",
    "own",
    "start=",
    config.enabled ? "auto" : "disabled",
    "binPath=",
    `"${config.exe}"`,
    "obj=",
    "NT AUTHORITY\\LocalService",
    "password=",
    "",
    "DisplayName=",
    config.displayName,
  ];
}

/** After a crash: again after 10 and 30 seconds, then every minute. Counted anew after an hour. */
export const failureArgs = (name: string): string[] => [
  "failure",
  name,
  "reset=",
  "3600",
  "actions=",
  "restart/10000/restart/30000/restart/60000",
];

/** Administrators and SYSTEM. The service may enter this one folder, but not read files in it. */
export const closeFolderArgs = (dir: string): string[] => [
  dir,
  "/inheritance:r",
  "/grant:r",
  `*${ADMINS}:${EVERYTHING_BELOW}F`,
  `*${SYSTEM}:${EVERYTHING_BELOW}F`,
  `*${LOCAL_SERVICE}:(RX)`,
];

export const letServiceWriteArgs = (dir: string): string[] => [
  dir,
  "/grant:r",
  `*${LOCAL_SERVICE}:${EVERYTHING_BELOW}M`,
];

/** Only their own rights are replaced, so it also takes back what Windows' "Continue" gave them. */
export const letPersonReadArgs = (root: string, logs: string, sid: string): string[][] => [
  [root, "/grant:r", `*${sid}:(RX)`],
  [logs, "/grant:r", `*${sid}:${EVERYTHING_BELOW}RX`],
];

export const letPersonTakeArgs = (file: string, sid: string): string[] => [
  file,
  "/inheritance:r",
  "/grant:r",
  `*${ADMINS}:F`,
  `*${SYSTEM}:F`,
  `*${sid}:(R,D)`,
];

/** The program in a service's ImagePath, which can be quoted and can have arguments. */
export function programOf(imagePath: string): string {
  const quoted = /^\s*"([^"]+)"/.exec(imagePath);
  if (quoted) return quoted[1]!;
  return (/^\s*(.+?\.exe)(?:\s|$)/i.exec(imagePath)?.[1] ?? imagePath).trim();
}

/** The state in `sc query`'s output: the second line with a number. The first is the type. */
export function stateOf(output: string): number {
  const numbers = [...output.matchAll(/^[^:\r\n]+:\s+([0-9a-f]+)\s/gim)].map((m) => m[1]!);
  return Number.parseInt(numbers[1] ?? "", 10);
}

/** The ports programs listen on, from `netstat -ano -p TCP`. */
export function listeningPorts(output: string): Set<number> {
  const lines = output.matchAll(/^\s*TCP\s+\S+:(\d+)\s+(?:0\.0\.0\.0|\[::\]):0\s/gm);
  return new Set([...lines].map((m) => Number(m[1])));
}

function run(tool: string, args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(tool, args, {
    encoding: "utf8",
    windowsHide: true,
    env: { ...process.env, ...env },
  });
  if (result.error) throw result.error;
  return { code: result.status ?? -1, output: `${result.stdout}${result.stderr}`.trim() };
}

function check(tool: string, args: string[], fine: number[] = [0]): string {
  const { code, output } = run(tool, args);
  if (!fine.includes(code)) {
    throw new Error(`${path.basename(tool)} ${args[0]} ended with ${code}: ${output}`);
  }
  return output;
}

const sc = (args: string[], fine?: number[]) => check(system32("sc.exe"), args, fine);
const icacls = (args: string[]) => check(system32("icacls.exe"), args);

/** Windows PowerShell 5.1 is part of Windows. Paths go in through the environment, unquoted. */
function powershell(script: string, env: Record<string, string> = {}): string {
  const { code, output } = run(
    system32("WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script],
    // PowerShell 7 leaves its own module path here, and 5.1 can't load those modules.
    { ...env, PSModulePath: system32("WindowsPowerShell", "v1.0", "Modules") },
  );
  if (code !== 0) throw new Error(`powershell ended with ${code}: ${output}`);
  return output;
}

const REMOVE_RULE = `$ErrorActionPreference = 'Stop'
Get-NetFirewallRule -Name $env:CAIRN_RULE -ErrorAction Ignore | Remove-NetFirewallRule`;

/** Without a rule to find, PowerShell would end with 1. A real error doesn't get to the last line. */
export const CLOSE_FIREWALL = `${REMOVE_RULE}
exit 0`;

/** Only this program and port, on networks Windows has as private, from devices on the same one. */
export const OPEN_FIREWALL = `${REMOVE_RULE}
$null = New-NetFirewallRule -Name $env:CAIRN_RULE -DisplayName $env:CAIRN_RULE_NAME \`
  -Description 'Lets phones on this home network connect to Cairn.' \`
  -Direction Inbound -Action Allow -Protocol TCP -LocalPort $env:CAIRN_RULE_PORT \`
  -Program $env:CAIRN_RULE_PROGRAM -Profile Private -RemoteAddress LocalSubnet`;

export const firewallEnv = (rule: FirewallRule): Record<string, string> => ({
  CAIRN_RULE: rule.id,
  CAIRN_RULE_NAME: rule.displayName,
  CAIRN_RULE_PORT: String(rule.port),
  CAIRN_RULE_PROGRAM: rule.program,
});

function sidIn(output: string): string {
  const sid = output.trim().split(/\r?\n/).at(-1) ?? "";
  if (!/^S-1-[\d-]+$/.test(sid)) throw new Error("Windows didn't name an account");
  return sid;
}

/**
 * The account of the person at the screen: the one whose desktop this is. Someone else's
 * administrator account may have approved the installer.
 */
export function personSid(): string {
  return sidIn(
    powershell(`$session = (Get-Process -Id $PID).SessionId
$shell = Get-CimInstance Win32_Process -Filter "Name='explorer.exe' AND SessionId=$session" |
  Select-Object -First 1
$sid = if ($shell) { (Invoke-CimMethod -InputObject $shell -MethodName GetOwnerSid).Sid }
if (-not $sid) { $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
$sid`),
  );
}

function ownerOf(dir: string): string {
  return sidIn(
    powershell(
      "(Get-Acl -LiteralPath $env:CAIRN_FOLDER).GetOwner([Security.Principal.SecurityIdentifier]).Value",
      { CAIRN_FOLDER: dir },
    ),
  );
}

/** Whether a program here could listen on 127.0.0.1 with this port. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ port, host: "127.0.0.1" }, () => {
      server.close(() => resolve(true));
    });
  });
}

function readImagePath(name: string): string {
  const key = `HKLM\\SYSTEM\\CurrentControlSet\\Services\\${name}`;
  const output = check(system32("reg.exe"), ["query", key, "/v", "ImagePath"]);
  return /ImagePath\s+REG_\w+\s+(.+)/.exec(output)?.[1]?.trim() ?? "";
}

const eventSource = (name: string) =>
  `HKLM\\SYSTEM\\CurrentControlSet\\Services\\EventLog\\Application\\${name}`;

/** WinSW writes to Windows' event log, and LocalService may not add itself there. */
export const eventSourceArgs = (name: string): string[] => [
  "add",
  eventSource(name),
  "/v",
  "EventMessageFile",
  "/t",
  "REG_EXPAND_SZ",
  "/d",
  "%SystemRoot%\\Microsoft.NET\\Framework64\\v4.0.30319\\EventLogMessages.dll",
  "/f",
];

export const windows: System = {
  now: () => new Date(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),

  service(name) {
    const { code, output } = run(system32("sc.exe"), ["query", name]);
    if (code === SERVICE_MISSING) return null;
    if (code !== 0) throw new Error(`sc.exe query ended with ${code}: ${output}`);
    return { exe: programOf(readImagePath(name)), running: stateOf(output) !== STOPPED };
  },
  putService(config) {
    const exists = run(system32("sc.exe"), ["query", config.name]).code !== SERVICE_MISSING;
    try {
      sc(putServiceArgs(config, exists));
    } catch (err) {
      if (String(err).includes(`ended with ${DELETE_PENDING}:`)) {
        throw new Error("Windows is still removing the old service", { cause: err });
      }
      throw err;
    }
    sc(["description", config.name, DESCRIPTION]);
    sc(failureArgs(config.name));
    // Nothing depends on it, so it may fail.
    run(system32("reg.exe"), eventSourceArgs(config.name));
    // An unquoted path would be a security hole, so look at what Windows really has.
    if (readImagePath(config.name) !== `"${config.exe}"`)
      throw new Error("the service's path is wrong");
  },
  startService: (name) => void sc(["start", name], [0, ALREADY_RUNNING]),
  askToStop: (name) => void run(system32("sc.exe"), ["stop", name]),
  deleteService(name) {
    sc(["delete", name], [0, SERVICE_MISSING, DELETE_PENDING]);
    run(system32("reg.exe"), ["delete", eventSource(name), "/f"]);
  },

  openFirewall: (rule) => void powershell(OPEN_FIREWALL, firewallEnv(rule)),
  closeFirewall: (id) => void powershell(CLOSE_FIREWALL, { CAIRN_RULE: id }),

  ownedByAdmins: (dir) => [ADMINS, SYSTEM].includes(ownerOf(dir)),
  closeFolder(dir) {
    // Explicitly: with some policies, what an administrator makes belongs to them alone.
    icacls([dir, "/setowner", `*${ADMINS}`]);
    icacls(closeFolderArgs(dir));
  },
  letServiceWrite: (dir) => void icacls(letServiceWriteArgs(dir)),
  letPersonRead(root, logs) {
    for (const args of letPersonReadArgs(root, logs, personSid())) icacls(args);
  },
  letPersonTake: (file) => void icacls(letPersonTakeArgs(file, personSid())),

  async portFree(port) {
    // Another program can hold the port on every address, which 127.0.0.1 alone doesn't show.
    const taken = listeningPorts(check(system32("netstat.exe"), ["-ano", "-p", "TCP"]));
    return !taken.has(port) && (await canListen(port));
  },
  async healthProblem(port) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/healthz`, {
        signal: AbortSignal.timeout(2000),
      });
      const { status } = (await res.json()) as { status?: string };
      return res.ok && status === "ok" ? null : `it answered ${res.status}`;
    } catch (err) {
      // fetch itself only says "fetch failed".
      return String(err instanceof Error && err.cause ? err.cause : err);
    }
  },
};
