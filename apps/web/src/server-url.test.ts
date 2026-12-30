import { describe, expect, it } from "vitest";
import {
  addressToType,
  atHome,
  firewallHint,
  normalizeServerUrl,
  readLink,
  serverUrlOf,
  viaTailscale,
} from "./server-url.ts";

describe("normalizeServerUrl", () => {
  it.each([
    ["pc.tail123.ts.net", "https://pc.tail123.ts.net"],
    ["  https://pc.tail123.ts.net/  ", "https://pc.tail123.ts.net"],
    ["https://pc.tail123.ts.net/healthz", "https://pc.tail123.ts.net"],
    ["http://127.0.0.1:4181", "http://127.0.0.1:4181"],
  ])("%s -> %s", (input, expected) => {
    expect(normalizeServerUrl(input)).toBe(expected);
  });

  it.each(["", "   ", "ftp://pc.ts.net", "https://"])("rejects %j", (input) => {
    expect(normalizeServerUrl(input)).toBeNull();
  });
});

describe("addressToType", () => {
  it.each([
    ["https://pc.tail123.ts.net", "pc.tail123.ts.net"],
    ["https://192.168.1.20:4182", "192.168.1.20"],
    ["https://192.168.1.20:5000", "192.168.1.20:5000"],
    ["https://cairn.example.com:8443", "cairn.example.com:8443"],
  ])("%s -> %s", (serverUrl, expected) => {
    expect(addressToType(serverUrl)).toBe(expected);
    // What's typed leads back to the same server.
    expect(serverUrlOf(expected)).toBe(serverUrl);
  });

  it.each(["http://127.0.0.1:4181", "http://localhost:4181", "http://[::1]:4181"])(
    "%s only works on this PC",
    (serverUrl) => {
      expect(addressToType(serverUrl)).toBeNull();
    },
  );
});

describe("serverUrlOf", () => {
  it.each([
    [" 192.168.1.50 ", "https://192.168.1.50:4182"],
    ["http://192.168.1.50:4182/#rest", "https://192.168.1.50:4182"],
    ["10.0.0.7:5000", "https://10.0.0.7:5000"],
    ["pc.tail123.ts.net", "https://pc.tail123.ts.net"],
    ["cairn.example.com/", "https://cairn.example.com"],
    ["http://127.0.0.1:4180", "http://127.0.0.1:4180"],
    ["not an address", null],
  ])("%j -> %s", (input, expected) => {
    expect(serverUrlOf(input)).toBe(expected);
  });
});

describe("atHome", () => {
  it("goes by the address", () => {
    const home = ["192.168.1.50", "10.1.2.3", "172.16.0.1", "172.31.0.1"];
    const other = [
      "172.15.0.1",
      "172.32.0.1",
      "8.8.8.8",
      "100.77.1.2",
      "127.0.0.1",
      "10.example.com",
    ];
    expect(home.filter((host) => !atHome(`https://${host}:4182`))).toEqual([]);
    expect(other.filter((host) => atHome(`https://${host}`))).toEqual([]);
  });
});

describe("readLink", () => {
  // As apps/server/src/phone-link.ts writes it.
  const hash = Buffer.from("ab".repeat(31) + "ff", "hex").toString("base64url");

  it("takes the address, the code and the certificate out of it", () => {
    expect(readLink(` http://192.168.1.50:4182/#K7QM4XRT.${hash}\n`)).toEqual({
      address: "192.168.1.50",
      code: "K7QM-4XRT",
      certificate: `${"ab".repeat(31)}ff`,
    });
    expect(readLink(`http://10.0.0.7:5000/#K7QM4XRT.${hash}`)?.address).toBe("10.0.0.7:5000");
  });

  it.each(["", "192.168.1.50", "K7QM-4XRT-9GHP", "http://192.168.1.50:4182/#K7QM4XRT"])(
    "leaves %j alone",
    (text) => {
      expect(readLink(text)).toBeNull();
    },
  );
});

describe("viaTailscale", () => {
  it("goes by the address", () => {
    expect(viaTailscale("https://pc.tail123.ts.net")).toBe(true);
    expect(viaTailscale("https://192.168.1.20:4182")).toBe(false);
    expect(viaTailscale("https://ts.net.example.com")).toBe(false);
  });
});

describe("firewallHint", () => {
  it("names the port in the address or the link", () => {
    const usual = "If the server has a firewall, let port 4182 through.";
    expect(firewallHint(null)).toBe(usual);
    expect(firewallHint("https://192.168.1.50:4182")).toBe(usual);
    expect(firewallHint("http://192.168.1.50:4202/#K7QM4XRT")).toBe(usual.replace("4182", "4202"));
  });
});
