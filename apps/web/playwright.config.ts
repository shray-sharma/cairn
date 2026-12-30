import { defineConfig } from "@playwright/test";

// The browser lives inside node_modules (`pnpm ui:install`), not in the user profile.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= "0";

/** The UI tests' own, unless another checkout's are running too. ui-tests/vite.config.ts reads it as well. */
const base = `http://localhost:${process.env.CAIRN_UI_PORT ?? "5198"}`;

// UI regression tests: the real web UI against a fake API (ui-tests/mock-api.ts), with the clock
// fixed and motion off, so screenshots only change when the UI does. `pnpm ui:update` approves
// new screenshots after an intended change.
export default defineConfig({
  testDir: "ui-tests",
  testMatch: "*.pw.ts",
  snapshotPathTemplate: "{testDir}/__screenshots__/{testFileName}/{arg}{ext}",
  fullyParallel: true,
  forbidOnly: true,
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: base,
    browserName: "chromium",
    headless: true,
    viewport: { width: 1280, height: 800 },
    locale: "en-US",
    timezoneId: "America/New_York",
    reducedMotion: "reduce",
    colorScheme: "light",
  },
  expect: {
    toHaveScreenshot: { animations: "disabled", caret: "hide", maxDiffPixels: 20, threshold: 0.02 },
  },
  webServer: {
    command: "node node_modules/vite/bin/vite.js --config ui-tests/vite.config.ts",
    url: base,
    reuseExistingServer: true,
    stdout: "ignore",
  },
});
