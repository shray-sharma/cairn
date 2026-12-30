import { z } from "zod";
import { Timestamp } from "./common.ts";

/** A Google calendar the account can see. Only selected ones are synced. */
export const CalendarSource = z
  .object({
    id: z.string(),
    name: z.string(),
    primary: z.boolean(),
    /** Shared as free/busy only: its events show as "Busy". */
    busy_only: z.boolean(),
    /** Events can be added here from Cairn (owner or writer access). */
    writable: z.boolean(),
    selected: z.boolean(),
    /** Hide work hides its events. Until that's chosen, the busy-only ones are for work. */
    work: z.boolean(),
  })
  .meta({ id: "CalendarSource" });
export type CalendarSource = z.infer<typeof CalendarSource>;

export const CalendarStatus = z
  .object({
    /** The server has a Google OAuth client, so a calendar can be connected. */
    configured: z.boolean(),
    /** That client was entered in Settings, so it can be changed there. */
    client_entered: z.boolean().optional(),
    connected: z.boolean(),
    /** Google refused the stored sign-in; Connect again to fix. */
    needs_reauth: z.boolean(),
    /**
     * Why the last sign-in changed nothing, for 10 minutes or until the next one starts.
     * `missing_permission`: Google lets people allow only one of the two, and Cairn needs both.
     */
    sign_in_problem: z.enum(["cancelled", "missing_permission", "failed"]).optional(),
    last_synced_at: Timestamp.nullable(),
    calendars: z.array(CalendarSource),
  })
  .meta({ id: "CalendarStatus" });
export type CalendarStatus = z.infer<typeof CalendarStatus>;

/** A Google OAuth client ("Desktop app") for a server that came without one. */
export const CalendarClient = z
  .object({
    client_id: z
      .string()
      .trim()
      .max(200)
      .regex(/^[\w.-]+\.apps\.googleusercontent\.com$/),
    client_secret: z.string().trim().min(1).max(200),
  })
  .meta({ id: "CalendarClient" });
export type CalendarClient = z.infer<typeof CalendarClient>;

export const CalendarConnectQuery = z.object({
  /** Where the app on this PC waits for Google's answer. Without it, the server itself does. */
  port: z.coerce.number().int().min(1024).max(65535).optional(),
});

export const CalendarConnectResponse = z
  .object({
    /** Open in the browser on the machine that waits: Google redirects back to 127.0.0.1. */
    auth_url: z.url(),
  })
  .meta({ id: "CalendarConnectResponse" });

export const CalendarParams = z.object({ id: z.string().min(1).max(256) });

/** What changes about one calendar. */
export const CalendarChanges = z
  .object({ selected: z.boolean(), work: z.boolean() })
  .partial()
  .meta({ id: "CalendarChanges" });
export type CalendarChanges = z.infer<typeof CalendarChanges>;

export const CalendarSelection = z
  .object({ calendar_ids: z.array(z.string().min(1).max(256)).max(100) })
  .meta({ id: "CalendarSelection" });
export type CalendarSelection = z.infer<typeof CalendarSelection>;
