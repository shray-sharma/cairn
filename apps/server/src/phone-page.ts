import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import tokens from "../../../docs/design-system/tokens.json" with { type: "json" };
import { apkHeaders, type PhoneAppFile } from "./phone-app.ts";

/** Android's name for the app, for a server that doesn't have the app itself. */
const APP_ID = "app.cairn.planner";

/** A color of the dark theme. The page is dark in every browser, as the app is. */
function color(name: string): string {
  const value = tokens.color.tokens.find((t) => t.name === name)?.value;
  if (!value) throw new Error(`No such color: ${name}`);
  const other = /^\{(.+)\}$/.exec(value)?.[1];
  return other ? color(other) : value;
}

const STYLE = `
:root{color-scheme:dark}
*{box-sizing:border-box;margin:0}
[hidden]{display:none!important}
body{background:${color("bg")};color:${color("text")};font:400 15px/22px ${tokens.type.families.sans};-webkit-text-size-adjust:100%}
main{max-width:480px;margin:0 auto;padding:72px 24px 32px;display:flex;flex-direction:column;gap:16px}
header{display:flex;flex-direction:column;gap:8px;overflow-wrap:anywhere}
h1{font-size:28px;line-height:34px;font-weight:600}
h2{font-size:15px;line-height:22px;font-weight:500;display:flex;align-items:center;gap:10px}
header p{color:${color("text-muted")}}
section{background:${color("surface")};border:1px solid ${color("border")};border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:12px}
section.tip{gap:4px}
section p:empty{display:none}
section p,li{font-size:13px;line-height:18px;color:${color("text-muted")}}
.number{width:24px;height:24px;flex:none;border-radius:999px;border:1.5px solid ${color("border-control")};color:${color("text-soft")};display:flex;align-items:center;justify-content:center;font-size:13px;font-weight:600}
.button{min-height:52px;border-radius:8px;display:flex;align-items:center;justify-content:center;padding:0 16px;text-decoration:none;background:${color("surface-raised")};color:${color("text")};border:1px solid ${color("border-strong")};font-weight:500}
.button.main{background:${color("accent")};color:${color("on-accent")};border:0;font-weight:600}
button.button{font:inherit;font-weight:600;cursor:pointer}
.button:focus-visible{outline:2px solid ${color("accent")};outline-offset:2px}
.steps{display:flex;flex-direction:column;gap:6px}
ul{padding:0 0 0 18px;display:flex;flex-direction:column;gap:4px}
b{color:${color("text")};font-weight:500}
`;

/**
 * Builds the link into the app from the part after #, which the server never sees. A code that's
 * scanned while the page is open only changes that part, so the page loads again.
 *
 * Whoever comes back after Download, or scans the code again, gets Connect as the next step.
 */
export const SCRIPT = `
addEventListener("hashchange", () => location.reload());
const download = document.getElementById("download");
const connect = document.getElementById("connect");
const note = document.getElementById("note");
let kept = {};
try { kept = localStorage ?? kept; } catch {}
const next = () => {
  if (!download || connect.hidden || !kept.downloaded) return;
  download.classList.remove("main");
  connect.classList.add("main");
  note.textContent = "";
  connect.scrollIntoView({ block: "center" });
};
const parts = /^#([2-9A-HJKMNP-TV-Z]{8})\\.([A-Za-z0-9_-]{43})$/.exec(location.hash);
if (parts) {
  const e = encodeURIComponent;
  const back = location.origin + "/?no-app" + location.hash;
  connect.href =
    "intent://connect?u=" + e("https://" + location.host) + "&c=" + parts[1] + "&h=" + parts[2] +
    "&n=" + e(connect.dataset.name) + "#Intent;scheme=cairn;package=" + connect.dataset.app +
    ";S.browser_fallback_url=" + e(back) + ";end";
  connect.hidden = false;
  note.textContent = "";
  if (location.search === "?no-app") {
    note.textContent = "Install the app first.";
    delete kept.downloaded;
  }
} else {
  note.textContent = "Scan the code on the PC again.";
}
if (download) download.addEventListener("click", () => { kept.downloaded = "1"; });
document.addEventListener("visibilitychange", () => { if (!document.hidden) next(); });
next();
`;

/** Another code can be scanned into a page that has closed, too. */
const CLOSED_SCRIPT = `addEventListener("hashchange", () => location.reload());`;

/**
 * For a computer: opens Cairn in this browser with the same link, encrypted, or copies the link. A
 * page without TLS may not use the browser's newer way for that, `navigator.clipboard`. An Android
 * browser that asks for a page's desktop version says it's Linux, so a touch screen without a mouse
 * gets the phone's page.
 */
export const COMPUTER_SCRIPT = `
addEventListener("hashchange", () => location.reload());
if (/Linux/.test(navigator.userAgent) && !matchMedia("(any-pointer: fine)").matches)
  location.replace("/?phone" + location.hash);
document.getElementById("open").href = "https://" + location.host + "/" + location.hash;
const copy = document.getElementById("copy");
copy.addEventListener("click", () => {
  const text = document.createElement("textarea");
  text.value = location.href;
  document.body.append(text);
  text.select();
  copy.textContent = document.execCommand("copy") ? "Copied" : "Copy it from the address bar";
  text.remove();
  copy.focus();
});
`;

const hashOf = (text: string) => `'sha256-${createHash("sha256").update(text).digest("base64")}'`;

