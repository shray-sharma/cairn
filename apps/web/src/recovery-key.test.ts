import { RecoveryKey } from "@cairn/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newRecoveryKey } from "./recovery-key.ts";

afterEach(() => vi.restoreAllMocks());

describe("newRecoveryKey", () => {
  it("is one the server takes, and another each time", () => {
    const keys = Array.from({ length: 500 }, newRecoveryKey);
    for (const key of keys) expect(RecoveryKey.safeParse(key).success).toBe(true);
    expect(new Set(keys).size).toBe(500);
  });

  it("uses every character the server takes, equally often", () => {
    let next = 0;
    vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      (array as unknown as Uint8Array)[0] = next++ % 256;
      return array;
    });
    // Each byte once gives 240 characters: ten keys.
    const counts = new Map<string, number>();
    for (const char of Array.from({ length: 10 }, newRecoveryKey).join("").replaceAll("-", "")) {
      counts.set(char, (counts.get(char) ?? 0) + 1);
    }
    const taken = Array.from({ length: 128 }, (_, i) => String.fromCharCode(i)).filter(
      (c) => RecoveryKey.safeParse(Array.from({ length: 6 }, () => c.repeat(4)).join("-")).success,
    );
    expect([...counts.keys()].toSorted()).toEqual(taken);
    expect(new Set(counts.values())).toEqual(new Set([8]));
  });
});
