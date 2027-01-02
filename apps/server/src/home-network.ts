import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import type { NetworkInterfaceInfo } from "node:os";
import { networkInterfaces } from "node:os";
import { createAdaptorServer } from "@hono/node-server";
import type { HomeNetworkResponse } from "@cairn/shared";
import type { Certificate } from "./certificate.ts";
import type { Db } from "./db/client.ts";
import { activeDevices } from "./devices.ts";
import { errorFields, type Logger } from "./log.ts";
import { isHomeNetworkOn, keepHomeNetworkOn } from "./settings.ts";

/** Whether an IPv4 address is one a home network hands out (or this machine itself). */
export function isPrivateAddress(address: string): boolean {
  // Node writes IPv4 peers as ::ffff:a.b.c.d on a dual-stack socket.
  const parts = address
    .replace(/^::ffff:/i, "")
    .split(".")
    .map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/**
 * This machine's addresses on home networks. Left out: Tailscale's (100.x, not private), and VPN
 * adapters, whose network is a single address.
 */
export function homeAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): string[] {
  return Object.values(interfaces)
    .flatMap((infos) => infos ?? [])
    .filter(
      (info) =>
        info.family === "IPv4" &&
        !info.internal &&
        info.netmask !== "255.255.255.255" &&
        isPrivateAddress(info.address),
    )
    .map((info) => info.address);
}

/** The home network's port, unless a server has another one. Apps go by it when none is typed. */
export const HOME_PORT = 4182;

/** The port on the home network, as paired devices are told. */
export type HomeAddresses = Omit<HomeNetworkResponse, "tailscale_url">;

export const NO_HOME_NETWORK: HomeAddresses = { urls: [], certificate_sha256: null };

export type HomeNetwork = {
  /** What paired devices are told. The addresses are read each time: they change. */
  info: () => HomeAddresses;
  /** Its port and certificate once it listens, or null if it couldn't. */
  ready: Promise<Listening | null>;
  /** The same, right now. */
  listening: () => Listening | null;
  close: () => void;
};

export type Listening = { port: number; sha256: string };

/** The first byte of a TLS connection. No HTTP request starts with it. */
const TLS_HANDSHAKE = 0x16;
/** How long a connection may stay silent before it says what it is. */
const SILENT_MS = 5000;

/**
 * Serves the app to the home network, over HTTPS with the server's own certificate, next to the
 * local port that Tailscale forwards to. The same port answers plain HTTP with the page a phone is
 * connected from, never with the app. A failure here is logged and leaves the rest running.
 */
export function serveHomeNetwork(options: {
  fetch: Parameters<typeof createAdaptorServer>[0]["fetch"];
  port: number;
  certificate: Certificate;
  log: Logger;
  /** What plain HTTP gets; without it, nothing. */
  page?: http.RequestListener;
  hostname?: string;
  addresses?: () => string[];
  silentMs?: number;
}): HomeNetwork {
  const { certificate, log } = options;
  const addresses = options.addresses ?? homeAddresses;
  const silentMs = options.silentMs ?? SILENT_MS;
  let port: number | null = null;

  const app = createAdaptorServer({
    fetch: options.fetch,
    createServer: https.createServer,
    serverOptions: { key: certificate.key, cert: certificate.cert, minVersion: "TLSv1.3" },
  });
  // Small requests from browsers: whoever takes longer is only holding the connection.
  const page = http.createServer(
    {
      headersTimeout: 2 * silentMs,
      requestTimeout: 2 * silentMs,
      connectionsCheckingInterval: 1000,
    },
    options.page ?? ((_req, res) => res.writeHead(404).end()),
  );
  // These two get their connections from the one below. Node starts looking after their timeouts
  // when they listen, which they never do themselves.
  for (const inner of [app, page]) inner.emit("listening");

  // As Node's own HTTP servers are set up.
  const server = net.createServer({ allowHalfOpen: true, noDelay: true }, (socket) => {
    socket.on("error", () => socket.destroy());
    // The firewall rule already limits this to the local subnet. This holds even if the rule is
    // changed or a router forwards the port: nothing from the internet gets as far as TLS.
    if (!isPrivateAddress(socket.remoteAddress ?? "")) {
      socket.destroy();
      return;
    }
    const silent = setTimeout(() => socket.destroy(), silentMs);
    socket.once("close", () => clearTimeout(silent));
    socket.once("readable", () => {
      clearTimeout(silent);
      const first = socket.read(1) as Buffer | null;
      if (!first) {
        socket.destroy();
        return;
      }
      socket.unshift(first);
      (first[0] === TLS_HANDSHAKE ? app : page).emit("connection", socket);
    });
  });
  const ready = new Promise<Listening | null>((resolve) => {
    server.on("listening", () => {
      port = (server.address() as AddressInfo).port;
      log.info("listening on the home network", { port, addresses: addresses().length });
      resolve({ port, sha256: certificate.sha256 });
    });
    server.on("error", (err) => {
      port = null;
      log.error("home network server error", { port: options.port, ...errorFields(err) });
      resolve(null);
    });
  });
  server.listen(options.port, options.hostname ?? "0.0.0.0");

  return {
    ready,
    listening: () => (port === null ? null : { port, sha256: certificate.sha256 }),
    info: () =>
      port === null
        ? NO_HOME_NETWORK
        : {
            urls: addresses().map((address) => `https://${address}:${port}`),
            certificate_sha256: certificate.sha256,
          },
    close: () => {
      port = null;
      for (const each of [server, app, page]) each.close();
    },
  };
}

type HomePortDeps = { db: Db; log: Logger; onDemand: boolean; serve: () => HomeNetwork };

/**
 * When the server listens on the home network: from the start, or, `onDemand`, from the first time
 * a phone is about to be connected. A database from a server that always listened doesn't say that
 * it's on, but it has that server's phones, and they look for it there.
 */
export class HomePort {
  #network: HomeNetwork | null = null;
  #starting: Promise<Listening | null> | null = null;
  readonly #deps: HomePortDeps;

  constructor(deps: HomePortDeps) {
    this.#deps = deps;
  }

  /** With the server. Tailscale still works without it, so a problem here mustn't stop that. */
  start(): void {
    const { db, log, onDemand, serve } = this.#deps;
    const hasPhone = () => activeDevices(db).some((device) => device.kind === "phone");
    if (onDemand && !isHomeNetworkOn(db) && !hasPhone()) return;
    try {
      this.#network = serve();
    } catch (err) {
      log.error("home network is off", errorFields(err));
    }
  }

  /** Answers once it listens, now and after every restart; null if the port can't be had. */
  turnOn(): Promise<Listening | null> {
    this.#starting ??= this.#turnOn().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #turnOn(): Promise<Listening | null> {
    await this.#network?.ready;
    let listening = this.listening();
    if (!listening) {
      this.#network?.close();
      this.#network = this.#deps.serve();
      listening = await this.#network.ready;
    }
    if (listening && this.#deps.onDemand) keepHomeNetworkOn(this.#deps.db);
    return listening;
  }

  listening(): Listening | null {
    return this.#network?.listening() ?? null;
  }

  info(): HomeAddresses {
    return this.#network?.info() ?? NO_HOME_NETWORK;
  }

  close(): void {
    this.#network?.close();
  }
}
