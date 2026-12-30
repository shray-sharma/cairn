import { encode } from "uqr";
import { describe, expect, it } from "vitest";
import { qrPath } from "./qr.ts";

/** What the path fills, module by module. */
function filled(size: number, path: string): boolean[][] {
  const grid = Array.from({ length: size }, () => Array.from({ length: size }, () => false));
  const runs = [...path.matchAll(/M(\d+) (\d+)h(\d+)v1H(\d+)z/g)];
  // Nothing in it but these.
  expect(runs.map((r) => r[0]).join("")).toBe(path);
  for (const [, x, y, width, back] of runs) {
    expect(back).toBe(x);
    for (let i = 0; i < Number(width); i++) grid[Number(y)]![Number(x) + i] = true;
  }
  return grid;
}

describe("qrPath", () => {
  it.each([
    "http://10.0.0.2:4182/#K7QM4XRT.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
    "http://255.255.255.255:65535/#K7QM4XRT.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
  ])("draws every module, and an empty edge of 4 around them: %s", (text) => {
    const { size, path } = qrPath(text);
    const code = encode(text, { ecc: "M", border: 0 });
    // Any address fits a code of the same size.
    expect(code.size).toBe(37);
    expect(size).toBe(37 + 8);
    const expected = Array.from({ length: size }, (_, y) =>
      Array.from({ length: size }, (__, x) => code.data[y - 4]?.[x - 4] ?? false),
    );
    expect(filled(size, path)).toEqual(expected);
  });
});
