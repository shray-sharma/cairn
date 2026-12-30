import { useCallback, useState } from "react";
import type { Alert } from "@cairn/shared";
import { alertFix, alertText } from "./alert-text.ts";
import { getAlerts } from "./api.ts";
import { useRefresh } from "./hooks.ts";
import type { Pairing } from "./pairing.ts";
import { SettingsButton } from "./SettingsLink.tsx";

/**
 * The server's self-checks (SPEC §6) at the top of the main window, one quiet line each, for as
 * long as they last, with a button for the ones fixed in Settings. Offline, the last list stays.
 */
export function Alerts({ pairing }: { pairing: Pairing }) {
  const [alerts, setAlerts] = useState<Alert[]>([]);
  const load = useCallback(() => {
    getAlerts(pairing)
      .then((r) => setAlerts(r.alerts))
      .catch(() => undefined);
  }, [pairing]);
  useRefresh(load);
  return <AlertList alerts={alerts} serverUrl={pairing.server_url} />;
}

export function AlertList({ alerts, serverUrl }: { alerts: Alert[]; serverUrl: string }) {
  if (alerts.length === 0) return null;
  return (
    <ul className="alerts">
      {alerts.map((a) => {
        const fix = alertFix(a);
        return (
          <li key={a.id}>
            <span className="alert-text">{alertText(a, serverUrl)}</span>
            {fix && <SettingsButton to={fix} kind="quiet" />}
          </li>
        );
      })}
    </ul>
  );
}
