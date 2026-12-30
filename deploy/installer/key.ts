// Makes the key that signs the Android app, once: `pnpm installer:key`. Java's keytool asks for the
// password itself, in the terminal.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { ALIAS, java, keyFile } from "./phone.ts";

const file = keyFile();
if (existsSync(file)) {
  console.log(`There's a key already, at ${file}. Nothing was changed.`);
  process.exitCode = 1;
} else {
  mkdirSync(path.dirname(file), { recursive: true });
  const where = ["-keystore", file, "-storetype", "PKCS12", "-alias", ALIAS];
  // 30 years
  const what = ["-keyalg", "RSA", "-keysize", "4096", "-validity", "10957", "-dname", "CN=Cairn"];
  const { status } = spawnSync(java("keytool"), ["-genkeypair", ...where, ...what], {
    stdio: "inherit",
  });
  if (status === 0 && existsSync(file)) {
    console.log(`\nPhones only take updates that are signed with ${file} and its password.`);
    console.log("Keep a copy of both somewhere safe, not only on this PC.");
  } else {
    console.log("\nNo key was made.");
    process.exitCode = 1;
  }
}
