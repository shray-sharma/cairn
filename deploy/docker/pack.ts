// Puts the server's own files where the image has them. Runs inside the build (Dockerfile):
//   node deploy/docker/pack.ts <folder>
import { cpSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { imageLicenses } from "../installer/licenses.ts";
import { buildPages, bundle, copyMigrations, copySqlite, root } from "../installer/pack.ts";

const to = process.argv[2];
if (!to) throw new Error("Usage: node deploy/docker/pack.ts <folder>");

const dist = path.join(to, "app", "dist");
await bundle(dist);
copySqlite(path.join(dist, "node_modules"), `linux-${process.arch}`);
copyMigrations(path.join(to, "drizzle"));
buildPages(path.join(to, "web"));

// The Android app, for phones to get it from the server. Only there after `pnpm installer`.
const phone = path.join(root, "dist", "phone");
const withPhone = existsSync(path.join(phone, "cairn.apk"));
if (withPhone) {
  cpSync(phone, path.join(to, "phone"), { recursive: true });
} else {
  console.warn("dist/phone has no Android app, so phones can't get it from this server");
}

const { text, missing } = imageLicenses(withPhone);
writeFileSync(path.join(to, "LICENSES.txt"), text);
console.log(`No licence file from ${missing.length} parts: ${missing.join(", ")}`);
