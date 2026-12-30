// Turns recordings into text on this computer (SPEC 4.9a): ffmpeg converts one, then NVIDIA's
// Parakeet reads it, run by whisper.cpp's parakeet-cli. It needs no graphics card, and uses one if
// its folder has the files for it. It's started per recording, so nothing stays in memory after.
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { Transcriber } from "./voice.ts";
import {
  cutAtMissed,
  quietIn,
  SAMPLES_PER_S,
  splitAtPauses,
  wavFile,
  wavSamples,
  wavSeconds,
} from "./wav.ts";

const run = promisify(execFile);

/** Shorter than this there's no word in it. */
const LEAST_S = 0.25;
/** How often what was missed is read again: what's left then is noise. */
const AGAIN = 2;
/** A slow PC takes about half the recording's length; this only catches a hang. */
const timeoutMs = (seconds: number) => Math.round((10 * 60 + 2 * seconds) * 1000);
/** Half the processor: the PC stays usable, and more isn't much faster. */
export const halfTheProcessor = (): number =>
  Math.min(8, Math.max(1, Math.floor(availableParallelism() / 2)));

export type Parakeet = {
  /** parakeet-cli.exe */
  bin: string;
  model: string;
  ffmpeg: string;
  /** What `audio.model` says about what it wrote. */
  name: string;
};

/** What was said in a piece of sound, and when each word was, in seconds. */
export type Heard = { text: string; at: number[] };
/** Reads pieces of sound, in order. Injected so tests don't need the real one. */
export type Reader = (pieces: Buffer[]) => Promise<Heard[]>;

/**
 * The text of a whole recording. Parakeet sometimes stops in the middle of a piece, without a word
 * about it: a part with sound but no text is read again, by itself.
 */
export async function readAll(samples: Buffer, read: Reader): Promise<string> {
  const quiet = quietIn(samples);
  const texts = async (pieces: Buffer[], again: number): Promise<string[]> => {
    const heard = await read(pieces);
    const parts = pieces.map((piece, i) => {
      const { text, at } = heard[i]!;
      // Text without times: there's no telling what was missed.
      if (again === 0 || (text && at.length === 0)) return [];
      return cutAtMissed(piece, at, quiet) ?? [];
    });
    // All of them in one go: the program takes a second or more to start.
    const more = parts.flat();
    const found = more.length > 0 ? await texts(more, again - 1) : [];
    return pieces.map((_, i) => {
      const inParts = oneText(found.splice(0, parts[i]!.length).join(" "));
      return inParts.length > heard[i]!.text.length ? inParts : heard[i]!.text;
    });
  };
  const pieces = splitAtPauses(samples, quiet);
  return pieces.length > 0 ? oneText((await texts(pieces, AGAIN)).join(" ")) : "";
}

export function parakeetTranscriber(programs: Parakeet, tmpDir: string): Transcriber {
  const { name: model } = programs;
  return async (clipPath) => {
    mkdirSync(tmpDir, { recursive: true });
    const dir = mkdtempSync(path.join(tmpDir, "clip-"));
    try {
      const wav = path.join(dir, "full.wav");
      await run(
        programs.ffmpeg,
        ["-nostdin", "-loglevel", "error", "-y", "-i", clipPath, "-map", "0:a"].concat([
          "-ar",
          String(SAMPLES_PER_S),
          "-ac",
          "1",
          "-c:a",
          "pcm_s16le",
          wav,
        ]),
        { timeout: timeoutMs(0), windowsHide: true },
      );
      const durationS = wavSeconds(statSync(wav).size);
      if (durationS < LEAST_S) return { text: "", durationS, model };
      const text = await readAll(wavSamples(readFileSync(wav)), (pieces) =>
        readPieces(programs, dir, pieces, durationS),
      );
      return { text, durationS, model };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

async function readPieces(
  { bin, model }: Parakeet,
  dir: string,
  pieces: Buffer[],
  durationS: number,
): Promise<Heard[]> {
  const files = pieces.flatMap((samples, i) => {
    const file = path.join(dir, `${i}.wav`);
    writeFileSync(file, wavFile(samples));
    return ["-f", file];
  });
  // -ps: when each word was said, on stderr.
  const args = ["-m", model, "-t", String(halfTheProcessor()), "-np", "-ps", ...files];
  const options = { timeout: timeoutMs(durationS), windowsHide: true, maxBuffer: 32 * 1024 * 1024 };
  const { stdout, stderr } = await run(bin, args, options).catch((err: unknown) => {
    // Its own message has everything the program wrote, and that's what was said.
    const { code, signal } = err as { code?: unknown; signal?: unknown };
    throw new Error(`parakeet-cli stopped (${String(signal ?? code)})`);
  });
  return heardIn(stdout, stderr, pieces.length);
}

/** What it wrote: a line of text for each piece, and the words' times on stderr. */
export function heardIn(stdout: string, stderr: string, pieces: number): Heard[] {
  // It goes on after a piece it couldn't read, and ends as if all was well.
  if (/^error: /m.test(stderr)) throw new Error("parakeet-cli couldn't read all of it");
  const texts = stdout.split(/\r?\n/);
  const times = stderr
    .split(/reading audio data from /)
    .slice(1)
    .map((part) => [...part.matchAll(/ t0= *(\d+) /g)].map((m) => Number(m[1]) / 100));
  return Array.from({ length: pieces }, (_, i) => ({
    text: oneText(texts[i] ?? ""),
    at: times[i] ?? [],
  }));
}

/** Words with single spaces between them. */
export const oneText = (text: string): string => text.replace(/\s+/g, " ").trim();
