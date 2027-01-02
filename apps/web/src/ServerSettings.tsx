// Settings' Server: the computer Cairn runs on, its backups, and what leaves it.
import type {
  Backups,
  Leaves,
  OnlyFolder,
  RecoveryKey,
  ServerInfo,
  ServerStatus,
} from "@cairn/shared";
import { useEffect, useState } from "react";
import { ApiError, getRecoveryKey, getServerStatus, remindOfBackups } from "./api.ts";
import { BackupFields, FolderNote, KeyText, useNewBackups } from "./Backups.tsx";
import { backupProblem, lastBackup, onServer, saveBackups, type BackupProblem } from "./backups.ts";
import { pickBackupFolder, serverIsAway } from "./desktop.ts";
import type { useSaved } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { useCanManage, useServer } from "./server-info.ts";
import { FactRow, SettingsGroup, SettingsRow, StatusHead } from "./settings-ui.tsx";
import { inBrowser, serverIsHere } from "./shell.ts";
import { useConnection } from "./Status.tsx";
import { Button, Command, CopyButton, MonitorIcon, ShieldIcon, WifiOffIcon } from "./ui.tsx";
import { serverUpdate, UpdateSettings, useUpdates, wantedVersion } from "./Updates.tsx";

type Answer = {
  /** Null from a server from before it could be asked. */
  status: ServerStatus | null;
  /** When it was asked, for what "Today" is. */
  at: Date;
};

export const loadServerStatus = async (pairing: Pairing): Promise<Answer> => {
  const at = new Date();
  try {
    return { status: await getServerStatus(pairing), at };
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return { status: null, at };
    throw err;
  }
};

const withBackups =
  (backups: (old: Backups) => Backups) =>
  ({ status, at }: Answer): Answer => ({
    at,
    status: status && { ...status, backups: backups(status.backups) },
  });

/** How this PC reaches a server on another machine; null while that isn't known. */
function useWay(pairing: Pairing, reached: boolean): string | null {
  const [away, setAway] = useState(false);
  const atHome = pairing.certificate !== undefined;
  useEffect(() => {
    if (!atHome || !reached) return;
    let left = false;
    serverIsAway().then(
      (is) => !left && setAway(is),
      () => {},
    );
    return () => {
      left = true;
    };
  }, [atHome, reached]);
  if (!atHome) return null;
  return away ? "Connected away from home" : "Connected over your home network";
}

/** How often a running backup is looked at. */
const RUNNING_POLL_MS = 3000;

export function ServerSettings({
  pairing,
  saved,
}: {
  pairing: Pairing;
  saved: ReturnType<typeof useSaved<Answer>>;
}) {
  const info = useServer(pairing.device_id);
  const reached = useConnection(pairing).connection.kind !== "unreachable";
  const here = serverIsHere(pairing.server_url);
  const way = useWay(pairing, reached);
  const update = serverUpdate(pairing, info, wantedVersion(useUpdates()));
  const { value, error, refresh } = saved;
  const status = value?.status;
  const running = status?.backups.running ?? false;

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, RUNNING_POLL_MS);
    return () => clearInterval(timer);
  }, [running, refresh]);

  if (!info || (!value && !error)) return null;
  return (
    <>
      {info.name && (
        <About
          info={info}
          update={update}
          status={status}
          way={here ? "Running on this PC" : way}
          reached={reached}
        />
      )}
      {inBrowser && <UpdateSettings />}
      {value && status ? (
        <>
          <BackupSettings pairing={pairing} backups={status.backups} at={value.at} saved={saved} />
          <WhatLeaves leaves={status.leaves} here={here} />
        </>
      ) : (
        error && <p className="error">{error}</p>
      )}
    </>
  );
}

/** What README.md in deploy/docker says too. */
const UPDATE_COMMAND = "docker compose up -d --pull always";

