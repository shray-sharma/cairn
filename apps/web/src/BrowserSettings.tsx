// Settings > This browser (SPEC 4.18): what the desktop app's own page is on a PC.
import { setNotifications, useNotifications } from "./browser/notifications.ts";
import { SettingsGroup, SettingsRow, SwitchRow } from "./settings-ui.tsx";
import { CopyButton } from "./ui.tsx";

const SHORTCUTS = [
  ["capture", "Capture"],
  ["glance", "Glance"],
] as const;

export function BrowserSettings() {
  const notifications = useNotifications();
  const blocked = notifications === "blocked";
  return (
    <>
      <SettingsGroup title="Notifications">
        <SwitchRow
          label="Check-ins"
          detail={
            blocked
              ? "Your browser blocks them. Allow notifications for this address in its settings."
              : "While Cairn is open in a tab. Otherwise only your phone asks."
          }
          checked={notifications === "on"}
          disabled={blocked}
          onChange={(on) => void setNotifications(on)}
        />
      </SettingsGroup>
      <SettingsGroup
        title="Shortcuts"
        note="In your system's keyboard settings, make a shortcut that opens one of these."
      >
        {SHORTCUTS.map(([page, label]) => {
          const url = `${location.origin}/#${page}`;
          return (
            <SettingsRow key={page} label={label} detail={url}>
              <CopyButton text={url} ariaLabel={`Copy ${label}'s address`} />
            </SettingsRow>
          );
        })}
      </SettingsGroup>
    </>
  );
}
