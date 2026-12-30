/**
 * Turns what the user typed into a server base URL: adds https:// when no scheme is given,
 * drops any path and trailing slash. Returns null if it isn't a usable http(s) URL.
 */
export function normalizeServerUrl(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  // Chromium takes "two words" for a name.
  if (!url.hostname || url.hostname.includes("%")) return null;
  return url.origin;
}

/** The server's port on the home network, unless its address says another. */
const HOME_PORT = 4182;

/** 192.168.1.50 and the like: only on the same network, with a certificate of the server's own. */
export function atHome(serverUrl: string): boolean {
  const { hostname } = new URL(serverUrl);
  return /^(10|192\.168|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(hostname);
}

/** A typed address as the shell takes it: at home it's the home network's port, and encrypted. */
export function serverUrlOf(input: string): string | null {
  const url = normalizeServerUrl(input);
  if (url === null || !atHome(url)) return url;
  const { hostname, port } = new URL(url);
  return `https://${hostname}:${port || HOME_PORT}`;
}

/** What to look at when nothing answers at a server's address at home, or a link to it. */
export const firewallHint = (url: string | null) =>
  `If the server has a firewall, let port ${(url && new URL(url).port) || HOME_PORT} through.`;

export type ServerLink = { address: string; code: string; certificate: string };

/**
 * The link that connects a device, as the server shows it: its address, the code, and its
 * certificate's hash. Null for any other text.
 */
export function readLink(text: string): ServerLink | null {
  const link = /^http:\/\/([\d.]+)(?::(\d+))?\/#(\w{4})(\w{4})\.([\w-]{43})$/.exec(text.trim());
  if (!link) return null;
  const [, host, port, first, second, hash] = link;
  const bytes = atob(hash!.replaceAll("-", "+").replaceAll("_", "/"));
  return {
    address: port === undefined || Number(port) === HOME_PORT ? host! : `${host}:${port}`,
    code: `${first}-${second}`,
    certificate: Array.from(bytes, (b) => b.charCodeAt(0).toString(16).padStart(2, "0")).join(""),
  };
}

/** The address only works on the server's own PC, so this is that PC. */
export function onServersPc(serverUrl: string): boolean {
  const { hostname } = new URL(serverUrl);
  return hostname === "localhost" || hostname === "[::1]" || hostname.startsWith("127.");
}

/** The server's address as it's typed on another device; null if this one only works on this PC. */
export function addressToType(serverUrl: string): string | null {
  if (onServersPc(serverUrl)) return null;
  const { protocol, host, hostname, port, origin } = new URL(serverUrl);
  if (atHome(serverUrl) && Number(port) === HOME_PORT) return hostname;
  // Without a scheme it's https.
  return protocol === "https:" ? host : origin;
}

/** The address is a tailnet's, so it takes Tailscale to reach it. */
export const viaTailscale = (serverUrl: string) => new URL(serverUrl).hostname.endsWith(".ts.net");
