import { and, eq, isNull, min } from "drizzle-orm";
import { CAIRN_REFUSED, type Alert } from "@cairn/shared";
import { backupHistory, type OffsiteStatus } from "./backup.ts";
import type { Db } from "./db/client.ts";
import { devices } from "./db/schema.ts";
import { calendarNeedsReauthSince } from "./google.ts";
import { usesTailscale } from "./settings.ts";

const DAY = 24 * 3600_000;

function daysAgo(iso: string, now: Date): number {
  return Math.max(1, Math.floor((now.getTime() - Date.parse(iso)) / DAY));
}

/** The first device was paired over a week ago: by then a new server is in use. */
function pairedAWeekAgo(db: Db, now: Date): boolean {
  const first = db
    .select({ at: min(devices.createdAt) })
    .from(devices)
    .get()?.at;
  return Boolean(first) && now.getTime() - Date.parse(first ?? "") > 7 * DAY;
}

/**
 * Daily self-checks (SPEC §6), computed on request. Clients show each alert once as a
 * notification (keyed by id and `since`) and as a banner while it lasts.
 */
export function computeAlerts(
  db: Db,
  options: {
    /** `remind`: whether to say that they aren't set up. `since`: when this setup began. */
    backups: { configured: boolean; remind: boolean; since: string | null };
    /** The off-site copy's log; undefined where there's none to check (tests, dev). */
    offsite?: () => OffsiteStatus | null;
    /** Since when Google hasn't accepted Cairn itself, with a calendar connected. */
    googleRefusedSince?: string | null;
    now: Date;
  },
): Alert[] {
  const { now, backups } = options;
  const alerts: Alert[] = [];

  if (!backups.configured) {
    if (backups.remind && pairedAWeekAgo(db, now)) {
      alerts.push({
        id: "backup_not_configured",
        message: "Backups aren't set up. That's in Settings on the PC.",
        since: null,
      });
    }
  } else {
    const { lastAttempt, lastSuccessAt } = backupHistory(db, "backup", backups.since);
    const lastCheck = backupHistory(db, "backup_check", backups.since).lastAttempt;
    if (lastAttempt && !lastAttempt.ok) {
      alerts.push({
        id: "backup_failed",
        message: "The last backup failed.",
        since: lastAttempt.at,
      });
    } else if (lastCheck && !lastCheck.ok) {
      alerts.push({
        id: "backup_failed",
        message: "The last backup couldn't be opened.",
        since: lastCheck.at,
      });
    } else if (lastSuccessAt && now.getTime() - Date.parse(lastSuccessAt) > 2 * DAY) {
      const days = daysAgo(lastSuccessAt, now);
      alerts.push({
        id: "backup_stale",
        message: `Last backup was ${days} days ago.`,
        since: lastSuccessAt,
      });
    }
  }

  if (backups.configured && options.offsite) alerts.push(...offsiteAlerts(options.offsite(), now));

  const phones = db
    .select({ lastActiveAt: devices.lastActiveAt })
    .from(devices)
    .where(and(eq(devices.kind, "phone"), isNull(devices.revokedAt)))
    .all();
  const lastSync = phones
    .map((p) => p.lastActiveAt)
    .filter((t): t is string => t !== null)
    .toSorted()
    .at(-1);
  // Without Tailscale the phone only syncs at home, so a day or two away is normal.
  const away = usesTailscale(db, now) ? DAY : 3 * DAY;
  if (lastSync && now.getTime() - Date.parse(lastSync) > away) {
    const days = daysAgo(lastSync, now);
    alerts.push({
      id: "phone_not_synced",
      message:
        days === 1
          ? "The phone hasn't synced in a day."
          : `The phone hasn't synced in ${days} days.`,
      since: lastSync,
    });
  }
  const reauthSince = calendarNeedsReauthSince(db);
  if (reauthSince) {
    alerts.push({
      id: "calendar_reauth",
      message: "Calendar sync needs re-auth. Reconnect in Settings on the PC.",
      since: reauthSince,
    });
  } else if (options.googleRefusedSince) {
    // Not an id of its own: see AlertId. Apps that don't know the cause offer to reconnect, on the
    // PC, which doesn't help but does no harm. The phone shows the message.
    alerts.push({
      id: "calendar_reauth",
      cause: CAIRN_REFUSED,
      message: "Google isn't accepting Cairn. Events aren't up to date.",
      since: options.googleRefusedSince,
    });
  }
  return alerts;
}

/**
 * The Google Drive copy (SPEC §6), run daily by a task under the owner's account. Stale after
 * 3 days: it only runs while the owner is signed in, so a day or two away is normal.
 */
export function offsiteAlerts(status: OffsiteStatus | null, now: Date): Alert[] {
  if (status === null || status.last === null) {
    return [{ id: "offsite_missing", message: "The off-site backup hasn't run.", since: null }];
  }
  if (!status.last.ok) {
    return [
      { id: "offsite_failed", message: "The last off-site backup failed.", since: status.last.at },
    ];
  }
  if (status.lastOkAt && now.getTime() - Date.parse(status.lastOkAt) > 3 * DAY) {
    const days = daysAgo(status.lastOkAt, now);
    return [
      {
        id: "offsite_stale",
        message: `Last off-site backup was ${days} days ago.`,
        since: status.lastOkAt,
      },
    ];
  }
  return [];
}
