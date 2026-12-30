// `pnpm ui:install`: downloads the headless Chromium the UI tests use into node_modules (not the
// user profile), matching playwright.config.ts. Run once, and again after a Playwright upgrade.
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const result = spawnSync(process.execPath, [cli, "install", "--only-shell", "chromium"], {
  stdio: "inherit",
  env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: "0" },
});
process.exit(result.status ?? 1);
