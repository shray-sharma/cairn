// Renders the Windows icons from the logo and the token colors (platforms.md): the app's own, and
// the tray's three. Uses the Tauri CLI's SVG rasterizer, so no extra dependency. Run by hand after a
// logo or token change: `node scripts/desktop-icons.ts`.
import { execSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveColors, type Tokens } from "./design-tokens.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const icons = join(root, "apps/desktop/src-tauri/icons");
const logo = readFileSync(join(root, "docs/design-system/assets/Logo/cairn-app-icon.svg"), "utf8");
const tokens = JSON.parse(
  readFileSync(join(root, "docs/design-system/tokens.json"), "utf8"),
) as Tokens;
const colors = resolveColors(tokens.color.tokens);
const color = (name: string) => {
  const value = colors.get(name);
  if (!value) throw new Error(`Unknown color token: ${name}`);
  return value;
};

const circle = (r: number, fill: string) => `<circle cx="412" cy="100" r="${r}" fill="${fill}"/>`;

/** The logo with its stones moved left for a dot at the top right, with a gap around it. */
function withDot(dot: string): string {
  return logo
    .replace(/<rect[^>]*>/, (tile) => `${tile}<g transform="translate(-28 0)">`)
    .replace("</svg>", `</g>${circle(124, color("bg"))}${circle(92, dot)}</svg>`);
}

const work = mkdtempSync(join(tmpdir(), "cairn-icons-"));
/** Renders an SVG with `tauri icon` and returns the folder with its files. */
function render(name: string, svg: string, options = ""): string {
  const input = join(work, `${name}.svg`);
  const dir = join(work, name);
  writeFileSync(input, svg);
  execSync(`pnpm --filter @cairn/desktop exec tauri icon "${input}" -o "${dir}" ${options}`, {
    cwd: root,
    stdio: "ignore",
  });
  return dir;
}

try {
  const app = render("app", logo);
  for (const file of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico"]) {
    copyFileSync(join(app, file), join(icons, file));
    console.log(`wrote icons/${file}`);
  }
  mkdirSync(join(icons, "tray"), { recursive: true });
  // The dot is white for a check-in, because a teal one is lost beside the stones.
  const tray: [string, string][] = [
    ["idle", logo],
    ["pending", withDot(color("text"))],
    ["attention", withDot(color("attention"))],
  ];
  for (const [name, svg] of tray) {
    // 32 px: Windows scales it down for 16, 20 and 24 px tray slots.
    copyFileSync(join(render(name, svg, "-p 32"), "32x32.png"), join(icons, `tray/${name}.png`));
    console.log(`wrote icons/tray/${name}.png`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
