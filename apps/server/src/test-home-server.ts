// A server for the desktop shell's tests (apps/desktop/src-tauri/src/api.rs): on this computer only,
// with nothing in it, until whoever started it is gone. Prints one line of JSON.
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { serve } from "@hono/node-server";
import { createApp } from "./app.ts";
import { loadCertificate } from "./certificate.ts";
import { createPairingCode } from "./devices.ts";
import { serveHomeNetwork } from "./home-network.ts";
import { silentLog, testConnection } from "./test-helpers.ts";
import { withProof } from "./tokens.ts";

const dir = mkdtempSync(path.join(tmpdir(), "cairn-shell-"));
const certificate = loadCertificate(dir, new Date());
rmSync(dir, { recursive: true, force: true });

const { db } = testConnection();
const app = createApp({ db, log: silentLog, corsOrigins: [], anyPcManages: true });
const home = serveHomeNetwork({
  fetch: app.fetch,
  port: 0,
  certificate,
  log: silentLog,
  hostname: "127.0.0.1",
});
const away = serve({ fetch: app.fetch, hostname: "127.0.0.1", port: 0 });
await once(away, "listening");

const code = () => withProof(createPairingCode(db, new Date()).code, certificate.sha256);
console.log(
  JSON.stringify({
    home: `https://127.0.0.1:${(await home.ready)?.port}`,
    away: `http://127.0.0.1:${(away.address() as AddressInfo).port}`,
    certificate: certificate.sha256,
    codes: [code(), code()],
  }),
);

process.stdin.on("end", () => process.exit()).resume();
