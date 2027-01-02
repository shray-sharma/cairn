// Syncing away from home, through Tailscale (SPEC 4.14). On the server's own PC, Cairn notices when
// it's done; a server on another machine gets its address typed here. Every device is told at its
// next sync at home. The setup's last page and Settings show the same.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, getHomeNetwork, listDevices, setTailscale } from "./api.ts";
import { getTailscale, serverAnswersAt, tailscaleHere, type Tailscale } from "./desktop.ts";
import type { Pairing } from "./pairing.ts";
import { normalizeServerUrl, viaTailscale } from "./server-url.ts";
import { inBrowser, serverIsHere } from "./shell.ts";
import { Button, Command, ListRow, RowList, TextInput } from "./ui.tsx";
import { whileVisible } from "./while-visible.ts";

/** The port of a server in a container, on its own machine. */
const CONTAINERS_PORT = 4180;

/** The server's port on this PC. */
const portOf = (pairing: Pairing) => Number(new URL(pairing.server_url).port || 80);

/**
 * What Tailscale has on this PC. An address there that isn't `known` yet is saved once the server
 * answers at it: the first time, it takes Tailscale a while to get its certificate.
 */
async function lookFor(
  pairing: Pairing,
  known: string | null,
  signal: AbortSignal,
): Promise<{ here: Tailscale | null; saved?: string | null }> {
  if (!serverIsHere(pairing.server_url)) {
    // It's served on another machine, so here is only whether there's Tailscale at all.
    return { here: await tailscaleHere(CONTAINERS_PORT).catch(() => null) };
  }
  const here = await tailscaleHere(portOf(pairing)).catch(() => null);
  if (!here?.address || here.address === known || signal.aborted) return { here };
  try {
    await listDevices({ ...pairing, server_url: here.address });
    if (signal.aborted) return { here };
    return { here, saved: (await setTailscale(pairing, here.address)).url };
  } catch {
    return { here };
  }
}

/** `on`: this PC may manage the server. */
export function useAwayFromHome(pairing: Pairing, on = true) {
  /** The address that phones are told, null for none. Undefined until the server says. */
  const [address, setAddress] = useState<string | null>();
  const [here, setHere] = useState<Tailscale | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!on) return;
    let left = false;
    getHomeNetwork(pairing).then(
      // A server before 1.2 has no such thing.
      (r) => !left && setAddress(r.tailscale_url),
      () => {},
    );
    return () => {
      left = true;
    };
  }, [pairing, on]);

  useEffect(() => {
    if (!open) return;
    return whileVisible(async (signal) => {
      const found = await lookFor(pairing, null, signal);
      if (signal.aborted) return;
      setHere(found.here);
      if (!found.saved) return;
      setAddress(found.saved);
      setOpen(false);
      setError(null);
    });
  }, [pairing, open]);

  // The PC may have another name in Tailscale by now.
  useEffect(() => {
    if (!address) return;
    const stop = new AbortController();
    void lookFor(pairing, address, stop.signal).then(({ saved }) => {
      if (saved && !stop.signal.aborted) setAddress(saved);
    });
    return () => stop.abort();
  }, [pairing, address]);

  const turnOff = () =>
    setTailscale(pairing, null).then(
      ({ url }) => {
        setAddress(url);
        setError(null);
      },
      () => setError("Couldn't turn it off"),
    );
  /** For a server on another machine. Resolves to what's wrong, or null. */
  const enter = async (typed: string): Promise<string | null> => {
    const url = normalizeServerUrl(typed);
    if (!url?.startsWith("https://")) return "Check the address";
    try {
      if (!(await serverAnswersAt(url))) return "Your server doesn't answer at that address";
      setAddress((await setTailscale(pairing, url)).url);
      setOpen(false);
      setError(null);
      return null;
    } catch (err) {
      return err instanceof ApiError && err.status !== 0
        ? "Couldn't save the address"
        : "Can't reach the server";
    }
  };
  return {
    address,
    here,
    open,
    error,
    /** The server is this PC. */
    onThisPc: serverIsHere(pairing.server_url),
    port: portOf(pairing),
    start: () => setOpen(true),
    enter,
    turnOff,
  };
}

