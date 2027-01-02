import { ServerInfo } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import type { Pairing } from "./pairing.ts";
import { serverUpdate } from "./Updates.tsx";
import { newer } from "./versions.ts";

const pairing = (server_url: string): Pairing => ({ server_url, device_id: "d", token: "t" });
const elsewhere = pairing("https://192.168.1.50:4182");
const server = (more: Partial<ServerInfo>) =>
  ServerInfo.parse({
    name: "Home server",
    version: "1.6.0",
    set_up: true,
    extras: { calendar: false, voice: false, key_points: false, unpack: false },
    phone_app: null,
    can_manage: true,
    ...more,
  });

describe("newer", () => {
  it("compares numbers, not text", () => {
    expect(newer("1.10.0", "1.9.9")).toBe(true);
    expect(newer("2.0.0", "1.99.99")).toBe(true);
    expect(newer("1.6.1", "1.6.0")).toBe(true);
    expect(newer("1.6.0", "1.6.0")).toBe(false);
    expect(newer("1.6.9", "1.7.0")).toBe(false);
  });

  it("is never so for anything else", () => {
    for (const version of ["", "1.6", "1.6.0-beta", "x.y.z"]) {
      expect(newer("1.7.0", version)).toBe(false);
      expect(newer(version, "1.5.0")).toBe(false);
    }
  });
});

describe("serverUpdate", () => {
  it("is this app's version when the server is behind", () => {
    expect(serverUpdate(elsewhere, server({}), "1.7.0")).toBe("1.7.0");
    expect(serverUpdate(elsewhere, server({}), "1.6.0")).toBeNull();
    // Updated before this PC.
    expect(serverUpdate(elsewhere, server({ version: "1.8.0" }), "1.7.0")).toBeNull();
  });

  it("is for who looks after a server elsewhere", () => {
    expect(serverUpdate(elsewhere, server({ can_manage: false }), "1.7.0")).toBeNull();
    // From before it said so: that's a Windows PC, which updates itself.
    expect(serverUpdate(elsewhere, server({ can_manage: undefined }), "1.7.0")).toBeNull();
    expect(serverUpdate(pairing("http://127.0.0.1:4180"), server({}), "1.7.0")).toBeNull();
    // On a Windows PC that lets any PC manage it: it's updated there.
    expect(serverUpdate(elsewhere, server({ in_container: true }), "1.7.0")).toBe("1.7.0");
    expect(serverUpdate(elsewhere, server({ in_container: false }), "1.7.0")).toBeNull();
  });

  it("is nothing until both versions are known", () => {
    expect(serverUpdate(elsewhere, null, "1.7.0")).toBeNull();
    expect(serverUpdate(elsewhere, server({}), undefined)).toBeNull();
    expect(serverUpdate(elsewhere, server({ version: "" }), "1.7.0")).toBeNull();
  });
});
