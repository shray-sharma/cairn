import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Bundled into the Tauri app (apps/desktop), never served by the server.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: { outDir: "dist", target: "es2022" },
});
