// Generates platform files from docs/design-system/tokens.json, the single source for styling
// tokens (CLAUDE.md). `node scripts/design-tokens.ts` writes them; `--check` fails if any is stale.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

interface Token {
  name: string;
  value: string;
}

interface TypeStyle {
  name: string;
  fontSize: string;
  lineHeight: string;
  fontWeight: number;
  letterSpacing?: string;
}

export interface Tokens {
  color: { tokens: Token[] };
  type: { families: Record<string, string>; groups: { styles: TypeStyle[] }[] };
  spacing: { tokens: Token[] };
  radius: { tokens: Token[] };
  size: { tokens: Token[] };
  shadow: { tokens: Token[] };
  motion: { tokens: Token[] };
}

const HEADER =
  "Generated from docs/design-system/tokens.json by scripts/design-tokens.ts. Do not edit.";

/** Color values with `{other}` references replaced by the referenced hex. */
export function resolveColors(tokens: Token[]): Map<string, string> {
  const raw = new Map(tokens.map((t) => [t.name, t.value]));
  const resolve = (name: string, seen: string[]): string => {
    const value = raw.get(name);
    if (value === undefined) throw new Error(`Unknown color token: ${name}`);
    const ref = /^\{([a-z0-9-]+)\}$/.exec(value)?.[1];
    if (ref === undefined) {
      if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`Bad color for ${name}: ${value}`);
      return value.toLowerCase();
    }
    if (seen.includes(ref))
      throw new Error(`Circular color reference: ${[...seen, ref].join(" → ")}`);
    return resolve(ref, [...seen, ref]);
  };
  return new Map(tokens.map((t) => [t.name, resolve(t.name, [t.name])]));
}

function px(value: string, name: string): number {
  const match = /^(\d+(?:\.\d+)?)px$/.exec(value);
  if (!match) throw new Error(`Expected a px value for ${name}: ${value}`);
  return Number(match[1]);
}

function em(value: string, name: string): number {
  const match = /^(-?\d+(?:\.\d+)?)em$/.exec(value);
  if (!match) throw new Error(`Expected an em value for ${name}: ${value}`);
  return Number(match[1]);
}

function ms(value: string, name: string): number {
  const match = /^(\d+)ms$/.exec(value);
  if (!match) throw new Error(`Expected an ms value for ${name}: ${value}`);
  return Number(match[1]);
}

