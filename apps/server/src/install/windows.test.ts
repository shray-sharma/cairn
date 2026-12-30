import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { escapeXml, serviceXml } from "./service-xml.ts";
import {
  closeFolderArgs,
  eventSourceArgs,
  firewallEnv,
  letPersonReadArgs,
  letPersonTakeArgs,
  letServiceWriteArgs,
  listeningPorts,
  OPEN_FIREWALL,
  programOf,
  putServiceArgs,
  stateOf,
  windows,
} from "./windows.ts";

const exe = "C:\\Program Files\\Cairn\\server-a\\cairn-server.exe";
const config = { name: "cairn-server", displayName: "Cairn server", exe, enabled: true };

/** What a program gets as its arguments: sc.exe and node.exe split a command line the same way. */
function received(args: string[]): string[] {
  const echo = "console.log(JSON.stringify(process.argv.slice(1)))";
  const { stdout } = spawnSync(process.execPath, ["-e", echo, "--", ...args], { encoding: "utf8" });
  return JSON.parse(stdout) as string[];
}

describe("the service's command line", () => {
  it("keeps the quotes around a path with spaces", () => {
    const args = received(putServiceArgs(config, false));
    expect(args.slice(0, 2)).toEqual(["create", "cairn-server"]);
    expect(args[args.indexOf("binPath=") + 1]).toBe(`"${exe}"`);
    expect(args[args.indexOf("obj=") + 1]).toBe("NT AUTHORITY\\LocalService");
    expect(args[args.indexOf("password=") + 1]).toBe("");
    expect(args[args.indexOf("start=") + 1]).toBe("auto");
  });

  it("changes a service that's there, and can turn it off", () => {
    const args = putServiceArgs({ ...config, enabled: false }, true);
    expect(args[0]).toBe("config");
    expect(args[args.indexOf("start=") + 1]).toBe("disabled");
  });

  it("reads the program back", () => {
    expect(programOf(`"${exe}"`)).toBe(exe);
    expect(programOf(`"${exe}" --service`)).toBe(exe);
    expect(programOf(exe)).toBe(exe);
    expect(programOf("C:\\Windows\\svc.exe -k group")).toBe("C:\\Windows\\svc.exe");
  });
});

describe("permissions", () => {
  it("name accounts by SID, with the path as one argument", () => {
    const dir = "C:\\ProgramData\\Cairn Test";
    for (const args of [closeFolderArgs(dir), letServiceWriteArgs(dir)]) {
      expect(received(args)).toEqual(args);
      expect(args[0]).toBe(dir);
    }
    // Only for the folder itself, so not for config.json and connect.json in it.
    expect(closeFolderArgs(dir)).toContain("*S-1-5-19:(RX)");
    expect(letPersonTakeArgs("f", "S-1-5-21-1-2-3-1001").slice(1)).toEqual([
      "/inheritance:r",
      "/grant:r",
      "*S-1-5-32-544:F",
      "*S-1-5-18:F",
      "*S-1-5-21-1-2-3-1001:(R,D)",
    ]);
  });

  it("let the person read the logs, and see only the names of what's next to them", () => {
    expect(letPersonReadArgs("root", "logs", "S-1-5-21-1-2-3-1001")).toEqual([
      ["root", "/grant:r", "*S-1-5-21-1-2-3-1001:(RX)"],
      ["logs", "/grant:r", "*S-1-5-21-1-2-3-1001:(OI)(CI)RX"],
    ]);
  });
});

describe("asking the server", () => {
  it("says why there's no answer", async () => {
    expect(await windows.healthProblem(4190)).toContain("bad port");
  });
});

describe("Windows' event log", () => {
  it("knows the service, with the path that Windows fills in", () => {
    const args = eventSourceArgs("cairn-server");
    expect(received(args)).toEqual(args);
    expect(args[1]).toMatch(/^HKLM\\SYSTEM\\.*\\EventLog\\Application\\cairn-server$/);
    expect(args.at(-2)).toMatch(/^%SystemRoot%\\/);
  });
});

describe("the firewall rule", () => {
  it("goes by its id only, and is no wider than it has to be", () => {
    expect(OPEN_FIREWALL).toContain("Get-NetFirewallRule -Name $env:CAIRN_RULE -ErrorAction");
    expect(OPEN_FIREWALL).toContain("-Direction Inbound -Action Allow -Protocol TCP");
    expect(OPEN_FIREWALL).toContain("-Profile Private -RemoteAddress LocalSubnet");
    // PowerShell only sees the names of the variables, whatever is in a path.
    const program = "C:\\R&D $x\\node.exe";
    const env = firewallEnv({ id: "cairn-server", displayName: "Cairn", program, port: 4182 });
    expect(Object.values(env)).toEqual(["cairn-server", "Cairn", "4182", program]);
    for (const name of Object.keys(env)) expect(OPEN_FIREWALL).toContain(`$env:${name}`);
  });
});

/** A German `sc query`. */
const query = (state: string) =>
  `\r\nSERVICE_NAME: cairn-server \r\n        TYP                : 10  WIN32_OWN_PROCESS  \r\n        STATUS             : ${state}\r\n                                (STOPPABLE, ACCEPTS_SHUTDOWN)\r\n        WIN32_EXIT_CODE    : 0  (0x0)\r\n`;

describe("Windows' output in any language", () => {
  it("has the service's state as the second number", () => {
    expect(stateOf(query("4  RUNNING "))).toBe(4);
    expect(stateOf(query("1  STOPPED "))).toBe(1);
  });

  it("has the ports that are listened on, on any address", () => {
    const output = [
      "  Proto  Lokale Adresse         Remoteadresse          Status           PID",
      "  TCP    0.0.0.0:4180           0.0.0.0:0              ABHÖREN          1796",
      "  TCP    [::]:4190              [::]:0                 ABHÖREN          1796",
      "  TCP    127.0.0.1:50000        127.0.0.1:4200         HERGESTELLT      1796",
    ].join("\r\n");
    expect([...listeningPorts(output)]).toEqual([4180, 4190]);
  });
});

describe("the service's xml", () => {
  it("escapes what a path or name can have in it", () => {
    expect(escapeXml(`A & B <'"> C`)).toBe("A &amp; B &lt;&apos;&quot;&gt; C");
    const xml = serviceXml({
      id: "s",
      name: "R&D",
      executable: "C:\\R&D\\node.exe",
      script: "C:\\R&D\\main.mjs",
      workingDirectory: "C:\\R&D",
      env: { CAIRN_DATA_DIR: "C:\\R&D\\data" },
      logs: "C:\\R&D\\logs",
    });
    expect(xml.replaceAll(/&(amp|quot|apos);/g, "")).not.toContain("&");
    expect(xml).toContain("<arguments>&quot;C:\\R&amp;D\\main.mjs&quot;</arguments>");
  });
});
