import { CAIRN_REFUSED, type Alert } from "@cairn/shared";
import { viaTailscale } from "./server-url.ts";
import type { SettingsLink } from "./SettingsLink.tsx";

/**
 * What an alert says on the desktop: the server's message, plus where to look when the fix isn't
 * on this PC. The phone shows the message alone, so one that says to go to Settings on the PC is
 * put in other words here, next to its button (`alertFix`).
 */
export function alertText(alert: Alert, serverUrl: string): string {
  if (alert.id === "backup_not_configured") return "Backups aren't set up.";
  if (alert.cause === CAIRN_REFUSED) return alert.message;
  if (alert.id === "calendar_reauth") return "Google sign-in expired.";
  if (alert.id === "phone_not_synced" && viaTailscale(serverUrl)) {
    return `${alert.message} Check Tailscale on the phone.`;
  }
  // The copy runs under the owner's account and fails when Drive is signed out or not running.
  if (alert.id === "offsite_failed" || alert.id === "offsite_stale") {
    return `${alert.message} Check that Google Drive is running and signed in.`;
  }
  return alert.message;
}

/** Where in Settings it's fixed or explained, for the ones that are. */
export function alertFix({ id, cause }: Alert): SettingsLink | null {
  // Google refuses Cairn itself, so connecting again doesn't help.
  if (cause === CAIRN_REFUSED) return null;
  switch (id) {
    case "backup_not_configured":
      return { page: "server", label: "Set up" };
    case "backup_failed":
    case "backup_stale":
      return { page: "server", label: "Open" };
    case "calendar_reauth":
      return { page: "calendar", label: "Reconnect" };
    default:
      return null;
  }
}
