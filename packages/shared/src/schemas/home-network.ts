import { z } from "zod";

/**
 * The server's address that works anywhere: its own in Tailscale, `https://pc-name.tailnet.ts.net`, or
 * one of a domain that leads to it. Never a number: its certificate has to be one that devices accept.
 */
export const TailscaleUrl = z
  .string()
  .max(300)
  .regex(/^https:\/\/([a-z0-9-]+\.)+[a-z][a-z0-9-]*(:\d{1,5})?$/);

export const TailscaleAddress = z
  .object({
    /** Null: phones only sync at home. */
    url: TailscaleUrl.nullable(),
  })
  .meta({ id: "TailscaleAddress" });
export type TailscaleAddress = z.infer<typeof TailscaleAddress>;

/**
 * Where a paired device finds the server on the home network, without Tailscale (SPEC §6).
 * No addresses and no certificate when the server doesn't listen there.
 */
export const HomeNetworkResponse = z
  .object({
    /** Base URLs to try, one per network the server's machine is on. */
    urls: z.array(z.string()),
    /**
     * SHA-256 of the server's certificate (DER), in hex. The server signs it itself, so a device
     * accepts this one certificate and no other.
     */
    certificate_sha256: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
    /**
     * And away from home, if that was set up. A phone that was connected at home
     * gets it here. Servers before 1.2 don't have this.
     */
    tailscale_url: TailscaleUrl.nullable().optional(),
  })
  .meta({ id: "HomeNetworkResponse" });
export type HomeNetworkResponse = z.infer<typeof HomeNetworkResponse>;