/** "cubic-bezier(0.2, 0, 0, 1)" → [0.2, 0, 0, 1]. */
export function bezier(value: string, name: string): number[] {
  const match = /^cubic-bezier\(([^)]*)\)$/.exec(value);
  const parts = match?.[1]?.split(",").map((p) => Number(p.trim())) ?? [];
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Expected cubic-bezier(x1, y1, x2, y2) for ${name}: ${value}`);
  }
  return parts;
}

const durations = (t: Tokens) => t.motion.tokens.filter((tok) => tok.name.startsWith("duration-"));
const easings = (t: Tokens) => t.motion.tokens.filter((tok) => tok.name.startsWith("ease-"));

const typeStyles = (t: Tokens) => t.type.groups.flatMap((g) => g.styles);
const dimensionTokens = (t: Tokens) => [...t.spacing.tokens, ...t.radius.tokens, ...t.size.tokens];

/** "surface-raised" → "SurfaceRaised", "space-1" → "Space1". */
const pascal = (name: string) =>
  name
    .split("-")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

export function css(t: Tokens): string {
  const colors = resolveColors(t.color.tokens);
  const lines = [`/* ${HEADER} */`, ":root {"];
  for (const [name, value] of colors) lines.push(`  --${name}: ${value};`);
  lines.push("");
  for (const tok of dimensionTokens(t))
    lines.push(`  --${tok.name}: ${px(tok.value, tok.name)}px;`);
  for (const tok of t.shadow.tokens) lines.push(`  --${tok.name}: ${tok.value};`);
  lines.push("");
  for (const tok of durations(t)) lines.push(`  --${tok.name}: ${ms(tok.value, tok.name)}ms;`);
  for (const tok of easings(t)) {
    lines.push(`  --${tok.name}: cubic-bezier(${bezier(tok.value, tok.name).join(", ")});`);
  }
  lines.push("");
  for (const [family, stack] of Object.entries(t.type.families)) {
    lines.push(`  --font-${family}: ${stack};`);
  }
  for (const s of typeStyles(t)) {
    const size = px(s.fontSize, s.name);
    const line = px(s.lineHeight, s.name);
    lines.push(`  --font-${s.name}: ${s.fontWeight} ${size}px/${line}px var(--font-sans);`);
    if (s.letterSpacing) lines.push(`  --tracking-${s.name}: ${em(s.letterSpacing, s.name)}em;`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

const kotlinColor = (hex: string) => `Color(0xFF${hex.slice(1).toUpperCase()})`;

export function kotlin(t: Tokens): string {
  const colors = resolveColors(t.color.tokens);
  const lines = [
    `// ${HEADER}`,
    "package app.cairn.android.ui",
    "",
    "import androidx.compose.animation.core.CubicBezierEasing",
    "import androidx.compose.ui.graphics.Color",
    "import androidx.compose.ui.text.TextStyle",
    "import androidx.compose.ui.text.font.FontWeight",
    "import androidx.compose.ui.unit.dp",
    "import androidx.compose.ui.unit.em",
    "import androidx.compose.ui.unit.sp",
    "",
    "/** Raw design tokens. Screens use [CairnColors], MaterialTheme and these sizes; never hex values. */",
    "object CairnTokens {",
  ];
  for (const [name, value] of colors) lines.push(`    val ${pascal(name)} = ${kotlinColor(value)}`);
  lines.push("");
  for (const tok of dimensionTokens(t))
    lines.push(`    val ${pascal(tok.name)} = ${px(tok.value, tok.name)}.dp`);
  lines.push("");
  lines.push(
    "    /** Motion (docs/design-system/motion.md): durations in ms and easing curves. */",
  );
  for (const tok of durations(t))
    lines.push(`    const val ${pascal(tok.name)} = ${ms(tok.value, tok.name)}`);
  for (const tok of easings(t)) {
    const args = bezier(tok.value, tok.name).map((n) => `${n}f`);
    lines.push(`    val ${pascal(tok.name)} = CubicBezierEasing(${args.join(", ")})`);
  }
  lines.push("");
  lines.push("    /** Type styles without a font family; the theme adds Inter. */");
  for (const s of typeStyles(t)) {
    const parts = [
      `fontSize = ${px(s.fontSize, s.name)}.sp`,
      `lineHeight = ${px(s.lineHeight, s.name)}.sp`,
      `fontWeight = FontWeight.W${s.fontWeight}`,
    ];
    if (s.letterSpacing) parts.push(`letterSpacing = ${em(s.letterSpacing, s.name)}.em`);
    lines.push(`    val Type${pascal(s.name)} = TextStyle(${parts.join(", ")})`);
  }
  lines.push("}", "");
  return lines.join("\n");
}

export function androidXml(t: Tokens): string {
  const colors = resolveColors(t.color.tokens);
  const lines = ['<?xml version="1.0" encoding="utf-8"?>', `<!-- ${HEADER} -->`, "<resources>"];
  for (const [name, value] of colors) {
    lines.push(`    <color name="cairn_${name.replaceAll("-", "_")}">${value}</color>`);
  }
  lines.push("</resources>", "");
  return lines.join("\n");
}

/** Colors for the desktop shell's native windows (e.g. the popup's background before it loads). */
export function rust(t: Tokens): string {
  const colors = resolveColors(t.color.tokens);
  const lines = [`//! ${HEADER}`, "#![allow(dead_code)]", ""];
  for (const [name, value] of colors) {
    const [r, g, b] = [1, 3, 5].map((i) => `0x${value.slice(i, i + 2)}`);
    lines.push(
      `pub const ${name.toUpperCase().replaceAll("-", "_")}: [u8; 3] = [${r}, ${g}, ${b}];`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const android = "apps/android/app/src/main";
export const outputs: [string, (t: Tokens) => string][] = [
  ["apps/web/src/tokens.css", css],
  [`${android}/kotlin/app/cairn/android/ui/CairnTokens.kt`, kotlin],
  [`${android}/res/values/cairn_tokens.xml`, androidXml],
  ["apps/desktop/src-tauri/src/tokens.rs", rust],
];

function main() {
  const check = process.argv.includes("--check");
  const tokens = JSON.parse(
    readFileSync(join(root, "docs/design-system/tokens.json"), "utf8"),
  ) as Tokens;
  const stale: string[] = [];
  for (const [file, generate] of outputs) {
    const path = join(root, file);
    const next = generate(tokens);
    let current: string | null = null;
    try {
      current = readFileSync(path, "utf8").replaceAll("\r\n", "\n");
    } catch {
      current = null;
    }
    if (current === next) continue;
    if (check) stale.push(file);
    else {
      writeFileSync(path, next);
      console.log(`wrote ${file}`);
    }
  }
  if (stale.length > 0) {
    console.error(`Out of date (run pnpm tokens):\n  ${stale.join("\n  ")}`);
    process.exit(1);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
