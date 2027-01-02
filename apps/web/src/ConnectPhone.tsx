// Connecting a phone: a code for the phone's camera, which opens a page on the server to install the
// app from and connect it. The setup's last page and Settings show the same.
import type { PhoneLink } from "@cairn/shared";
import { useEffect, useState } from "react";
import { ApiError, createPhoneLink, listDevices } from "./api.ts";
import { openNetworkSettings, phoneNetwork } from "./desktop.ts";
import type { Pairing } from "./pairing.ts";
import { qrPath } from "./qr.ts";
import { firewallHint } from "./server-url.ts";
import { serverIsHere } from "./shell.ts";
import { Button, ListRow, RowList } from "./ui.tsx";
import { whileVisible } from "./while-visible.ts";

type State =
  /** Finding out whether a phone could get here. */
  | { at: "checking" }
  | { at: "public" }
  | { at: "no_network" }
  | { at: "making" }
  /** `before`: the devices there were already. */
  | { at: "waiting"; link: PhoneLink; before: Set<string> }
  | { at: "connected"; name: string }
  | { at: "expired" }
  | { at: "failed"; text: string };

const CHECKING: State = { at: "checking" };
/** Why there's no link. */
function failure(err: unknown): State {
  const code = err instanceof ApiError ? err.code : null;
  if (code === "no_network") return { at: "no_network" };
  const text =
    code === "port_taken"
      ? "Another program is using Cairn's port"
      : code === "unreachable"
        ? "Can't reach the server"
        : "Couldn't make a code";
  return { at: "failed", text };
}

/**
 * Makes the link once a phone could get here, so nothing opens on a public network, and waits for
 * the phone. The page closes by itself after 10 minutes, so a new link is only made when asked for.
 */
export function usePhoneLink(pairing: Pairing, onConnected?: () => void) {
  const [state, setState] = useState<State>(CHECKING);
  const { at } = state;
  const opening = at === "checking" || at === "public" || at === "no_network" || at === "making";
  const waiting = at === "waiting" ? state : null;
  const onThisPc = serverIsHere(pairing.server_url);

  useEffect(() => {
    if (!opening) return;
    return whileVisible(async (signal) => {
      // If Windows doesn't say, it's worth trying. This PC's network isn't the server's elsewhere.
      const network = onThisPc
        ? await phoneNetwork().catch(() => "private" as const)
        : ("private" as const);
      if (signal.aborted) return;
      if (network !== "private") {
        setState({ at: network === "public" ? "public" : "no_network" });
        return;
      }
      // The server may still say there's no network: that stays on screen while it's asked again.
      setState((s) => (s.at === "no_network" ? s : { at: "making" }));
      try {
        const { devices } = await listDevices(pairing);
        if (signal.aborted) return;
        const link = await createPhoneLink(pairing);
        if (signal.aborted) return;
        setState({ at: "waiting", link, before: new Set(devices.map((d) => d.id)) });
      } catch (err) {
        if (!signal.aborted) setState(failure(err));
      }
    });
  }, [opening, pairing, onThisPc]);

  useEffect(() => {
    if (!waiting) return;
    return whileVisible(async (signal) => {
      const devices = await listDevices(pairing).then(
        (r) => r.devices,
        () => [],
      );
      if (signal.aborted) return;
      const phone = devices.find((d) => d.kind === "phone" && !waiting.before.has(d.id));
      if (phone) {
        setState({ at: "connected", name: phone.name });
        onConnected?.();
        // After the look, so a phone that connected at the last moment isn't missed.
      } else if (Date.now() >= Date.parse(waiting.link.expires_at)) {
        setState({ at: "expired" });
      }
    });
  }, [waiting, pairing, onConnected]);

  return { state, onThisPc, again: () => setState(CHECKING) };
}

/** `size` is the buttons'. With `onDone`, there's a button to close it once a phone connected. */
export function ConnectPhone({
  phone: { state, onThisPc, again },
  size,
  onDone,
}: {
  phone: ReturnType<typeof usePhoneLink>;
  size: "md" | "touch";
  onDone?: () => void;
}) {
  return (
    <div className="connect-phone" aria-live="polite">
      {(state.at === "making" || state.at === "waiting") && (
        <Steps url={state.at === "waiting" ? state.link.url : null} onThisPc={onThisPc} />
      )}
      {state.at === "public" && <PublicNetwork size={size} />}
      {state.at === "no_network" && (
        <RowList>
          <ListRow
            roomy
            label={onThisPc ? "This PC isn't on a network" : "Your server isn't on a home network"}
            detail="Connect it to your home Wi-Fi or router."
          />
        </RowList>
      )}
      {(state.at === "failed" || state.at === "expired") && (
        <RowList>
          <ListRow roomy label={state.at === "failed" ? state.text : "This code has expired"}>
            <Button kind="secondary" size={size} onClick={again}>
              {state.at === "failed" ? "Try again" : "New code"}
            </Button>
          </ListRow>
        </RowList>
      )}
      {state.at === "connected" && (
        <RowList>
          <ListRow roomy label="Connected" detail={state.name}>
            {onDone && (
              <Button kind="secondary" size={size} onClick={onDone}>
                Done
              </Button>
            )}
          </ListRow>
        </RowList>
      )}
    </div>
  );
}

function PublicNetwork({ size }: { size: "md" | "touch" }) {
  const [failed, setFailed] = useState(false);
  const open = () =>
    openNetworkSettings().then(
      () => setFailed(false),
      () => setFailed(true),
    );
  return (
    <RowList>
      <ListRow
        roomy
        label="Phones can't reach this PC"
        detail="Windows treats this network as public. If it's your home network, choose Private network."
        below={failed && <p className="error">Couldn't open Windows' settings</p>}
      >
        <Button kind="secondary" size={size} onClick={() => void open()}>
          Open settings
        </Button>
      </ListRow>
    </RowList>
  );
}

/** `url` is null while it's made: its place is there already. It's never shown as text. */
function Steps({ url, onThisPc }: { url: string | null; onThisPc: boolean }) {
  return (
    <>
      <div className="card phone-link">
        {url === null ? <span className="phone-code" /> : <PhoneCode url={url} />}
        <div className="phone-steps">
          <ol>
            <li>Scan this with the phone's camera.</li>
            <li>
              Install Cairn from the page that opens.
              <p className="hint">
                You'll see warnings, because it isn't from the Play Store. The page says what to
                choose.
              </p>
            </li>
            <li>Go back to that page and tap Connect.</li>
          </ol>
          <p className="hint">{url === null ? "Making a code…" : "Waiting for the phone"}</p>
        </div>
      </div>
      <div className="card phone-help">
        <p>The page doesn't open?</p>
        <ul>
          <li>
            The phone has to be on {onThisPc ? "the same Wi-Fi as this PC" : "your home Wi-Fi"}.
          </li>
          {!onThisPc && <li>{firewallHint(url)}</li>}
          <li>If a VPN is on, allow local network (LAN) access in its settings.</li>
        </ul>
      </div>
    </>
  );
}

function PhoneCode({ url }: { url: string }) {
  const { size, path } = qrPath(url);
  return (
    <svg
      className="phone-code"
      role="img"
      aria-label="Code to scan with the phone's camera"
      viewBox={`0 0 ${size} ${size}`}
    >
      <path d={path} />
    </svg>
  );
}
