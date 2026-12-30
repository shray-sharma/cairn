/** A Windows service as setup wants it. It always runs as LocalService. */
export type ServiceConfig = {
  name: string;
  displayName: string;
  /** The wrapper that runs the server; its xml is next to it. */
  exe: string;
  /** Off while the databases are copied or put back: Windows can't start the server then. */
  enabled: boolean;
};

/** Lets phones on the home network reach the server, and only that. */
export type FirewallRule = {
  /** Windows' own id for the rule, not the name it shows. */
  id: string;
  displayName: string;
  /** The only program it's for. */
  program: string;
  port: number;
};

/**
 * Everything setup asks of Windows. windows.ts has the real one; the tests and
 * deploy/installer/try.ts bring their own.
 */
export type System = {
  now: () => Date;
  sleep: (ms: number) => Promise<void>;

  /** The program a service runs, and whether it's still running in any way. Null without one. */
  service: (name: string) => { exe: string; running: boolean } | null;
  /** Creates the service, or changes the one that's there. */
  putService: (config: ServiceConfig) => void;
  startService: (name: string) => void;
  /** Only asks. Fails silently, e.g. while the service is still starting. */
  askToStop: (name: string) => void;
  deleteService: (name: string) => void;

  /** Makes the rule, in place of the one with its id. Fails if Windows doesn't allow it. */
  openFirewall: (rule: FirewallRule) => void;
  /** Removes the rule with this id, if there is one. */
  closeFirewall: (id: string) => void;

  /** Whether a folder was made by an administrator or by Windows. */
  ownedByAdmins: (dir: string) => boolean;
  /** Only administrators and SYSTEM from here on down. The service can pass through. */
  closeFolder: (dir: string) => void;
  letServiceWrite: (dir: string) => void;
  /** Lets the person who is installing read what's in `logs`, and only see the names in `root`. */
  letPersonRead: (root: string, logs: string) => void;
  /** Lets the person who is installing read and delete one file, and nobody else. */
  letPersonTake: (file: string) => void;

  portFree: (port: number) => Promise<boolean>;
  /** One try: why the server doesn't answer on this port, or null if it does. */
  healthProblem: (port: number) => Promise<string | null>;
};
