// What the installer's window (window.nsh) takes from the design system: Cairn's mark on the app's
// background colour, and the colours. NSIS needs a BMP; the Tauri CLI draws the SVG, so nothing extra
// is installed.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { resolveColors, type Tokens } from "../../scripts/design-tokens.ts";

const root = path.join(import.meta.dirname, "..", "..");
/** Four times the size at 100 % display scaling. window.nsh scales it down smoothly. */
const SIZE = 192;
/** The logo's stones don't fill its square, so that is drawn larger: they're as high as SIZE. */
const MARK = 264;
/** The colours that window.nsh uses, as COLOUR_BG and so on. */
const COLOURS = [
  "bg",
  "text",
  "text-soft",
  "text-muted",
  "accent",
  "on-accent",
  "surface-raised",
  "border-strong",
  "border-control",
  "divider",
];

type Image = { width: number; height: number; rgba: Buffer };

/** Reads the one kind of PNG the Tauri CLI writes: 8-bit RGBA, not interlaced. */
function readPng(png: Buffer): Image {
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  if (png.readUInt32BE(24) !== 0x08060000) throw new Error("not an 8-bit RGBA PNG");
  const data: Buffer[] = [];
  for (let at = 8; at < png.length;) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT") {
      data.push(png.subarray(at + 8, at + 8 + length));
    }
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(data));
  const row = width * 4;
  const rgba = Buffer.alloc(row * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const at = y * row + x;
      const left = x >= 4 ? rgba[at - 4]! : 0;
      const up = y > 0 ? rgba[at - row]! : 0;
      const corner = x >= 4 && y > 0 ? rgba[at - row - 4]! : 0;
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]!;
      rgba[at] = raw[y * (row + 1) + 1 + x]! + guess;
    }
  }
  return { width, height, rgba };
}

function paeth(left: number, up: number, corner: number): number {
  const p = left + up - corner;
  const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
  if (a <= b && a <= c) return left;
  return b <= c ? up : corner;
}

/** A square 24-bit BMP with `mark` in the middle of a plain background. */
function picture(mark: Image, size: number, background: string): Buffer {
  const [width, height] = [size, size];
  const back = Buffer.from(background.slice(1), "hex");
  const row = Math.ceil((width * 3) / 4) * 4;
  const bmp = Buffer.alloc(54 + row * height);
  bmp.write("BM");
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(row * height, 34);
  const dx = Math.round((mark.width - width) / 2);
  const dy = Math.round((mark.height - height) / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [mx, my] = [x + dx, y + dy];
      const inside = mx >= 0 && my >= 0 && mx < mark.width && my < mark.height;
      const from = (my * mark.width + mx) * 4;
      const alpha = inside ? mark.rgba[from + 3]! / 255 : 0;
      // Bottom row first, blue before red.
      const to = 54 + (height - 1 - y) * row + x * 3;
      for (let c = 0; c < 3; c++) {
        const colour = alpha ? mark.rgba[from + c]! : 0;
        bmp[to + 2 - c] = Math.round(colour * alpha + back[c]! * (1 - alpha));
      }
    }
  }
  return bmp;
}

/** Writes mark.bmp and colours.nsh to the folder `work`, which is used for the steps in between. */
export function writeLook(work: string): void {
  mkdirSync(work, { recursive: true });
  const tokens = JSON.parse(
    readFileSync(path.join(root, "docs/design-system/tokens.json"), "utf8"),
  ) as Tokens;
  const colours = resolveColors(tokens.color.tokens);
  const colour = (name: string) => {
    const value = colours.get(name);
    if (!value || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`no plain colour called ${name}`);
    return value.slice(1);
  };
  // Windows' own functions want blue before red: COLOURREF_BG.
  const defines = COLOURS.flatMap((name) => {
    const [id, rgb] = [name.toUpperCase().replaceAll("-", "_"), colour(name)];
    const bgr = `${rgb.slice(4)}${rgb.slice(2, 4)}${rgb.slice(0, 2)}`;
    return [`!define COLOUR_${id} "${rgb}"`, `!define COLOURREF_${id} 0x${bgr}`];
  });
  writeFileSync(path.join(work, "colours.nsh"), `${defines.join("\n")}\n`);
  const logo = readFileSync(
    path.join(root, "docs/design-system/assets/Logo/cairn-app-icon.svg"),
    "utf8",
  );
  // Without its rounded tile, only the stones are left.
  const svg = path.join(work, "mark.svg");
  writeFileSync(
    svg,
    logo.replace(/<metadata>[\s\S]*?<\/metadata>/g, "").replace(/<rect[^>]*>/, ""),
  );
  const tauri = path.join(root, "apps/desktop/node_modules/@tauri-apps/cli/tauri.js");
  execFileSync(process.execPath, [tauri, "icon", svg, "-o", work, "-p", String(MARK)], {
    cwd: path.join(root, "apps/desktop"),
    stdio: "ignore",
  });
  const mark = readPng(readFileSync(path.join(work, `${MARK}x${MARK}.png`)));
  writeFileSync(path.join(work, "mark.bmp"), picture(mark, SIZE, `#${colour("bg")}`));
}
