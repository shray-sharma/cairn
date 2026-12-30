import { describe, expect, it } from "vitest";
import { duration, toBase64 } from "./recorder.ts";

describe("recorder helpers", () => {
  it("encodes a clip larger than one piece", async () => {
    const bytes = new Uint8Array(100_000).map((_, i) => i % 256);
    const encoded = await toBase64(new Blob([bytes]));
    expect(encoded).toBe(Buffer.from(bytes).toString("base64"));
  });

  it("shows the time as m:ss", () => {
    expect(duration(7.9)).toBe("0:07");
    expect(duration(150)).toBe("2:30");
  });
});
