// Settings' Devices (SPEC 4.13): the ones that can connect, removing one, and connecting another: a
// phone by its camera, or any device by typing a code.
import type { Device, PhoneLink } from "@cairn/shared";
import { useEffect, useState } from "react";
import { ApiError, createPairingCode, deleteDevice, listDevices } from "./api.ts";
import { AwayFromHome, useAwayFromHome } from "./AwayFromHome.tsx";
import { ConnectPhone, usePhoneLink } from "./ConnectPhone.tsx";
import { useSaved } from "./hooks.ts";
import { useLeaving } from "./motion.tsx";
import type { Pairing } from "./pairing.ts";
import { AddButtonRow, FactRow, SettingsGroup, SettingsRow } from "./settings-ui.tsx";
import { useCanManage } from "./server-info.ts";
import { addressToType, atHome, serverUrlOf } from "./server-url.ts";
import { THIS_PC_FIRST } from "./shell.ts";
import { ageLabel } from "./time-text.ts";
import { Button, CopyButton } from "./ui.tsx";

type Listed = {
  devices: Device[];
  /** When it was asked, for how long ago each was seen. */
  at: number;
};

/** This PC first, then the newest. */
async function load(pairing: Pairing): Promise<Listed> {
  const { devices } = await listDevices(pairing);
  const here = (d: Device) => Number(d.id === pairing.device_id);
  return { devices: devices.toSorted((a, b) => here(b) - here(a)), at: Date.now() };
}

const without = (id: string) => (list: Listed) => ({
  ...list,
  devices: list.devices.filter((d) => d.id !== id),
});

/** `tailscale`: the server has it. A typed code needs an address, and that's the only one it has. */
export function DevicesSettings({ pairing, tailscale }: { pairing: Pairing; tailscale: boolean }) {
  const { value: list, error, change, refresh } = useSaved(pairing, load);
  const leaving = useLeaving();
  const manages = useCanManage(pairing);
  const away = useAwayFromHome(pairing, manages);
  const adding = useNewDevice(pairing, manages, away.address ?? null, list?.devices ?? []);

  if (!list) return error ? <p className="error">{error}</p> : null;

  const remove = (id: string) =>
    leaving.leave(id, () => {
      change(
        without(id),
        async () => {
          await deleteDevice(pairing, id).catch((err: unknown) => {
            // Removed on another device meanwhile.
            if (!(err instanceof ApiError && err.status === 404)) throw err;
          });
          return without(id);
        },
        "Couldn't remove it",
      );
      // Back in sight if that fails.
      leaving.restore(id);
    });

  return (
    <>
      <SettingsGroup title="Devices" error={error ?? (adding.scanning ? null : adding.error)}>
        <ul className="plain-list" aria-label="Devices">
          {list.devices.map((d) => (
            <SettingsRow
              key={d.id}
              as="li"
              className={leaving.leavingClass(d.id)}
              label={d.name}
              detail={d.id === pairing.device_id ? THIS_PC_FIRST : seen(d, list.at)}
            >
              {d.id !== pairing.device_id && <Remove onRemove={() => remove(d.id)} />}
            </SettingsRow>
          ))}
        </ul>
        {!adding.scanning && !adding.typed && (
          <AddButtonRow label="Add a device" onClick={adding.start} />
        )}
      </SettingsGroup>
      {adding.scanning && (
        <ScanWithPhone
          pairing={pairing}
          error={adding.error}
          onConnected={refresh}
          onDone={adding.stop}
          tailscale={tailscale}
          onType={adding.type}
        />
      )}
      {adding.typed && <TypedCode {...adding.typed} />}
      {manages && away.address !== undefined && (
        <SettingsGroup title="Away from home" bare>
          <AwayFromHome away={away} size="md" />
        </SettingsGroup>
      )}
    </>
  );
}

const seen = (d: Device, at: number) =>
  d.last_active_at === null
    ? "Not seen yet"
    : `Seen ${ageLabel((at - Date.parse(d.last_active_at)) / 1000)}`;

