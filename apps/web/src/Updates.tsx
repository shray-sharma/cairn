// A newer Cairn for this PC (SPEC 4.16), or for its server on another machine (SPEC 4.17): the line
// over every main page, and the group in Settings > This PC. Only an installed Cairn has any of it:
// from any other the shell answers null.
import type { ServerInfo } from "@cairn/shared";
import { useContext, useEffect, useState } from "react";
import {
  checkUpdates,
  getUpdates,
  installUpdate,
  onUpdatesChanged,
  setUpdateChecks,
  updateLater,
  type Updates,
} from "./desktop.ts";
import type { Pairing } from "./pairing.ts";
import { canManage, useServer } from "./server-info.ts";
import { onServersPc } from "./server-url.ts";
import { SettingsGroup, SettingsRow, SwitchRow } from "./settings-ui.tsx";
import { inBrowser } from "./shell.ts";
import { OpenSettings } from "./SettingsLink.tsx";
import { ageLabel } from "./time-text.ts";
import { Button } from "./ui.tsx";
import { newer } from "./versions.ts";

/** Null until it's known, and for good where there are no updates. `at`: when that was (ms). */
export function useUpdates(): (Updates & { at: number }) | null {
  const [updates, setUpdates] = useState<(Updates & { at: number }) | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => {
      getUpdates().then(
        (now) => live && setUpdates(now && { ...now, at: Date.now() }),
        () => undefined,
      );
    };
    load();
    const unsubscribe = onUpdatesChanged(load);
    return () => {
      live = false;
      unsubscribe();
    };
  }, []);
  return updates;
}

/** Why it wasn't installed, by the shell's word. */
const NOT_UPDATED: Record<string, string> = {
  writing: "Save or close what you're writing first",
  refused: "The update was cancelled",
};

function useInstall() {
  const [error, setError] = useState<string | null>(null);
  const install = () => {
    setError(null);
    installUpdate().catch((word: unknown) =>
      setError(NOT_UPDATED[String(word)] ?? "Couldn't update Cairn"),
    );
  };
  return { error, install };
}

/** While it's under way there's nothing to choose here: Windows asks once it's downloaded. */
const underWay = (found: string, progress: number) =>
  progress < 100 ? `Downloading Cairn ${found}, ${progress}%` : "Choose Yes when Windows asks";

/** What a server on another machine should have: this app's version, or in a browser the newest. */
export const wantedVersion = (updates: Updates | null): string | undefined =>
  (inBrowser ? updates?.found : updates?.version) ?? undefined;

/**
 * The version a server in Docker should be updated to, which an update here doesn't do. `version` is
 * what it should have. Null when it isn't behind, or isn't this PC's to look after. One on a Windows
 * PC is updated there. A server from before 1.7 doesn't say which it is: then it's in Docker, because
 * no other let another PC manage it.
 */
export const serverUpdate = (
  pairing: Pairing,
  server: ServerInfo | null,
  version: string | undefined,
): string | null =>
  server &&
  version &&
  (inBrowser || !onServersPc(pairing.server_url)) &&
  canManage(pairing, server) &&
  server.in_container !== false &&
  newer(version, server.version)
    ? version
    : null;

const PUT_OFF_KEY = "cairn.server-update-later";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** When the server's update was put off here (ms), and a way to do that. */
function usePutOff() {
  const [at, setAt] = useState(() => {
    const saved = Number(localStorage.getItem(PUT_OFF_KEY));
    // Later than now if the clock was set back: that would hide it for longer.
    return saved <= Date.now() ? saved : 0;
  });
  const putOff = () => {
    const now = Date.now();
    localStorage.setItem(PUT_OFF_KEY, String(now));
    setAt(now);
  };
  return { at, putOff };
}

/** News about Cairn itself, over the page, until it's installed or put off for a week. */
export function UpdateLine({ pairing, inSettings }: { pairing: Pairing; inSettings: boolean }) {
  const updates = useUpdates();
  const server = useServer(pairing.device_id);
  if (!updates) return null;
  // One at a time, and this PC first: its next version is what the server then goes to.
  if (!inBrowser && updates.found && (!updates.later || updates.progress !== null)) {
    return <AppUpdate found={updates.found} progress={updates.progress} />;
  }
  const version = serverUpdate(pairing, server, wantedVersion(updates));
  // In Settings, the Server page has it.
  if (!version || inSettings) return null;
  return <ServerUpdate version={version} at={updates.at} />;
}

function ServerUpdate({ version, at }: { version: string; at: number }) {
  const openSettings = useContext(OpenSettings);
  const { at: putOffAt, putOff } = usePutOff();
  // `at` moves on with every daily look for updates.
  if (at - putOffAt < WEEK_MS) return null;
  return (
    <div className="update-line">
      <p className="update-line-text">Cairn {version} is available for your server</p>
      <Button kind="secondary" onClick={() => openSettings("server")}>
        Update
      </Button>
      <Button kind="quiet" onClick={putOff}>
        Later
      </Button>
    </div>
  );
}

function AppUpdate({ found, progress }: { found: string; progress: number | null }) {
  const { error, install } = useInstall();
  return (
    <div className="update-line">
      <div className="update-line-text" aria-live="polite">
        <p>{progress === null ? `Cairn ${found} is available` : underWay(found, progress)}</p>
        {error && <p className="error">{error}</p>}
      </div>
      {progress === null && (
        <>
          <Button kind="secondary" onClick={install}>
            Update
          </Button>
          <Button kind="quiet" onClick={() => void updateLater()}>
            Later
          </Button>
        </>
      )}
    </div>
  );
}

/** Settings > This PC; in a browser Settings > Server, where it's the server that gets updated. */
export function UpdateSettings() {
  const updates = useUpdates();
  const { error, install } = useInstall();
  const [checking, setChecking] = useState(false);
  const [unreachable, setUnreachable] = useState(false);
  if (!updates) return null;
  const { version, daily, checked_at, found, progress, at } = updates;
  const check = async () => {
    setChecking(true);
    setUnreachable(false);
    try {
      await checkUpdates();
    } catch {
      setUnreachable(true);
    }
    setChecking(false);
  };
  const state =
    found && progress !== null
      ? underWay(found, progress)
      : found
        ? `Cairn ${found} is available`
        : checked_at !== null
          ? `Up to date, checked ${ageLabel((at - checked_at) / 1000)}`
          : undefined;
  return (
    <SettingsGroup title="Updates" error={error ?? (unreachable ? "Couldn't reach GitHub" : null)}>
      <SettingsRow label={`Cairn ${version}`} detail={state && <span role="status">{state}</span>}>
        {progress === null &&
          (found && !inBrowser ? (
            <Button kind="primary" onClick={install}>
              Update
            </Button>
          ) : (
            <Button kind="secondary" disabled={checking} onClick={() => void check()}>
              Check now
            </Button>
          ))}
      </SettingsRow>
      <SwitchRow
        label="Check for updates every day"
        detail={`It asks GitHub, which sees this ${inBrowser ? "computer" : "PC"}'s IP address.`}
        checked={daily}
        onChange={(next) => void setUpdateChecks(next)}
      />
    </SettingsGroup>
  );
}
