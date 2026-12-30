import type { HonoRequest } from "hono";
import type { HttpBindings } from "@hono/node-server";

const LOOPBACK = /^(::ffff:)?127\.\d+\.\d+\.\d+$|^::1$/i;
const LOOPBACK_HOST = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/i;

/**
 * Whether a request was made on the server's own PC, straight to its local port. `tailscale serve`
 * also connects from this PC, for someone elsewhere, but says so in its headers; the home network's
 * port is the one with TLS.
 */
export function isDirect(c: { env: Partial<HttpBindings> | undefined; req: HonoRequest }): boolean {
  const socket = c.env?.incoming?.socket;
  if (!socket || "encrypted" in socket || !LOOPBACK.test(socket.remoteAddress ?? "")) return false;
  if (!LOOPBACK_HOST.test(new URL(c.req.url).hostname)) return false;
  return !Object.keys(c.req.header()).some(
    (name) => /^(x-forwarded-|tailscale-)/i.test(name) || /^(forwarded|x-real-ip|via)$/i.test(name),
  );
}