/** It can't be undone without a new code, so it asks first. */
function Remove({ onRemove }: { onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <Button kind="quiet" size="sm" onClick={() => setAsking(true)}>
        Remove
      </Button>
    );
  }
  return (
    <span className="row appear">
      <span>Sign it out and remove it?</span>
      <Button kind="secondary" size="sm" onClick={onRemove}>
        Yes
      </Button>
      <Button kind="quiet" size="sm" onClick={() => setAsking(false)}>
        No
      </Button>
    </span>
  );
}

/** What to type on another device. `address` is null if there's none that works there. */
type ToType = { address: string | null; code: string };

/**
 * Connecting another device. On a PC that may manage the server, a code for a phone's camera first
 * (`scanning`). Otherwise, or when that's asked for, one to type on the new device (`typed`), until
 * that's done or its time is up. `away`: the server's address away from home.
 */
function useNewDevice(pairing: Pairing, manages: boolean, away: string | null, devices: Device[]) {
  const [scanning, setScanning] = useState(false);
  /** The code, and the devices there were before it. */
  const [shown, setShown] = useState<(ToType & { expires_at: string; before: string[] }) | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  // It's been used: the new device is in the list.
  if (shown && devices.some((d) => !shown.before.includes(d.id))) setShown(null);

  useEffect(() => {
    if (!shown) return;
    const left = Date.parse(shown.expires_at) - Date.now();
    const timer = setTimeout(() => setShown(null), left);
    return () => clearTimeout(timer);
  }, [shown]);

  const show = (code: ToType & { expires_at: string }) => {
    setShown({ ...code, before: devices.map((d) => d.id) });
    setScanning(false);
    setError(null);
  };
  /** `link`: the code that's shown for the camera, with the address at home. */
  const type = (link?: PhoneLink) => {
    if (link?.address && link.code) {
      show({ address: link.address, code: link.code, expires_at: link.expires_at });
      return;
    }
    void createPairingCode(pairing).then(
      (made) => show({ ...made, address: addressToType(away ?? pairing.server_url) }),
      (err: unknown) => setError(`Couldn't make a code: ${String(err)}`),
    );
  };
  const start = () => {
    if (manages) setScanning(true);
    else type();
  };
  return { scanning, typed: shown, error, start, type, stop: () => setScanning(false) };
}

/** What to type on the new device. */
function TypedCode({ address, code }: ToType) {
  // With the address at home, a phone needs the code for its camera.
  const pcOnly = address !== null && atHome(`https://${address}`);
  return (
    <div className="appear">
      <SettingsGroup
        title={pcOnly ? "Add a PC" : "Add a device"}
        hint={
          pcOnly
            ? `In the installer there, tick “My server is on another machine”. Then enter these in Cairn, or only the code at ${serverUrlOf(address)} in a browser. The code works once, for 10 minutes.`
            : "Enter these in Cairn on the new device. On a PC, first tick “My server is on another machine” in the installer. The code works once, for 10 minutes."
        }
      >
        <FactRow label="Address" value={address ?? "Its Tailscale address"}>
          {address && <CopyButton text={address} ariaLabel="Copy the server's address" />}
        </FactRow>
        <FactRow label="Code" value={<span className="pairing-code">{code}</span>}>
          <CopyButton text={code} ariaLabel="Copy the pairing code" />
        </FactRow>
      </SettingsGroup>
    </div>
  );
}

/**
 * `onType` shows a code to type instead; `error` is why there's none. A server from before 1.6 has
 * no address at home to type, only one in Tailscale.
 */
function ScanWithPhone({
  pairing,
  error,
  onConnected,
  onDone,
  tailscale,
  onType,
}: {
  pairing: Pairing;
  error: string | null;
  onConnected: () => void;
  onDone: () => void;
  tailscale: boolean;
  onType: (link: PhoneLink) => void;
}) {
  const phone = usePhoneLink(pairing, onConnected);
  const link = phone.state.at === "waiting" ? phone.state.link : null;
  const forPc = Boolean(link?.address && link.code);
  return (
    <div className="appear">
      <SettingsGroup title="Add a device" error={error} bare>
        <ConnectPhone phone={phone} size="md" onDone={onDone} />
        {link && (forPc || tailscale) && (
          <Button kind="quiet" className="connect-type" onClick={() => onType(link)}>
            {forPc ? "Connect a PC instead" : "Type a code instead"}
          </Button>
        )}
      </SettingsGroup>
    </div>
  );
}
