import { z } from "zod";
import { ClientId } from "./checkins.ts";
import { Timestamp } from "./common.ts";
import { BasicInput, Settings } from "./schedule.ts";

/** What a server can have on top of the basics. Apps hide what isn't set up. */
export const Extras = z
  .object({
    /** A Google Calendar is connected: there can be events. One whose sign-in expired counts too. */
    calendar: z.boolean(),
    /** Recordings become text: the journal and spoken notes. */
    voice: z.boolean(),
    /** Journal entries get key points. */
    key_points: z.boolean(),
    /** Claude reads what's captured. */
    unpack: z.boolean(),
  })
  .meta({ id: "Extras" });
export type Extras = z.infer<typeof Extras>;

/** The Android app this server has, for phones to install and update from. */
export const PhoneApp = z
  .object({
    /** Android's own number for it: a phone with a lower one can update. */
    version_code: z.number().int().positive(),
    /** Cairn's version, e.g. `1.0.0`. */
    version: z.string(),
    /** In bytes. */
    size: z.number().int().positive(),
  })
  .meta({ id: "PhoneApp" });
export type PhoneApp = z.infer<typeof PhoneApp>;

export const ServerInfo = z
  .object({
    /** The name of the computer it runs on, e.g. `DESKTOP-7Q2K`. */
    name: z.string(),
    /** Cairn's version, e.g. `1.0.0`. */
    version: z.string(),
    /** False on a new server until its first questions are answered (POST /api/setup). */
    set_up: z.boolean(),
    extras: Extras,
    /**
     * Google Calendar can be connected here, whether or not one is. Missing from servers before
     * 1.1, where `extras.calendar` said this: without it, go by that.
     */
    calendar_available: z.boolean().optional(),
    /** Voice can be downloaded here, or was (GET /api/extras). Missing from servers before 1.3. */
    voice_available: z.boolean().optional(),
    /** The same for key points. */
    key_points_available: z.boolean().optional(),
    /**
     * The device that asks may add phones, and set the address for away from home and the Google
     * client: any desktop app or browser, but no phone. A server up to 1.7.0 that isn't in a container
     * says it only to the desktop app on its own PC. Missing from servers before 1.6: the same. Backups
     * are set up on the server's own PC, or for one in a container on any PC.
     */
    can_manage: z.boolean().optional(),
    /**
     * It runs in a container, which someone updates by hand: no installer does. Missing from servers
     * before 1.7.
     */
    in_container: z.boolean().optional(),
    phone_app: PhoneApp.nullable(),
  })
  .meta({ id: "ServerInfo" });
export type ServerInfo = z.infer<typeof ServerInfo>;

/** The answers to a new server's first questions, saved together. */
export const SetupRequest = z
  .object({
    timezone: Settings.shape.timezone,
    day_boundary_hour: Settings.shape.day_boundary_hour,
    checkin_times: Settings.shape.checkin_times,
    checkins_on: Settings.shape.checkins_on,
    /** The basics that were chosen, in order. Each can be done at any time of the day. */
    basics: z.array(z.object({ id: ClientId, label: BasicInput.shape.label })).max(50),
  })
  .meta({ id: "SetupRequest" });
export type SetupRequest = z.infer<typeof SetupRequest>;

/** Where backups go on a server in a container. */
export const OnlyFolder = z
  .object({
    /** For PUT /api/backups. */
    folder: z.string(),
    /** What it's called outside of the container, e.g. `./backups`. */
    name: z.string(),
    /** On the same drive as the data, as far as the server can tell. */
    same_drive: z.boolean(),
  })
  .meta({ id: "OnlyFolder" });
export type OnlyFolder = z.infer<typeof OnlyFolder>;

/**
 * Opens the backups, and is needed when the PC is gone. The app makes it and shows it before it's
 * sent: six groups of four, without characters that are easy to misread (0 O 1 I L U).
 */
export const RecoveryKey = z
  .string()
  .regex(/^[2-9A-HJKMNP-TV-Z]{4}(-[2-9A-HJKMNP-TV-Z]{4}){5}$/)
  .meta({ id: "RecoveryKey" });
export type RecoveryKey = z.infer<typeof RecoveryKey>;

export const Backups = z
  .object({
    /** `fixed` is set up on the server itself: apps can't change it, and don't know its key. */
    state: z.enum(["off", "on", "fixed"]),
    /** Where they go. */
    folder: z.string().nullable(),
    /** One is being made right now. */
    running: z.boolean(),
    /** The last one that worked. */
    last_at: Timestamp.nullable(),
    /** The last time one was opened with the key and the database in it was fine. */
    checked_at: Timestamp.nullable(),
    /** While they're off: whether an alert mentions it, a week after the server was set up. */
    remind: z.boolean(),
    /**
     * The only folder they can go to, on a server where that's chosen outside of Cairn: in a
     * container. Null, or missing from servers before 1.6: any folder on the server's PC.
     */
    only_folder: OnlyFolder.nullable().optional(),
  })
  .meta({ id: "Backups" });
export type Backups = z.infer<typeof Backups>;

/** Sets backups up, or moves them to another folder with the key they have. */
export const BackupsInput = z
  .object({
    /** An existing folder on the server's PC, which the server may write to; or its `only_folder`. */
    folder: z.string().min(1).max(400),
    /** Only the first time. */
    key: RecoveryKey.optional(),
  })
  .meta({ id: "BackupsInput" });
export type BackupsInput = z.infer<typeof BackupsInput>;

export const BackupsChanges = z.object({ remind: z.boolean() }).meta({ id: "BackupsChanges" });
export type BackupsChanges = z.infer<typeof BackupsChanges>;

export const RecoveryKeyResponse = z
  .object({ key: RecoveryKey })
  .meta({ id: "RecoveryKeyResponse" });
export type RecoveryKeyResponse = z.infer<typeof RecoveryKeyResponse>;

/** What a phone's camera reads to install the app from this server and connect it. */
export const PhoneLink = z
  .object({
    /**
     * A page on the server, at its home network address. The pairing code and the certificate's hash
     * are in the part after `#`, which a browser doesn't send.
     */
    url: z.string(),
    /**
     * The same to type, on another PC: this server's address on the home network. Missing from
     * servers before 1.6, as is the next one.
     */
    address: z.string().optional(),
    /** The code, which also says which certificate is the server's (PairingCode). */
    code: z.string().optional(),
    /** When the page closes and the code stops working. */
    expires_at: Timestamp,
  })
  .meta({ id: "PhoneLink" });
export type PhoneLink = z.infer<typeof PhoneLink>;

/** Something that leaves the server, or could: only what this server has. */
export const Leaves = z
  .object({
    id: z.enum(["google_calendar", "claude", "tailscale", "offsite_backup"]),
    on: z.boolean(),
  })
  .meta({ id: "Leaves" });
export type Leaves = z.infer<typeof Leaves>;

/** For the Server page: what the computer is doing with the data. */
export const ServerStatus = z
  .object({
    /** Phones can sync over the home network. */
    home_network: z.boolean(),
    /** Whether the drive with the data is encrypted. Null when Windows doesn't say. */
    disk_encrypted: z.boolean().nullable(),
    backups: Backups,
    leaves: z.array(Leaves),
  })
  .meta({ id: "ServerStatus" });
export type ServerStatus = z.infer<typeof ServerStatus>;
