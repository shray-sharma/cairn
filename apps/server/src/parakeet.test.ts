import { describe, expect, it } from "vitest";
import { heardIn, readAll, type Heard } from "./parakeet.ts";
import { SAMPLES_PER_S, wavSeconds, wavFile } from "./wav.ts";

const WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

type Part = { word: number; seconds: number } | { pause: number };

/** Words as tones of a second or so, each a little louder than the one before, over steady noise. */
function recording(parts: Part[], { gain = 1, noise = 0 } = {}): Buffer {
  const samples = parts.flatMap((part) => {
    const seconds = "pause" in part ? part.pause : part.seconds;
    const loud = "pause" in part ? 0 : 8000 + 1000 * part.word;
    return Array.from(
      { length: Math.round(seconds * SAMPLES_PER_S) },
      (_, i) => (i % 2 ? 1 : -1) * Math.max(noise, loud * gain),
    );
  });
  const buffer = Buffer.alloc(samples.length * 2);
  for (const [i, v] of samples.entries()) buffer.writeInt16LE(Math.round(v), i * 2);
  return buffer;
}

/**
 * Hears each word where it starts. Like Parakeet it misses everything after 2.5 s of quiet, and the
 * words it's told to `miss` unless they come first in a piece.
 */
function reader({ gain = 1, miss = [] as number[] } = {}) {
  const read: number[] = [];
  const hear = (piece: Buffer): Heard => {
    const text: string[] = [];
    const at: number[] = [];
    let last = -1;
    let quiet = 0;
    for (let i = 0; i < piece.length / 2; i++) {
      const word = (Math.abs(piece.readInt16LE(i * 2)) / gain - 8000) / 1000;
      if (word < -0.5) {
        quiet++;
        last = -1;
        continue;
      }
      if (quiet > 2.5 * SAMPLES_PER_S && text.length > 0) break;
      const n = Math.round(word);
      if (n !== last && !(miss.includes(n) && text.length > 0)) {
        text.push(WORDS[n]!);
        at.push(i / SAMPLES_PER_S);
      }
      last = n;
      quiet = 0;
    }
    return { text: text.join(" "), at };
  };
  return {
    read,
    pieces: (pieces: Buffer[]) => {
      read.push(pieces.length);
      return Promise.resolve(pieces.map(hear));
    },
  };
}

const said = (word: number, seconds = 1): Part => ({ word, seconds });
const pause = (seconds: number): Part => ({ pause: seconds });

/** How long the pieces are that a recording is read in, in seconds. */
const lengths = async (samples: Buffer) => {
  let seconds: number[] = [];
  await readAll(samples, (pieces) => {
    seconds = pieces.map((p) => wavSeconds(wavFile(p).length));
    return Promise.resolve(pieces.map(() => ({ text: "word", at: [0, 1, 2, 3, 4] })));
  });
  return seconds.map((s) => Math.round(s * 10) / 10);
};

describe("a whole recording as text", () => {
  const thinking = [said(1), pause(0.5), said(2), pause(12), said(3), pause(30), said(4)];

  it("has what was said after a long pause", async () => {
    const all = reader();
    expect(await readAll(recording(thinking), all.pieces)).toBe("one two three four");
    expect(all.read, "in one go").toEqual([3]);
  });

  it("also in a noisy room, and from someone who talks softly", async () => {
    // About -39 dB, louder than what used to count as silence.
    expect(await readAll(recording(thinking, { noise: 370 }), reader().pieces)).toBe(
      "one two three four",
    );
    // About -52 dB, quieter than that.
    const gain = 0.01;
    expect(await readAll(recording(thinking, { gain }), reader({ gain }).pieces)).toBe(
      "one two three four",
    );
  });

  it("reads a part with sound but no words again, by itself", async () => {
    const samples = recording([said(1), pause(1), said(2), pause(1), said(3), pause(1), said(4)]);
    const end = reader({ miss: [4] });
    expect(await readAll(samples, end.pieces)).toBe("one two three four");
    const middle = reader({ miss: [2] });
    expect(await readAll(samples, middle.pieces)).toBe("one two three four");
  });

  it("gives up on what has no words in it", async () => {
    const calls: number[] = [];
    const nothing = (pieces: Buffer[]) => {
      calls.push(pieces.length);
      return Promise.resolve(pieces.map(() => ({ text: "", at: [] })));
    };
    const humming = Array.from({ length: 12 }, () => [said(5), pause(0.5)]).flat();
    expect(await readAll(recording(humming), nothing)).toBe("");
    expect(calls).toEqual([1, 2, 4]);
    calls.length = 0;
    expect(await readAll(recording([pause(20)]), nothing)).toBe("");
    expect(calls, "silence isn't read").toEqual([]);
  });

  it("takes text without times as it is", async () => {
    const calls: number[] = [];
    const untimed = (pieces: Buffer[]) => {
      calls.push(pieces.length);
      return Promise.resolve(pieces.map(() => ({ text: "one two", at: [] })));
    };
    expect(await readAll(recording([said(1), pause(1), said(2), pause(1)]), untimed)).toBe(
      "one two",
    );
    expect(calls).toEqual([1]);
  });

  it("leaves out long pauses, but not what's softly said in one", async () => {
    // A piece has a second of the pause after it, and 0.3 s of the one before.
    expect(await lengths(recording([said(1), pause(12), said(2), pause(9)]))).toEqual([2, 2.3]);
    const murmur = recording([said(1), pause(5), said(2)]);
    for (let i = 3 * SAMPLES_PER_S; i < 4 * SAMPLES_PER_S; i++)
      murmur.writeInt16LE(i % 2 ? 60 : -60, i * 2);
    expect(await lengths(murmur)).toEqual([2, 3.7, 1.3]);
  });
});

const token = (t0: number, word: string) =>
  `  [ 0] id= 1441 frame= 82 dur_idx= 1 dur_val= 1 p=1.0000 plog=-0.0000 t0= ${t0} t1= 664 word_start=true "▁${word}"`;
const file = (n: number) => `read_audio_data: reading audio data from '${n}.wav' ...`;

describe("what parakeet-cli writes", () => {
  it("is a line for each piece, and when its words were said", () => {
    const stderr = [
      file(0),
      token(8, "Felt"),
      token(656, "tired."),
      file(1),
      file(2),
      token(24, "Better."),
    ];
    expect(heardIn("Felt  tired.\r\n\r\nBetter.\r\n", stderr.join("\r\n"), 3)).toEqual([
      { text: "Felt tired.", at: [0.08, 6.56] },
      { text: "", at: [] },
      { text: "Better.", at: [0.24] },
    ]);
  });

  it("is a failure when a piece couldn't be read, and the reason has none of the words", () => {
    const stderr = [file(0), token(8, "Secret"), "error: failed to process audio file '1.wav'"];
    const read = () => heardIn("Secret\r\n", stderr.join("\r\n"), 2);
    expect(read).toThrow("parakeet-cli couldn't read all of it");
  });
});
