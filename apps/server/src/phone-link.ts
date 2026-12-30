import { createSocket } from "node:dgram";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { PhoneLink } from "@cairn/shared";
import type { Db } from "./db/client.ts";
import { createPairingCode, isCodeOpen, voidCode } from "./devices.ts";
import { HOME_PORT, homeAddresses, type HomePort, type Listening } from "./home-network.ts";
import { withProof } from "./tokens.ts";

type Interfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** Adapters that a phone isn't on the other side of. */
const VIRTUAL = /vEthernet|VirtualBox|VMware|WSL|Tailscale/i;

/**
 * The address for a phone on the same network: the one this computer uses to go anywhere else, if
 * that's a home address (with a VPN on it isn't), or else the first of a real adapter.
 */
export function chooseAddress(interfaces: Interfaces, outgoing: string | null): string | null {
  if (outgoing !== null && homeAddresses(interfaces).includes(outgoing)) return outgoing;
  const real = Object.entries(interfaces).filter(([name]) => !VIRTUAL.test(name));
  return homeAddresses(Object.fromEntries(real))[0] ?? null;
}

/**
 * This computer's address on the way out. Connecting a UDP socket only picks the route: nothing
 * is sent, and 192.0.2.1 is an address for examples that nobody has.
 */
export function outgoingAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const done = (address: string | null) => {
      socket.close();
      resolve(address);
    };
    socket.once("error", () => done(null));
    socket.connect(9, "192.0.2.1", () => done(socket.address().address));
  });
}

export const phoneAddress = async (): Promise<string | null> =>
  chooseAddress(networkInterfaces(), await outgoingAddress());

/** Opens the page on a phone. The code and the certificate's hash stay in the browser. */
export function linkUrl(address: string, { port, sha256 }: Listening, code: string): string {
  const hash = Buffer.from(sha256, "hex").toString("base64url");
  return `http://${address}:${port}/#${code.replace("-", "")}.${hash}`;
}

/** What connects a device: a link for a phone's camera or to paste, and the same to type. */
export const waysIn = (address: string, listening: Listening, code: string) => ({
  url: linkUrl(address, listening, code),
  address: listening.port === HOME_PORT ? address : `${address}:${listening.port}`,
  code: withProof(code, listening.sha256),
});

type PhoneLinkDeps = {
  db: Db;
  home: HomePort;
  address?: () => Promise<string | null>;
  now?: () => Date;
};

/** The one link a phone can be connected with, and with it the page on the home network. */
export class PhoneLinks {
  /** Its code. Only in memory: after a restart the page is closed. */
  #code: string | null = null;
  readonly #deps: PhoneLinkDeps;

  constructor(deps: PhoneLinkDeps) {
    this.#deps = deps;
  }

  /** Makes a link, which closes the one before it; or says why it can't. */
  async create(): Promise<PhoneLink | "no_network" | "port_taken"> {
    const { db, home } = this.#deps;
    const address = await (this.#deps.address ?? phoneAddress)();
    if (address === null) return "no_network";
    const listening = await home.turnOn();
    if (!listening) return "port_taken";

    const now = this.#now();
    if (this.#code !== null) voidCode(db, this.#code);
    const { code, expiresAt } = createPairingCode(db, now);
    this.#code = code;
    return { ...waysIn(address, listening, code), expires_at: expiresAt };
  }

  /** Whether the page is there: for as long as the code works. */
  readonly isOpen = (): boolean =>
    this.#code !== null && isCodeOpen(this.#deps.db, this.#code, this.#now());

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }
}
