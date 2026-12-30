import { describe, expect, it } from "vitest";
import { bezier, css, kotlin, resolveColors, type Tokens } from "./design-tokens.ts";

const tokens: Tokens = {
  color: {
    tokens: [
      { name: "bg-sunken", value: "#0A0D1D" },
      { name: "on-accent", value: "{bg-sunken}" },
      { name: "alias", value: "{on-accent}" },
    ],
  },
  type: {
    families: { sans: "Inter, sans-serif" },
    groups: [
      {
        styles: [
          {
            name: "overline",
            fontSize: "11px",
            lineHeight: "14px",
            fontWeight: 500,
            letterSpacing: "0.08em",
          },
        ],
      },
    ],
  },
  spacing: { tokens: [{ name: "space-1", value: "4px" }] },
  radius: { tokens: [] },
  size: { tokens: [] },
  shadow: { tokens: [] },
  motion: {
    tokens: [
      { name: "duration-fast", value: "120ms" },
      { name: "ease-out", value: "cubic-bezier(0.2, 0, 0, 1)" },
    ],
  },
};

describe("design tokens", () => {
  it("resolves references, including chains", () => {
    const colors = resolveColors(tokens.color.tokens);
    expect(colors.get("on-accent")).toBe("#0a0d1d");
    expect(colors.get("alias")).toBe("#0a0d1d");
  });

  it("rejects unknown and circular references", () => {
    expect(() => resolveColors([{ name: "a", value: "{b}" }])).toThrow(/Unknown/);
    expect(() =>
      resolveColors([
        { name: "a", value: "{b}" },
        { name: "b", value: "{a}" },
      ]),
    ).toThrow(/Circular/);
  });

  it("rejects a malformed curve", () => {
    expect(() => bezier("ease", "ease-x")).toThrow(/cubic-bezier/);
  });

  it("names CSS variables after the tokens", () => {
    const out = css(tokens);
    expect(out).toContain("--on-accent: #0a0d1d;");
    expect(out).toContain("--space-1: 4px;");
    expect(out).toContain("--font-overline: 500 11px/14px var(--font-sans);");
    expect(out).toContain("--tracking-overline: 0.08em;");
    expect(out).toContain("--duration-fast: 120ms;");
    expect(out).toContain("--ease-out: cubic-bezier(0.2, 0, 0, 1);");
  });

  it("writes Kotlin constants", () => {
    const out = kotlin(tokens);
    expect(out).toContain("val OnAccent = Color(0xFF0A0D1D)");
    expect(out).toContain("val Space1 = 4.dp");
    expect(out).toContain("letterSpacing = 0.08.em");
    expect(out).toContain("const val DurationFast = 120");
    expect(out).toContain("val EaseOut = CubicBezierEasing(0.2f, 0f, 0f, 1f)");
  });
});