/** `size` is the buttons'. `later`: it's part of the setup, and says where to find it after that. */
export function AwayFromHome({
  away,
  size,
  later = false,
}: {
  away: ReturnType<typeof useAwayFromHome>;
  size: "md" | "touch";
  later?: boolean;
}) {
  if (away.address === undefined) return null;
  const devices = away.onThisPc ? "Phones" : "Your devices";
  if (away.address !== null) {
    return (
      <RowList>
        <ListRow
          roomy
          label={`${devices} also sync away from home`}
          detail={`Each one finds out at its next sync at home.${
            viaTailscale(away.address) ? " It needs Tailscale turned on." : ""
          }`}
          below={away.error && <p className="error">{away.error}</p>}
        >
          <Button kind="quiet" size={size} onClick={() => void away.turnOff()}>
            Turn off
          </Button>
        </ListRow>
      </RowList>
    );
  }
  if (away.open) {
    return away.onThisPc ? (
      <StepsHere away={away} size={size} />
    ) : (
      <StepsElsewhere away={away} size={size} />
    );
  }
  return (
    <RowList>
      <ListRow
        roomy
        label="Sync away from home too"
        detail={
          later
            ? "This takes Tailscale, a free app. It's also in Settings > Devices."
            : `This takes Tailscale, a free app. Without it, ${devices.toLowerCase()} only sync at home.`
        }
      >
        <Button kind="secondary" size={size} onClick={away.start}>
          Set up
        </Button>
      </ListRow>
    </RowList>
  );
}

/** The button that opened it is gone: the keyboard goes on from here. */
const showIt = (el: HTMLElement | null) => {
  el?.focus({ preventScroll: true });
  el?.scrollIntoView({ block: "nearest" });
};

type StepsProps = { away: ReturnType<typeof useAwayFromHome>; size: "md" | "touch" };

function StepsHere({ away: { here, port }, size }: StepsProps) {
  // Tailscale serves something else at the usual address already: this goes beside it.
  const at = here && here.https_port !== 443 ? ` --https=${here.https_port}` : "";
  const command = `tailscale serve --bg${at} ${port}`;
  return (
    <div ref={showIt} tabIndex={-1} className="card phone-away appear">
      <h3 className="phone-away-title">Sync away from home too</h3>
      <div className="phone-steps">
        <ol>
          <InstallTailscale on="this PC and the phone" both here={here} size={size} />
          <li>
            Open Terminal on this PC, paste this and press Enter.
            <Command text={command} size={size} />
            <p className="hint">
              If it shows a link, open it and allow HTTPS. That makes this PC's name in Tailscale
              public. You can change it there first.
            </p>
          </li>
          <li>
            On the phone, keep Tailscale turned on.
            <p className="hint">{ONE_VPN}</p>
          </li>
        </ol>
        <p className="hint" role="status">
          Waiting for Tailscale
        </p>
      </div>
    </div>
  );
}

function StepsElsewhere({ away: { here, enter }, size }: StepsProps) {
  const [address, setAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    const problem = await enter(address);
    setBusy(false);
    setError(problem);
  };
  return (
    <div ref={showIt} tabIndex={-1} className="card phone-away appear">
      <h3 className="phone-away-title">Sync away from home too</h3>
      <div className="phone-steps">
        <ol>
          <InstallTailscale
            on={`the server, this ${inBrowser ? "computer" : "PC"} and the phone`}
            here={here}
            size={size}
          >
            <p className="hint">Keep it turned on. {ONE_VPN}</p>
          </InstallTailscale>
          <li>
            On the server, run this. It shows an address.
            <Command text={`tailscale serve --bg ${CONTAINERS_PORT}`} size={size} />
            <p className="hint">
              If it shows a link first, open it and allow HTTPS. That makes the server's name in
              Tailscale public. You can change it there first.
            </p>
          </li>
          <li>
            Enter the address here.
            <form className="phone-step-row away-address" onSubmit={(e) => void save(e)}>
              <TextInput
                touch={size === "touch"}
                aria-label="Address"
                value={address}
                onChange={(e) => {
                  setAddress(e.target.value);
                  setError(null);
                }}
                placeholder="home-server.tailnet.ts.net"
                spellCheck={false}
              />
              <Button type="submit" kind="secondary" size={size} disabled={busy || !address.trim()}>
                {busy ? "Checking…" : "Save"}
              </Button>
            </form>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
          </li>
        </ol>
        <p className="hint">
          Your own domain works too, if it leads to port {CONTAINERS_PORT} over HTTPS.
        </p>
      </div>
    </div>
  );
}

const ONE_VPN = "Android runs one VPN at a time, so it replaces any other.";

function InstallTailscale({
  on,
  both = false,
  here,
  size,
  children,
}: {
  on: string;
  /** There are two of them. */
  both?: boolean;
  here: Tailscale | null;
  size: "md" | "touch";
  children?: ReactNode;
}) {
  const [failed, setFailed] = useState(false);
  const download = () =>
    getTailscale().then(
      () => setFailed(false),
      () => setFailed(true),
    );
  return (
    <li>
      <div className="phone-step-row">
        <span>
          Install Tailscale on {on}, with the same account{both && " on both"}.
        </span>
        {here?.installed === false && (
          <Button kind="secondary" size={size} onClick={() => void download()}>
            Get Tailscale
          </Button>
        )}
      </div>
      {children}
      {failed && <p className="error">Couldn't open the browser</p>}
    </li>
  );
}
