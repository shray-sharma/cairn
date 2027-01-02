import { expect, test } from "vitest";
import { codeIn } from "./link.ts";

const HASH = "q6urq6urq6urq6urq6urq6urq6urq6urq6urq6urq6s";

test.each([
  ["#K7QM-4XRT-9WPB", "K7QM-4XRT-9WPB"],
  ["http://localhost:4180/#K7QM-4XRT-9WPB", "K7QM-4XRT-9WPB"],
  [`#K7QM4XRT.${HASH}`, "K7QM4XRT"],
  [` http://192.168.1.50:4182/#K7QM4XRT.${HASH} `, "K7QM4XRT"],
  ["", null],
  ["#capture", null],
  ["#settings/server", null],
  ["K7QM-4XRT", null],
])("%s", (text, code) => {
  expect(codeIn(text)).toBe(code);
});
