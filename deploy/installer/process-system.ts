// Stands in for Windows' services, firewall, permissions and accounts, so that setup can be tried without
// admin rights: the "service" is a child process that runs what the service's xml says. Ports and
// the health check are the real ones.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FirewallRule, ServiceConfig, System } from "../../apps/server/src/install/system.ts";
import { windows } from "../../apps/server/src/install/windows.ts";

type State = ServiceConfig & { pid: number | null };

const unescapeXml = (text: string) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether that process is really ours: Windows gives the number of an ended one to others. */
function runsFrom(pid: number, dir: string): boolean {
  const { stdout } = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).Path`],
    { encoding: "utf8", windowsHide: true },
  );
  return path.dirname(stdout.trim()).toLowerCase() === dir.toLowerCase();
}

function reg(...args: string[]): void {
  const { status } = spawnSync("reg.exe", args, { windowsHide: true });
  if (status !== 0) throw new Error(`reg.exe ${args[0]} ended with ${status}`);
}

/** Where installer.nsi looks for the service of "Cairn Try". */
export const serviceKey = (name: string) => `HKCU\\Software\\${name}`;

/** The firewall rules: a file next to the service's, with each rule by its id. */
export const firewallFile = (state: string) => path.join(path.dirname(state), "firewall.json");

/** The service is kept in the file `state`, because the installer runs setup several times. */
export function processSystem(state: string): System {
  const read = (): State | null =>
    existsSync(state) ? (JSON.parse(readFileSync(state, "utf8")) as State) : null;
  const write = (service: State) => writeFileSync(state, JSON.stringify(service));
  const changeRules = (change: (rules: Record<string, FirewallRule>) => void) => {
    const file = firewallFile(state);
    const rules = existsSync(file)
      ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, FirewallRule>)
      : {};
    change(rules);
    writeFileSync(file, JSON.stringify(rules));
  };

  return {
    ...windows,
    service() {
      const service = read();
      if (!service) return null;
      return { exe: service.exe, running: service.pid !== null && alive(service.pid) };
    },
    putService(config) {
      write({ ...config, pid: read()?.pid ?? null });
      const value = `"${config.exe}"`;
      reg("add", serviceKey(config.name), "/v", "ImagePath", "/d", value, "/f");
    },
    startService() {
      const service = read();
      if (!service?.enabled) throw new Error("the service is off");
      const xml = readFileSync(service.exe.replace(/\.exe$/, ".xml"), "utf8");
      const tag = (name: string) =>
        unescapeXml(new RegExp(`<${name}>(.*)</${name}>`).exec(xml)?.[1] ?? "");
      const env = [...xml.matchAll(/<env name="(.*?)" value="(.*?)" \/>/g)].map(
        ([, name, value]) => [unescapeXml(name!), unescapeXml(value!)],
      );
      mkdirSync(tag("logpath"), { recursive: true });
      const log = openSync(path.join(tag("logpath"), "cairn-server.out.log"), "a");
      const child = spawn(tag("executable"), [tag("arguments").replaceAll('"', "")], {
        cwd: tag("workingdirectory"),
        env: {
          SystemRoot: process.env.SystemRoot,
          ...Object.fromEntries(env),
        } as NodeJS.ProcessEnv,
        stdio: ["ignore", log, log],
        detached: true,
        windowsHide: true,
      });
      child.unref();
      write({ ...service, pid: child.pid ?? null });
    },
    askToStop() {
      const service = read();
      if (!service?.pid || !alive(service.pid)) return;
      // Not a gentle stop, so the database's -wal file stays: the harder case for a copy.
      if (runsFrom(service.pid, path.dirname(service.exe))) process.kill(service.pid);
      else write({ ...service, pid: null });
    },
    deleteService(name) {
      rmSync(state);
      reg("delete", serviceKey(name), "/f");
    },
    openFirewall: (rule) => changeRules((rules) => void (rules[rule.id] = rule)),
    closeFirewall: (id) =>
      changeRules((rules) => {
        delete rules[id];
      }),
    ownedByAdmins: () => true,
    closeFolder: () => {},
    letServiceWrite: () => {},
    letPersonRead: () => {},
    letPersonTake: () => {},
  };
}
