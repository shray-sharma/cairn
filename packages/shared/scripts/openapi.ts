// Writes or checks packages/shared/openapi.json, which the Android build reads.
//   node scripts/openapi.ts write | check
import { readFileSync, writeFileSync } from "node:fs";
import { buildOpenApiDocument } from "../src/openapi.ts";

const target = new URL("../openapi.json", import.meta.url);
const expected = `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`;
const mode = process.argv[2];

if (mode === "write") {
  writeFileSync(target, expected);
  console.log("Wrote openapi.json");
} else if (mode === "check") {
  let current = "";
  try {
    current = readFileSync(target, "utf8");
  } catch {
    // Missing file counts as stale.
  }
  if (current !== expected) {
    console.error("openapi.json is stale. Run: pnpm --filter @cairn/shared openapi:gen");
    process.exit(1);
  }
  console.log("openapi.json is up to date");
} else {
  console.error("Usage: node scripts/openapi.ts write|check");
  process.exit(2);
}