/** The computer Cairn runs on. `status` is missing until it answers. */
function About({
  info,
  update,
  status,
  way,
  reached,
}: {
  info: ServerInfo;
  /** The version it should be updated to, if it's behind. */
  update: string | null;
  status: ServerStatus | null | undefined;
  way: string | null;
  reached: boolean;
}) {
  const syncsOn = [
    status?.home_network && "Home Wi-Fi",
    status?.leaves.some((l) => l.id === "tailscale" && l.on) && "Tailscale",
  ].filter(Boolean);
  const encrypted = status?.disk_encrypted ?? null;
  return (
    <SettingsGroup label="Server">
      <StatusHead
        icon={reached ? <MonitorIcon /> : <WifiOffIcon />}
        name={info.name}
        state={reached ? (way ?? "Connected") : "Can't be reached"}
        muted={!reached}
      >
        <span className="hint">Cairn {info.version}</span>
      </StatusHead>
      {update && (
        <SettingsRow
          label={`Update to Cairn ${update}`}
          detail="On the server, run this in the folder with compose.yaml. It takes about a minute."
          below={
            <>
              <Command text={UPDATE_COMMAND} size="md" />
              <p className="hint">With Portainer or a NAS, pull the image again there instead.</p>
            </>
          }
        />
      )}
      {syncsOn.length > 0 && <FactRow label="Phones sync on" value={syncsOn.join(" and ")} />}
      {encrypted !== null && <FactRow label="Disk encryption" value={encrypted ? "On" : "Off"} />}
    </SettingsGroup>
  );
}

function BackupSettings({
  pairing,
  backups,
  at,
  saved: { error, change, answered },
}: {
  pairing: Pairing;
  backups: Backups;
  at: Date;
  saved: ReturnType<typeof useSaved<Answer>>;
}) {
  const [settingUp, setSettingUp] = useState(false);
  const here = serverIsHere(pairing.server_url);
  /** One in a browser on the server's own PC can't pick one either, but Cairn there can. */
  const inContainer = useServer(pairing.device_id)?.in_container ?? true;
  const manages = useCanManage(pairing);
  const only = backups.only_folder ?? null;
  /** On another machine there has to be a folder already: none can be picked from here. */
  const canSetUp = manages && (here || only !== null);
  const show = (next: Backups) => answered(withBackups(() => next));

  const dontRemind = () =>
    change(
      withBackups((b) => ({ ...b, remind: false })),
      async () => {
        const next = await remindOfBackups(pairing, false);
        return withBackups(() => next);
      },
    );

  if (backups.state === "off" && settingUp) {
    return (
      <SettingsGroup title="Backups" error={error} bare>
        <SetUpBackups
          pairing={pairing}
          only={only}
          onDone={(next) => {
            setSettingUp(false);
            show(next);
          }}
          onCancel={() => setSettingUp(false)}
        />
      </SettingsGroup>
    );
  }
  if (backups.state === "off") {
    return (
      <SettingsGroup title="Backups" error={error}>
        <SettingsRow
          label="Backups are off"
          detail={
            !manages || canSetUp
              ? undefined
              : inContainer
                ? "The server has no folder for them"
                : "Set them up in Cairn on the server's PC"
          }
        >
          {backups.remind && (
            <Button kind="quiet" onClick={dontRemind}>
              Don't remind me
            </Button>
          )}
          {canSetUp && (
            <Button kind="secondary" onClick={() => setSettingUp(true)}>
              Set up
            </Button>
          )}
        </SettingsRow>
      </SettingsGroup>
    );
  }
  const canChange = here && backups.state === "on";
  return (
    <SettingsGroup title="Backups" error={error}>
      <FactRow label="Last backup" value={lastBackup(backups, at)} />
      {only && <FactRow label="Folder" value={onServer(only)} />}
      {!only && backups.folder !== null && (
        <FolderRow pairing={pairing} folder={backups.folder} canChange={canChange} onMoved={show} />
      )}
      {canChange && !only && <KeyRow pairing={pairing} />}
      {only && backups.state === "on" && (
        <FactRow label="Recovery key" value={`On the server, run ${KEY_COMMAND}`}>
          <CopyButton text={KEY_COMMAND} />
        </FactRow>
      )}
    </SettingsGroup>
  );
}

const KEY_COMMAND = "docker exec cairn key";

