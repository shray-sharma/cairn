// What can be downloaded onto the server's PC (SPEC 4.15), voice and key points: how each stands, and
// downloading and removing it. Settings and the setup's pages show the same cards. The files are on
// the server's PC, whichever device asks.
import type { ExtraDownload, ExtraId } from "@cairn/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, downloadExtra, listExtras, removeExtra } from "./api.ts";
import { announceDataChanged } from "./desktop.ts";
import { useSaved } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { onServersPc } from "./server-url.ts";
import { FactRow, SettingsGroup, SettingsText, StatusHead } from "./settings-ui.tsx";
import { progressText, sizeText } from "./sizes.ts";
import { Button, ListIcon, MicIcon, ProgressBar } from "./ui.tsx";
import { whileVisible } from "./while-visible.ts";

const DOWNLOADING_POLL_MS = 1000;
/** Without a connection the server tries again by itself. */
const FAILED_POLL_MS = 5000;

const load = async (pairing: Pairing): Promise<ExtraDownload[]> =>
  (await listExtras(pairing)).extras;

export function useExtraDownloads(pairing: Pairing) {
  const { value: extras, error: loadError, answered, reload } = useSaved(pairing, load);
  /** The one that something went wrong with, or null. */
  const [error, setError] = useState<{ id: ExtraId; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const some = (state: ExtraDownload["state"]) => extras?.some((e) => e.state === state) ?? false;
  const every = some("downloading") ? DOWNLOADING_POLL_MS : some("failed") ? FAILED_POLL_MS : null;
  useEffect(() => (every === null ? undefined : whileVisible(reload, every)), [every, reload]);

  // Turned on while this is open: with voice there are microphones from now on, in this window and
  // the others.
  const before = useRef<number | null>(null);
  const on = extras && extras.filter((e) => e.state === "on").length;
  useEffect(() => {
    if (on === null) return;
    if (before.current !== null && on > before.current) void announceDataChanged();
    before.current = on;
  }, [on]);

  /** Whether it got there. */
  const send = async (
    ask: (p: Pairing, id: ExtraId) => Promise<ExtraDownload>,
    id: ExtraId,
    failed: string,
  ): Promise<boolean> => {
    setBusy(true);
    try {
      const next = await ask(pairing, id);
      answered((list) => list.map((e) => (e.id === id ? next : e)));
      setError(null);
      return true;
    } catch (err) {
      const away = err instanceof ApiError && err.status === 0;
      setError({ id, text: away ? "Can't reach the server" : failed });
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** One of them. */
  return (id: ExtraId) => ({
    id,
    /** Null until it's known, and where it can't be downloaded. */
    extra: extras?.find((e) => e.id === id) ?? null,
    error: error?.id === id ? error.text : loadError,
    /** The server is being asked. */
    busy,
    /** The server is this PC. */
    here: onServersPc(pairing.server_url),
    /** Starts it, or goes on with it. */
    download: () => send(downloadExtra, id, "Couldn't start the download"),
    /** Stops the download, or turns it off. What was downloaded is deleted. */
    remove: () => send(removeExtra, id, "Couldn't remove it"),
  });
}

type Download = ReturnType<ReturnType<typeof useExtraDownloads>>;

type Words = {
  name: string;
  icon: ReactNode;
  /** What it does, and which PC does it. */
  about: (here: boolean) => string;
  /** What it needs besides RAM and space. What keeps it small comes first. */
  needs: [label: string, value: string][];
  remove: string;
  doesntRun: (pc: string) => string;
};

const WORDS: Record<ExtraId, Words> = {
  voice: {
    name: "Voice",
    icon: <MicIcon />,
    about: (here) =>
      `Say journal entries and check-in notes instead of typing them. ${
        here ? "This PC" : "Your server"
      } turns them into text, and no one else gets them.`,
    needs: [
      ["Graphics card", "Not needed"],
      ["Languages", "English and 24 other European ones"],
    ],
    remove: "Remove voice? Entries and recordings stay.",
    doesntRun: (pc) => `Voice doesn't run on ${pc}`,
  },
  key_points: {
    name: "Key points",
    icon: <ListIcon />,
    about: (here) =>
      `The main points of each longer journal entry, in place of all its text. ${
        here ? "This PC" : "Your server"
      } writes them, and no one else gets them.`,
    needs: [
      ["Graphics card", "Not needed"],
      ["Time", "About a minute for each entry"],
    ],
    remove: "Remove key points? The ones written so far stay.",
    doesntRun: (pc) => `Key points don't run on ${pc}`,
  },
};

const PROBLEMS: Record<Exclude<NonNullable<ExtraDownload["problem"]>, "doesnt_run">, string> = {
  offline: "No connection. It goes on by itself once there is one.",
  no_space: "The drive with Cairn's data is too full",
  damaged: "The download was damaged",
  gone: "These files have moved. Update Cairn, then try again.",
};

const stateText = ({ state, done, size }: ExtraDownload): string => {
  if (state === "off") return "Off";
  if (state === "on") return "On";
  if (state === "failed") return "Stopped";
  // Everything is here: the server unpacks it and tries it.
  return done === size ? "Almost ready" : "Downloading";
};

/** How it stands, and the one thing to do about it. `size` is the buttons'. */
export function ExtraCard({ download, size }: { download: Download; size: "md" | "touch" }) {
  const { extra, error, here } = download;
  if (!extra) return error ? <p className="error">{error}</p> : null;
  const { name, about, needs } = WORDS[extra.id];
  return (
    <SettingsGroup label={name} error={error}>
      <ExtraHead download={download} extra={extra} size={size} />
      {extra.state === "off" && (
        <>
          <SettingsText>{about(here)}</SettingsText>
          {needs.map(([label, value]) => (
            <FactRow key={label} label={label} value={value} />
          ))}
          <FactRow label="RAM" value={`${sizeText(extra.ram)}, only while it works`} />
          <FactRow label="Download" value={`${sizeText(extra.size)}, once`} />
          <FactRow label="Space" value={sizeText(extra.disk)} />
        </>
      )}
      {extra.state === "downloading" && <Downloading extra={extra} here={here} />}
      {extra.state === "on" && (
        <>
          <FactRow label="Space" value={sizeText(extra.disk)} />
          <FactRow label="RAM" value={`${sizeText(extra.ram)}, only while it works`} />
        </>
      )}
    </SettingsGroup>
  );
}

function ExtraHead({
  download: { here, download, remove },
  extra,
  size,
}: {
  download: Download;
  extra: ExtraDownload;
  size: "md" | "touch";
}) {
  const { state, problem } = extra;
  const { name, icon, remove: question, doesntRun } = WORDS[extra.id];
  /** Without it there's none until it's downloaded again, so Remove asks first. */
  const [asking, setAsking] = useState(false);
  if (asking && state !== "on") setAsking(false);

  return (
    <StatusHead
      pill={stateText(extra)}
      muted={state !== "on"}
      icon={icon}
      name={name}
      state={
        <div aria-live="polite">
          {asking && <p className="status-question">{question}</p>}
          {problem && (
            <p className={problem === "offline" ? "attention" : "error"}>
              {problem === "doesnt_run"
                ? doesntRun(here ? "this PC" : "your server")
                : PROBLEMS[problem]}
            </p>
          )}
        </div>
      }
    >
      {asking ? (
        <span className="row appear">
          <Button
            kind="secondary"
            size={size}
            onClick={() => {
              setAsking(false);
              void remove();
            }}
          >
            Yes
          </Button>
          {/* oxlint-disable-next-line jsx-a11y/no-autofocus -- the button that asked is gone */}
          <Button kind="quiet" size={size} autoFocus onClick={() => setAsking(false)}>
            No
          </Button>
        </span>
      ) : (
        <span className="row">
          {/* What's downloaded so far goes too. */}
          {state === "failed" && (
            <Button key="cancel" kind="quiet" size={size} onClick={() => void remove()}>
              Cancel
            </Button>
          )}
          {/* One button, so the keyboard stays on it. */}
          {state === "downloading" || state === "on" ? (
            <Button
              key="main"
              kind="quiet"
              size={size}
              onClick={state === "on" ? () => setAsking(true) : () => void remove()}
            >
              {state === "on" ? "Remove" : "Cancel"}
            </Button>
          ) : (
            <Button key="main" size={size} onClick={() => void download()}>
              {state === "failed" ? "Try again" : "Download"}
            </Button>
          )}
        </span>
      )}
    </StatusHead>
  );
}

function Downloading({
  extra: { done, size },
  here,
}: {
  extra: ExtraDownload;
  /** The server is this PC. */
  here: boolean;
}) {
  const text = done === size ? null : progressText(done, size);
  return (
    <SettingsText>
      <ProgressBar label="Download" value={done} max={size} text={text ?? "Almost ready"} />
      <div className="progress-line">
        <span className="hint">
          It goes on if you close Cairn or restart {here ? "this PC" : "your server"}.
        </span>
        {text && <span className="progress-text">{text}</span>}
      </div>
    </SettingsText>
  );
}
