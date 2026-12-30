import { createHash, X509Certificate } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir, type NetworkInterfaceInfo } from "node:os";
import path from "node:path";
import { TLSSocket } from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "./app.ts";
import { loadCertificate } from "./certificate.ts";
import {
  homeAddresses,
  isPrivateAddress,
  NO_HOME_NETWORK,
  serveHomeNetwork,
} from "./home-network.ts";
import type { Logger } from "./log.ts";
import { silentLog, testConnection } from "./test-helpers.ts";

const NOW = new Date("2026-12-21T17:00:00.000Z");
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

function tempDir() {
  const dir = mkdtempSync(path.join(tmpdir(), "cairn-home-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const address = (
  value: string,
  netmask = "255.255.255.0",
  internal = false,
): NetworkInterfaceInfo => ({
  address: value,
  netmask,
  family: "IPv4",
  mac: "00:00:00:00:00:00",
  internal,
  cidr: null,
});

describe("isPrivateAddress", () => {
  it.each(["192.168.1.20", "10.0.0.4", "172.16.0.1", "172.31.255.1", "127.0.0.1"])(
    "accepts %s",
    (value) => {
      expect(isPrivateAddress(value)).toBe(true);
      expect(isPrivateAddress(`::ffff:${value}`)).toBe(true);
    },
  );

  it.each(["8.8.8.8", "172.32.0.1", "172.15.0.1", "192.169.1.1", "100.98.1.1", "2001:db8::1", ""])(
    "refuses %s",
    (value) => {
      expect(isPrivateAddress(value)).toBe(false);
    },
  );
});

describe("homeAddresses", () => {
  it("lists the home network's, not Tailscale's, a VPN's or the machine's own", () => {
    expect(
      homeAddresses({
        Ethernet: [address("192.168.1.20")],
        "Wi-Fi": [address("10.0.0.7")],
        Tailscale: [address("100.98.1.1", "255.255.255.255")],
        ProtonVPN: [address("10.2.0.2", "255.255.255.255")],
        Loopback: [address("127.0.0.1", "255.0.0.0", true)],
        Off: undefined,
      }),
    ).toEqual(["192.168.1.20", "10.0.0.7"]);
  });
});

describe("loadCertificate", () => {
  it("makes one that signs itself and lasts, then keeps it", () => {
    const dir = tempDir();
    const made = loadCertificate(dir, NOW);
    const cert = new X509Certificate(made.cert);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.subject).toBe("CN=Cairn");
    expect(new Date(cert.validFrom).toISOString()).toBe("2026-12-20T17:00:00.000Z");
    expect(new Date(cert.validTo).toISOString()).toBe("2056-12-21T17:00:00.000Z");
    expect(made.sha256).toBe(createHash("sha256").update(cert.raw).digest("hex"));

    expect(loadCertificate(dir, new Date("2027-06-01T00:00:00.000Z"))).toEqual(made);
    expect(readdirSync(path.join(dir, "tls"))).toEqual(["home-network.pem"]);
  });

  it("gives each server its own", () => {
    expect(loadCertificate(tempDir(), NOW).sha256).not.toBe(loadCertificate(tempDir(), NOW).sha256);
  });

  it("doesn't replace a file it can't read", () => {
    const dir = tempDir();
    loadCertificate(dir, NOW);
    const file = path.join(dir, "tls", "home-network.pem");
    writeFileSync(file, "broken");
    expect(() => loadCertificate(dir, NOW)).toThrow(/PEM|no start line|asn1/i);
    expect(readdirSync(path.join(dir, "tls"))).toEqual(["home-network.pem"]);
  });
});

function start(port = 0, log: Logger = silentLog) {
  const certificate = loadCertificate(tempDir(), NOW);
  const app = createApp({ db: testConnection().db, log: silentLog, corsOrigins: [] });
  const home = serveHomeNetwork({
    fetch: app.fetch,
    port,
    certificate,
    log,
    hostname: "127.0.0.1",
    addresses: () => ["127.0.0.1"],
  });
  cleanup.push(() => home.close());
  return { certificate, home };
}

/** A request, and the hash of the certificate that answered it. */
const get = (url: string) =>
  new Promise<{ status: number | undefined; sha256: string }>((resolve, reject) => {
    const request = https.get(url, { rejectUnauthorized: false, agent: false }, (res) => {
      if (!(res.socket instanceof TLSSocket)) throw new Error("Not an encrypted connection");
      const { raw } = res.socket.getPeerCertificate();
      res.resume();
      resolve({ status: res.statusCode, sha256: createHash("sha256").update(raw).digest("hex") });
    });
    request.on("error", reject);
  });

describe("serveHomeNetwork", () => {
  it("serves the app with the certificate it tells devices to expect", async () => {
    const { certificate, home } = start();
    expect(home.info()).toEqual(NO_HOME_NETWORK);
    await vi.waitFor(() => expect(home.info().urls).toHaveLength(1));

    const { urls, certificate_sha256 } = home.info();
    expect(urls[0]).toMatch(/^https:\/\/127\.0\.0\.1:\d+$/);
    expect(certificate_sha256).toBe(certificate.sha256);
    expect(await get(`${urls[0]}/healthz`)).toEqual({ status: 200, sha256: certificate.sha256 });
    // The same rules as anywhere else: no token, no answer.
    expect((await get(`${urls[0]}/api/today`)).status).toBe(401);
  });

  it("reports itself off when the port is taken, without throwing", async () => {
    const taken = createServer();
    await new Promise<void>((resolve) => taken.listen(0, "127.0.0.1", resolve));
    cleanup.push(() => taken.close());

    const error = vi.fn<Logger["error"]>();
    const { home } = start((taken.address() as AddressInfo).port, { ...silentLog, error });
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    expect(home.info()).toEqual(NO_HOME_NETWORK);
  });
});