/** The same fields as the setup's page, in place. */
function SetUpBackups({
  pairing,
  only,
  onDone,
  onCancel,
}: {
  pairing: Pairing;
  only: OnlyFolder | null;
  onDone: (backups: Backups) => void;
  onCancel: () => void;
}) {
  const backups = useNewBackups(pairing, only);
  const { problem } = backups;
  const save = async () => {
    const next = await backups.save();
    if (next) onDone(next);
  };
  return (
    <div className="backup-setup appear">
      <BackupFields backups={backups} size="md" />
      <div className="row row-end">
        {problem && !problem.folder && (
          <p className="error" role="alert">
            {problem.text}
          </p>
        )}
        <Button kind="quiet" disabled={backups.saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button disabled={!backups.ready} onClick={() => void save()}>
          {backups.saving ? "Setting up…" : "Set up"}
        </Button>
      </div>
    </div>
  );
}

/** Where backups go. Another folder is used as soon as it's picked. */
function FolderRow({
  pairing,
  folder,
  canChange,
  onMoved,
}: {
  pairing: Pairing;
  folder: string;
  canChange: boolean;
  onMoved: (backups: Backups) => void;
}) {
  const [step, setStep] = useState<"picking" | "saving" | null>(null);
  const [problem, setProblem] = useState<BackupProblem | null>(null);
  /** The folder that was picked here, if it's on Cairn's own drive. */
  const [onSameDisk, setOnSameDisk] = useState<string | null>(null);

  const move = async () => {
    setStep("picking");
    try {
      const picked = await pickBackupFolder();
      if (!picked) return;
      setStep("saving");
      setProblem(null);
      const next = await saveBackups(pairing, picked.path);
      setOnSameDisk(picked.same_disk ? next.folder : null);
      onMoved(next);
    } catch (err) {
      setProblem(backupProblem(err));
    } finally {
      setStep(null);
    }
  };

  return (
    <FactRow
      label="Folder"
      value={folder}
      below={<FolderNote problem={problem} sameDisk={onSameDisk === folder} />}
    >
      {canChange && (
        <Button kind="secondary" disabled={step !== null} onClick={() => void move()}>
          {step === "saving" ? "Changing…" : "Change"}
        </Button>
      )}
    </FactRow>
  );
}

/** Asked for when it's shown, and forgotten when it's hidden. */
function KeyRow({ pairing }: { pairing: Pairing }) {
  const [key, setKey] = useState<RecoveryKey | null>(null);
  const [error, setError] = useState<string | null>(null);

  const show = () =>
    getRecoveryKey(pairing).then(
      (r) => {
        setKey(r.key);
        setError(null);
      },
      (err: unknown) =>
        setError(
          err instanceof ApiError && err.status === 0
            ? "Can't reach the server"
            : "Couldn't load the key",
        ),
    );

  return (
    <FactRow
      label="Recovery key"
      // With the key in sight there are two buttons, and less room.
      value={key ? null : "Opens the backups on another PC"}
      below={key ? <KeyText value={key} /> : error && <p className="error">{error}</p>}
    >
      {key ? (
        <>
          <CopyButton secret text={key} />
          <Button kind="quiet" onClick={() => setKey(null)}>
            Hide
          </Button>
        </>
      ) : (
        <Button kind="secondary" onClick={() => void show()}>
          Show
        </Button>
      )}
    </FactRow>
  );
}

/** Each thing that can leave, and what of the data goes there. */
const LEAVES: Record<Leaves["id"], [name: string, what: string]> = {
  google_calendar: ["Google Calendar", "Events you add or change."],
  claude: ["Claude", "What you capture with Unpack."],
  tailscale: [
    "Tailscale",
    "Which of your devices connect, and when. It can't read what they send.",
  ],
  offsite_backup: ["Off-site backup", "The encrypted backups. They don't open without the key."],
};
/** Sent by the app and not by the server, so the server doesn't list it. */
const UPDATE_CHECKS = [
  "GitHub",
  "This PC's IP address, once a day, to check for updates.",
] as const;

/** `here`: the server is this PC. */
function WhatLeaves({ leaves, here }: { leaves: Leaves[]; here: boolean }) {
  const asksGitHub = (useUpdates()?.daily ?? false) && here;
  const on = leaves.filter((l) => l.on).map(({ id }) => LEAVES[id]);
  if (asksGitHub) on.push([...UPDATE_CHECKS]);
  const stays = `Check-ins, journal entries, tasks and history stay on ${here ? "this PC" : "the server"} and your devices.`;
  return (
    <SettingsGroup
      title="What leaves your server"
      note={on.length > 0 ? `Nothing else is sent. ${stays}` : undefined}
    >
      {on.map(([name, what]) => (
        <SettingsRow key={name} label={name} detail={what} />
      ))}
      {on.length === 0 && (
        <SettingsRow
          className="nothing-leaves"
          icon={<ShieldIcon />}
          label="Nothing"
          detail={stays}
        />
      )}
    </SettingsGroup>
  );
}
