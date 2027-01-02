import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";

/**
 * A browser's token is in a cookie that its pages can't read. Browsers don't keep the cookies of two
 * ports of one machine apart, so the name has the port: Cairn Test may run next to Cairn. One that
 * starts with `__Host-` only ever goes over an encrypted connection.
 */
const cookieName = (c: Context, encrypted: boolean) =>
  `${encrypted ? "__Host-" : ""}cairn-${new URL(c.req.url).port || "web"}`;

/** The longest that browsers keep one. Each time Cairn is opened it starts again. */
const KEPT_S = 400 * 24 * 60 * 60;

const LOOPBACK_ORIGIN = /^http:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/i;

/** The page that asks, as the browser names it. It says so with everything but a plain GET. */
const originOf = (c: Context) => c.req.header("Origin");

/**
 * Whether one of this server's own pages asks. `SameSite` already keeps other sites from using the
 * cookie, but another program's page on the same machine counts as the same site.
 */
export function fromOwnPage(c: Context): boolean {
  const site = c.req.header("Sec-Fetch-Site");
  if (site !== undefined) return site === "same-origin";
  // A browser from before 2023.
  const origin = originOf(c);
  if (origin === undefined) return c.req.method === "GET";
  return URL.canParse(origin) && new URL(origin).host === c.req.header("Host");
}

/** Whether nobody on the way can read what the page sends: encrypted, or on one machine. */
export function isPrivate(c: Context): boolean {
  const origin = originOf(c) ?? "";
  return origin.startsWith("https://") || LOOPBACK_ORIGIN.test(origin);
}

/** The browser that asks, if it's signed in. */
export function signedIn(c: Context): { token: string; encrypted: boolean } | null {
  if (!fromOwnPage(c)) return null;
  for (const encrypted of [true, false]) {
    const token = getCookie(c, cookieName(c, encrypted));
    if (token) return { token, encrypted };
  }
  return null;
}

const keep = (c: Context, token: string, encrypted: boolean) =>
  setCookie(c, cookieName(c, encrypted), token, {
    path: "/",
    httpOnly: true,
    sameSite: "Strict",
    secure: encrypted,
    maxAge: KEPT_S,
  });

export const signIn = (c: Context, token: string): void =>
  keep(c, token, originOf(c)?.startsWith("https://") ?? false);

/** Starts the time again that the browser keeps its cookie. */
export function staySignedIn(c: Context): void {
  const browser = signedIn(c);
  if (browser) keep(c, browser.token, browser.encrypted);
}

export function signOut(c: Context): void {
  for (const encrypted of [true, false]) {
    deleteCookie(c, cookieName(c, encrypted), { path: "/", secure: encrypted });
  }
}