export const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** One HTML answer that asks nobody for anything else. */
type Page = { html: string; policy: string };

function page(title: string, body: string, script: string): Page {
  return {
    html: `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="${color("bg")}">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
<script>${script}</script>
</body>
</html>
`,
    policy: [
      "default-src 'none'",
      `style-src ${hashOf(STYLE)}`,
      `script-src ${hashOf(script)}`,
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  };
}

const INSTALL = `<section>
<h2><span class="number">1</span>Install the app</h2>
<a class="button main" id="download" href="/cairn.apk" download>Download</a>
<div class="steps">
<p>It isn't from a store, so expect warnings:</p>
<ul>
<li>In the browser, tap <b>Download anyway</b>.</li>
<li>Open the file, tap <b>Settings</b>, turn on <b>Allow from this source</b>, go back and tap <b>Install</b>.</li>
<li>If Play Protect asks, tap <b>Scan app</b>.</li>
</ul>
</div>
</section>`;

const SAMSUNG = `<section class="tip">
<h2>Samsung phone?</h2>
<p>If it blocks the app, turn off Auto Blocker in Settings &gt; Security and privacy.</p>
</section>`;

/** Download and Connect; without an app here, only Connect. */
export function openPage(name: string, app: { id: string } | null): Page {
  const pc = escapeHtml(name);
  const connect = `<section>
<h2>${app ? '<span class="number">2</span>Come back here and connect' : "Connect the app"}</h2>
<a class="button${app ? "" : " main"}" id="connect" data-name="${pc}" data-app="${escapeHtml(app?.id ?? APP_ID)}" hidden>Connect</a>
<p id="note"><noscript>Turn on JavaScript in the browser to connect.</noscript></p>
</section>`;
  const header = `<header>
<h1>Cairn for Android</h1>
<p>From ${pc}, over your Wi-Fi.</p>
</header>`;
  const parts = app ? [header, INSTALL, connect, SAMSUNG] : [header, connect];
  return page("Cairn for Android", parts.join("\n"), SCRIPT);
}

/** The same link on a computer: Cairn in this browser, or the Windows app, which has it pasted. */
export function openPageOnComputer(name: string): Page {
  const server = escapeHtml(name);
  return page(
    "Cairn",
    `<header>
<h1>Connect to ${server}</h1>
</header>
<section>
<h2>In this browser</h2>
<p>It will warn you first, because Cairn makes its own certificate. Choose <b>Advanced</b>, then continue.</p>
<a class="button main" id="open">Open Cairn</a>
</section>
<section>
<h2>In Cairn for Windows</h2>
<p>Paste this link there.</p>
<button class="button" id="copy">Copy link</button>
</section>`,
    COMPUTER_SCRIPT,
  );
}

const closed = (again: string) =>
  page(
    "Cairn",
    `<header>
<h1>This page has closed.</h1>
<p>${again}</p>
</header>`,
    CLOSED_SCRIPT,
  );
const CLOSED = closed("On the PC, open Settings &gt; Devices and choose Add a device.");
const CLOSED_IN_CONTAINER = closed(
  "Run <b>docker exec cairn pair</b> on the server again. Or on a connected PC, open Settings &gt; Devices and choose Add a device.",
);

/** `?phone` is from COMPUTER_SCRIPT, and `?no-app` from the phone's page. */
const onComputer = (req: IncomingMessage) => {
  const browser = req.headers["user-agent"] ?? "";
  return (
    !/\?(phone|no-app)$/.test(req.url ?? "") &&
    /Windows NT|Macintosh|X11|Linux|CrOS/.test(browser) &&
    !/Android/.test(browser)
  );
};

/** What the home port answers without TLS: this page and the app, and only while a link is open. */
export function phonePageListener(deps: {
  isOpen: () => boolean;
  name: string;
  app: () => PhoneAppFile | null;
  /** The link can come from `docker exec cairn pair`. */
  inContainer?: boolean;
}): RequestListener {
  const isClosed = deps.inContainer ? CLOSED_IN_CONTAINER : CLOSED;
  return (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, headers: Record<string, string>, body: string) => {
      res.writeHead(status, {
        ...headers,
        "Content-Length": String(Buffer.byteLength(body)),
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(req.method === "HEAD" ? undefined : body);
    };
    const sendPage = (status: number, { html, policy }: Page) => {
      const type = "text/html; charset=utf-8";
      send(status, { "Content-Type": type, "Content-Security-Policy": policy }, html);
    };
    const path = req.method === "GET" || req.method === "HEAD" ? req.url?.split("?")[0] : null;
    if (path === "/") {
      if (!deps.isOpen()) sendPage(200, isClosed);
      else {
        const { name, app } = deps;
        sendPage(200, onComputer(req) ? openPageOnComputer(name) : openPage(name, app()));
      }
      return;
    }
    if (path === "/cairn.apk") {
      const app = deps.isOpen() ? deps.app() : null;
      if (!app) {
        sendPage(404, isClosed);
        return;
      }
      res.writeHead(200, apkHeaders(app));
      if (req.method === "HEAD") res.end();
      // A phone that stops halfway isn't a problem here.
      else pipeline(createReadStream(app.file, { end: app.size - 1 }), res, () => {});
      return;
    }
    send(404, { "Content-Type": "text/plain" }, "Not found");
  };
}
