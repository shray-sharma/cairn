import { z } from "zod";
import { Timestamp } from "./common.ts";

export const DeviceKind = z.enum(["desktop", "phone"]).meta({ id: "DeviceKind" });
export type DeviceKind = z.infer<typeof DeviceKind>;

export const PairRequest = z
  .object({
    /**
     * The code from Settings, or from `cairn pair-code`. Case, spaces and dashes are ignored. Of one
     * with three groups the first two are enough: the last is for the app (PairingCode).
     */
    code: z.string().min(1).max(32),
    name: z.string().trim().min(1).max(64),
    kind: DeviceKind,
  })
  .meta({ id: "PairRequest" });
export type PairRequest = z.infer<typeof PairRequest>;

export const PairResponse = z
  .object({
    device_id: z.string(),
    /** Bearer token. Shown once; the server stores only its hash. */
    token: z.string(),
  })
  .meta({ id: "PairResponse" });
export type PairResponse = z.infer<typeof PairResponse>;

/** A browser that opens Cairn's pages on the server. It counts as a PC. */
export const BrowserRequest = z
  .object({ code: PairRequest.shape.code, name: PairRequest.shape.name })
  .meta({ id: "BrowserRequest" });
export type BrowserRequest = z.infer<typeof BrowserRequest>;

/** Its token isn't here: that's in a cookie, which the page can't read. */
export const BrowserResponse = z.object({ device_id: z.string() }).meta({ id: "BrowserResponse" });
export type BrowserResponse = z.infer<typeof BrowserResponse>;

export const Device = z
  .object({
    id: z.string(),
    name: z.string(),
    kind: DeviceKind,
    created_at: Timestamp,
    last_active_at: Timestamp.nullable(),
  })
  .meta({ id: "Device" });
export type Device = z.infer<typeof Device>;

/** The devices that can connect, newest first. */
export const DevicesResponse = z
  .object({ devices: z.array(Device) })
  .meta({ id: "DevicesResponse" });
export type DevicesResponse = z.infer<typeof DevicesResponse>;

export const DeviceParams = z.object({ id: z.string().min(1).max(64) });

/**
 * Typed on a new device to connect it: works once, for 10 minutes. `K7QM-3XRD`, or with a third
 * group if the server is on the home network. An app there gets a certificate that the server signed
 * itself, and that group says whether it's the right one: the app works it out from the first two and
 * the certificate it's shown, and sends the code only if it's the same.
 */
export const PairingCode = z
  .object({ code: z.string(), expires_at: Timestamp })
  .meta({ id: "PairingCode" });
export type PairingCode = z.infer<typeof PairingCode>;
