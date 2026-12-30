import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * The desktop app's rules for images and media (tauri.conf.json), so a blocked blob: URL fails here
 * as it does in the app. Scripts and connections aren't restricted: Vite's dev scripts and the fake
 * API need them.
 */
function appPolicy(): string {
  const conf = JSON.parse(
    readFileSync(here("../../desktop/src-tauri/tauri.conf.json"), "utf8"),
  ) as {
    app: { security: { csp: string } };
  };
  const rules = new Map(
    conf.app.security.csp.split(";").map((d) => {
      const [name = "", ...values] = d.trim().split(/\s+/);
      return [name, values.join(" ")];
    }),
  );
  const fallback = rules.get("default-src") ?? "'self'";
  return ["img-src", "media-src"].map((n) => `${n} ${rules.get(n) ?? fallback}`).join("; ");
}

// Serves the real web UI for the Playwright tests, with the Tauri bridge swapped for a mock.
// The API is faked in the test process (mock-api.ts), so no server runs.
export default defineConfig({
  root: here(".."),
  plugins: [react()],
  clearScreen: false,
  resolve: {
    alias: {
      "@tauri-apps/api/core": here("tauri/core.ts"),
      "@tauri-apps/api/event": here("tauri/event.ts"),
    },
  },
  server: {
    port: Number(process.env.CAIRN_UI_PORT ?? "5198"),
    strictPort: true,
    headers: { "Content-Security-Policy": appPolicy() },
  },
});
