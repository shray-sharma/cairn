import { useEffect, useRef, useState } from "react";
import { ApiError, deleteDevice, getMe } from "./api.ts";
import { clearPairing, type Pairing } from "./pairing.ts";
import { useServer } from "./server-info.ts";
import { FactRow, SettingsGroup, SettingsRow } from "./settings-ui.tsx";
import { inBrowser, THIS_PC, THIS_PC_FIRST } from "./shell.ts";
import { Button } from "./ui.tsx";
import { anyUnsent, forgetUnsent } from "./unsent.ts";

type Connection =
  | { kind: "checking" }
  | { kind: "ok"; name: string }
  | { kind: "unreachable" }
  | { kind: "revoked" }
  | { kind: "error"; message: string };

const CHECK_INTERVAL_MS = 60_000;

function toConnection(err: unknown): Connection {
  if (err instanceof ApiError && err.status === 0) return { kind: "unreachable" };
  if (err instanceof ApiError && err.status === 401) return { kind: "revoked" };
  return { kind: "error", message: String(err) };
}

/** Whether the server answers, and `check`, which asks it now. */
export function useConnection(pairing: Pairing) {
  const [connection, setConnection] = useState<Connection>({ kind: "checking" });
  const checkNow = useRef<() => void>(() => {});

  // Polls the server: on mount, every minute, when the window regains focus, and on Check.
  useEffect(() => {
    let cancelled = false;
    const run = () => {
      getMe(pairing).then(
        (me) => !cancelled && setConnection({ kind: "ok", name: me.name }),
        (err: unknown) => !cancelled && setConnection(toConnection(err)),
      );
    };
    checkNow.current = run;
    run();
    const timer = setInterval(run, CHECK_INTERVAL_MS);
    window.addEventListener("focus", run);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", run);
    };
  }, [pairing]);

  return { connection, check: () => checkNow.current() };
}

function statusText(connection: Connection): string {
  switch (connection.kind) {
    case "checking":
      return "Checking…";
    case "ok":
      return `Connected as ${connection.name}`;
    case "unreachable":
      return "Can't reach the server";
    case "revoked":
      return `${THIS_PC_FIRST} was removed`;
    case "error":
      return connection.message;
  }
}

const STATUS_CLASS = {
  checking: undefined,
  ok: "ok",
  unreachable: "error",
  revoked: "error",
  error: "error",
};

/** This PC's connection to the server, and the way out of it. */
export function Status({ pairing }: { pairing: Pairing }) {
  const { connection, check } = useConnection(pairing);
  // A browser shows the address already.
  const name = useServer(pairing.device_id)?.name;
  const server = (inBrowser && name) || pairing.server_url;
  /** Disconnect was clicked: is it meant? */
  const [asking, setAsking] = useState<{ unsent: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const ask = () =>
    void anyUnsent().then((unsent) =>
      // Out of reach, the shell may have something waiting too.
      setAsking({ unsent: unsent || connection.kind !== "ok" }),
    );

  const disconnect = async () => {
    try {
      // Here first, or the server's answer would read as removed by another device.
      await clearPairing();
      await forgetUnsent();
    } catch (err) {
      setError(`Couldn't disconnect: ${String(err)}`);
      return;
    }
    // A browser can't sign out without the server, which took it off its list.
    if (inBrowser) return;
    // Out of reach, it stays in the server's list, and can be removed on another device.
    await deleteDevice(pairing, pairing.device_id).catch(() => undefined);
  };

  return (
    <SettingsGroup title="Connection" error={error}>
      <FactRow label="Server" value={server} />
      <FactRow
        label="Status"
        value={<span className={STATUS_CLASS[connection.kind]}>{statusText(connection)}</span>}
      >
        <Button kind="secondary" onClick={check}>
          Check
        </Button>
      </FactRow>
      <SettingsRow
        label={`Disconnect ${THIS_PC}${asking ? "?" : ""}`}
        detail={
          asking?.unsent
            ? "Connecting it again takes a new code. What it hasn't sent yet is deleted."
            : "Connecting it again takes a new code."
        }
      >
        {asking ? (
          <span className="row appear">
            <Button kind="secondary" onClick={() => void disconnect()}>
              Yes
            </Button>
            <Button kind="quiet" onClick={() => setAsking(null)}>
              No
            </Button>
          </span>
        ) : (
          <Button kind="secondary" onClick={ask}>
            Disconnect
          </Button>
        )}
      </SettingsRow>
    </SettingsGroup>
  );
}
