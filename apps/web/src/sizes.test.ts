import { expect, test } from "vitest";
import { progressText, sizeText } from "./sizes.ts";

test("sizes are decimal: MB to the nearest 10, GB with one digit", () => {
  expect(sizeText(750_346_568)).toBe("750 MB");
  expect(sizeText(836_757_119)).toBe("840 MB");
  expect(sizeText(994_000_000)).toBe("990 MB");
  expect(sizeText(999_000_000)).toBe("1 GB");
  expect(sizeText(1_500_000_000)).toBe("1.5 GB");
});

test("progress is rounded down, in the whole's unit", () => {
  expect(progressText(0, 750_346_568)).toBe("0 of 750 MB");
  expect(progressText(319_999_999, 750_346_568)).toBe("310 of 750 MB");
  expect(progressText(390_000_000, 1_240_000_000)).toBe("0.3 of 1.2 GB");
});
