import { z } from "zod";
import { Timestamp } from "./common.ts";

/**
 * Closed: apps up to 1.0.2 refuse the whole list if they don't know an id in it. A new kind of
 * alert goes out under the id that's closest, with a `cause` that newer apps go by.
 */
export const AlertId = z
  .enum([
    "backup_not_configured",
    "backup_failed",
    "backup_stale",
    "phone_not_synced",
    "calendar_reauth",
    "offsite_missing",
    "offsite_failed",
    "offsite_stale",
  ])
  .meta({ id: "AlertId" });

/** The `cause` of a `calendar_reauth` where signing in again doesn't help: Google refuses Cairn. */
export const CAIRN_REFUSED = "cairn_refused";

/** A self-check that needs attention. Clients notify once per `id` + `since`. */
export const Alert = z
  .object({
    id: AlertId,
    /**
     * What it is, more exactly than `id` says. Any word, so that a new one breaks no app: one that
     * doesn't know it shows the message and goes by the id. `cairn_refused`: Google doesn't accept
     * Cairn itself, so nothing on this server fixes it.
     */
    cause: z.string().optional(),
    /** Short, plain text to show as is. */
    message: z.string(),
    since: Timestamp.nullable(),
  })
  .meta({ id: "Alert" });
export type Alert = z.infer<typeof Alert>;

export const AlertsResponse = z.object({ alerts: z.array(Alert) }).meta({ id: "AlertsResponse" });
