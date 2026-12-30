import { describe, expect, it } from "vitest";
import { oneText } from "./parakeet.ts";
import { SAMPLES_PER_S, splitAtPauses, wavFile, wavSamples, wavSeconds } from "./wav.ts";

/** Loud everywhere, except for 0.6 s from each of these seconds. */
function speech(seconds: number, pauses: number[]): Buffer {
  const samples = Buffer.alloc(seconds * SAMPLES_PER_S * 2);
  for (let i = 0; i < samples.length / 2; i++) {
    const at = i / SAMPLES_PER_S;
    const quiet = pauses.some((from) => at >= from && at < from + 0.6);
    samples.writeInt16LE(Math.round(Math.sin(i / 7) * (quiet ? 40 : 8000)), i * 2);
  }
  return samples;
}

const seconds = (piece: Buffer) => piece.length / 2 / SAMPLES_PER_S;

describe("WAV files", () => {
  it("cuts long sound in its pauses, and loses none of it", () => {
    const samples = speech(200, [40, 71, 140]);
    const pieces = splitAtPauses(samples);
    expect(pieces).toHaveLength(3);
    // In the pauses at 71 and 140: the one at 40 is earlier than it has to be.
    const first = seconds(pieces[0]!);
    expect(first).toBeCloseTo(71.3, 0);
    expect(first + seconds(pieces[1]!)).toBeCloseTo(140.3, 0);
    expect(Buffer.concat(pieces).equals(samples)).toBe(true);
  });

  it("keeps short sound whole, and never makes a piece over 90 seconds", () => {
    expect(splitAtPauses(speech(90, [70]))).toHaveLength(1);
    for (const piece of splitAtPauses(speech(275, []))) {
      expect(seconds(piece)).toBeLessThanOrEqual(90);
      expect(piece.length % 2).toBe(0);
    }
  });

  it("finds the samples behind what ffmpeg writes before them", () => {
    const samples = speech(1, []);
    const plain = wavFile(samples);
    expect(wavSamples(plain).equals(samples)).toBe(true);
    expect(wavSeconds(plain.length)).toBe(1);
    const list = Buffer.from("LIST\x05\x00\x00\x00INFO!\x00", "latin1");
    const file = Buffer.concat([plain.subarray(0, 36), list, plain.subarray(36)]);
    expect(wavSamples(file).equals(samples)).toBe(true);
    expect(wavSamples(Buffer.from("not a WAV file")).length).toBe(0);
  });

  it("reads the lines of the pieces as one text", () => {
    expect(oneText("Felt tired today.\r\n\r\nBut the walk helped.\r\n")).toBe(
      "Felt tired today. But the walk helped.",
    );
    expect(oneText("\r\n")).toBe("");
  });
});
