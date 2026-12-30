// Makes the key that signs updates, once: `pnpm installer:update-key`. Tauri's own tool asks for
// the password, in the terminal.
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { root } from "./pack.ts";
import { makeUpdateKey, PUBLIC_KEY, updateKeyFile } from "./updates.ts";

const file = updateKeyFile();
const shown = path.relative(root, PUBLIC_KEY).replaceAll("\\", "/");
if (existsSync(file) || existsSync(PUBLIC_KEY)) {
  console.log(`There's a key already, at ${existsSync(file) ? file : shown}. Nothing was changed.`);
  process.exitCode = 1;
} else if (makeUpdateKey(file) && existsSync(`${file}.pub`)) {
  copyFileSync(`${file}.pub`, PUBLIC_KEY);
  console.log(`\nAn installed Cairn only takes updates signed with ${file} and its password.`);
  console.log("Keep a copy of both somewhere safe, not only on this PC.");
  console.log(`${shown} is the public half. It belongs in the repo.`);
} else {
  console.log("\nNo key was made.");
  process.exitCode = 1;
}
