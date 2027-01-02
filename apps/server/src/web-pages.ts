import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Env, Hono } from "hono";

/** Of what Vite makes of apps/web. Nothing else in the folder goes out. */
const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
const ASSET = /^[\w-][\w.-]*$/;

/** Where a page asks for the newest version (apps/web/src/browser/updates.ts). */
const NEWEST_RELEASE = "https://api.github.com/repos/shray-sharma/cairn/releases/latest";

/**
 * The same rules as in the desktop app (tauri.conf.json), and tighter: only this server, and only
 * its own pages around it. Inline styles are React's.
 */
const POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  `connect-src 'self' ${NEWEST_RELEASE}`,
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** Cairn's pages for a browser, if they've been built. They hold nothing of anyone's. */
export function servePages<E extends Env>(app: Hono<E>, folder: string): void {
  app.get("/", async (c, next) => {
    const html = await readFile(path.join(folder, "index.html"), "utf8").catch(() => null);
    if (html === null) return next();
    return c.body(html, 200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": POLICY,
      // It names the files of one build.
      "Cache-Control": "no-cache",
      "Referrer-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    });
  });
  app.get("/assets/:name", async (c, next) => {
    const name = c.req.param("name");
    const type = TYPES[path.extname(name)];
    if (!type || !ASSET.test(name)) return next();
    const file = await readFile(path.join(folder, "assets", name)).catch(() => null);
    if (file === null) return next();
    return c.body(file, 200, {
      "Content-Type": type,
      // The name changes with what's in it.
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
  });
}
