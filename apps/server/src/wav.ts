// The WAV files ffmpeg makes for the transcriber: 16 kHz, mono, 16-bit.

const HEADER_BYTES = 44;
export const SAMPLES_PER_S = 16_000;
const BYTES_PER_SAMPLE = 2;
const BYTES_PER_S = SAMPLES_PER_S * BYTES_PER_SAMPLE;

/** A piece's length: the transcriber's memory grows with it (90 s take 1.5 GB, 188 s 1.9 GB). */
const PIECE_S = 90;
/** The cut goes where it's quietest in this last part of a piece. */
const SEARCH_S = 30;
/** How long a quiet stretch has to be to count: shorter ones are inside words. */
const QUIET_S = 0.3;
const STEP_S = 0.02;
/** After a pause this long a new piece starts. */
const PAUSE_S = 2.5;
/** What a piece has of the pause before it, and of the one after. */
const BEFORE_S = 0.3;
const AFTER_S = 1;
/** This much sound without a word in it, in a stretch this long without one, was missed. */
const MISSED_SOUND_S = 0.6;
const MISSED_S = 2;
/** The least quiet between two words that were said apart. */
const GAP_S = 0.15;

export const wavSeconds = (fileBytes: number): number =>
  Math.max(0, fileBytes - HEADER_BYTES) / BYTES_PER_S;

/** The samples in a WAV file, without what comes before them. */
export function wavSamples(file: Buffer): Buffer {
  // ffmpeg may write its own chunk before the sound, so the header isn't always 44 bytes.
  let at = 12;
  while (at + 8 <= file.length) {
    const size = file.readUInt32LE(at + 4);
    if (file.toString("latin1", at, at + 4) === "data")
      return file.subarray(at + 8, Math.min(file.length, at + 8 + size));
    at += 8 + size + (size % 2);
  }
  return Buffer.alloc(0);
}

export function wavFile(samples: Buffer): Buffer {
  const header = Buffer.alloc(HEADER_BYTES);
  header.write("RIFF", 0, "latin1");
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8, "latin1");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLES_PER_S, 24);
  header.writeUInt32LE(BYTES_PER_S, 28);
  header.writeUInt16LE(BYTES_PER_SAMPLE, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "latin1");
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

const stepBytes = STEP_S * SAMPLES_PER_S * BYTES_PER_SAMPLE;

/** How loud each 20 ms is, in dB: 0 is the loudest there can be, speech is around -35 to -15. */
function levels(samples: Buffer): number[] {
  const all: number[] = [];
  for (let at = 0; at + stepBytes <= samples.length; at += stepBytes) {
    let sum = 0;
    for (let i = at; i < at + stepBytes; i += BYTES_PER_SAMPLE) sum += samples.readInt16LE(i) ** 2;
    const rms = Math.sqrt((sum * BYTES_PER_SAMPLE) / stepBytes) / 32_768;
    all.push(Math.max(-90, 20 * Math.log10(rms || 1e-9)));
  }
  return all;
}

/** Two levels that go by the recording itself: a fan can be louder than someone who talks softly. */
export type Quiet = {
  /** Below this it's a pause. */
  pause: number;
  /** Below this there's nothing but what's always there. */
  background: number;
  /** Speech stands out from that, or there's no sound at all: background can be left out. */
  clear: boolean;
};

export function quietIn(samples: Buffer): Quiet {
  const sorted = levels(samples).toSorted((x, y) => x - y);
  const at = (share: number) => sorted[Math.floor(share * (sorted.length - 1))] ?? -90;
  const speech = at(0.95);
  const clear = speech - at(0.1) >= 10 || speech < -60;
  // Soft speech is only a little louder than what's around it.
  const background = at(0.1) + Math.min(8, Math.max(4, (speech - at(0.1)) / 3));
  return { background, clear, pause: Math.max(background, Math.min(-45, speech - 25)) };
}

/**
 * Cuts sound where someone starts to speak again after a long pause. After a silence Parakeet can
 * miss everything that follows in the same piece, or make up words. So a long pause isn't in a
 * piece with speech: it's left out, or is a piece itself if there's more in it than background.
 */
function splitAfterPauses(samples: Buffer, quiet: Quiet): Buffer[] {
  const all = levels(samples);
  const pieces: Buffer[] = [];
  const add = (from: number, to: number) => {
    // The last one has what's left of a step.
    const end = to === all.length ? samples.length : to * stepBytes;
    if (end > from * stepBytes) pieces.push(samples.subarray(from * stepBytes, end));
  };
  let start = 0;
  let quietSince = 0;
  for (let i = 0; i <= all.length; i++) {
    const ends = i === all.length;
    if (!ends && all[i]! < quiet.pause) continue;
    if ((i - quietSince) * STEP_S >= PAUSE_S) {
      const from = quietSince === 0 ? 0 : quietSince + Math.round(AFTER_S / STEP_S);
      const to = ends ? i : i - Math.round(BEFORE_S / STEP_S);
      add(start, from);
      const soft = all.slice(from, to).filter((level) => level >= quiet.background).length;
      if (!quiet.clear || soft * STEP_S >= MISSED_SOUND_S) add(from, to);
      start = to;
    }
    quietSince = i + 1;
  }
  add(start, all.length);
  return pieces;
}

/** Cuts sound into pieces of at most 90 s: after long pauses, and otherwise in short ones. */
export const splitAtPauses = (samples: Buffer, quiet = quietIn(samples)): Buffer[] =>
  splitAfterPauses(samples, quiet).flatMap(splitLong);

/**
 * Cuts a piece around the first place in it with sound but no words, so that can be read again by
 * itself. Null if there's no such place. `heard`: when each word was said, in seconds.
 */
export function cutAtMissed(piece: Buffer, heard: number[], quiet: Quiet): Buffer[] | null {
  const loud = levels(piece).map((level) => level >= quiet.pause);
  const steps = [0, ...heard.map((at) => Math.round(at / STEP_S)), loud.length];
  for (const [n, since] of steps.slice(0, -1).entries()) {
    const until = steps[n + 1]!;
    if ((until - since) * STEP_S < MISSED_S) continue;
    // Not inside the word before it, or the one after.
    const first = n === 0 ? 0 : betweenWords(loud, since, until);
    const end =
      until === loud.length
        ? until
        : loud.length - betweenWords(loud.toReversed(), loud.length - until, loud.length - first);
    const sound = loud.slice(first, end).filter(Boolean).length * STEP_S;
    if (sound < MISSED_SOUND_S) continue;
    // Read the same way it would be missed again.
    const cuts = heard.length > 0 ? [first * stepBytes, end * stepBytes] : [middle(piece)];
    return [0, ...cuts]
      .map((at, k) => piece.subarray(at, cuts[k] ?? piece.length))
      .filter((part) => part.length > 0);
  }
  return null;
}

/** The first moment of quiet after a word. In a noisy place there may be none: half a second on. */
function betweenWords(loud: boolean[], from: number, to: number): number {
  const need = Math.round(GAP_S / STEP_S);
  let quiet = 0;
  for (let i = from; i < to; i++) {
    quiet = loud[i] ? 0 : quiet + 1;
    if (quiet === need) return i + 1 - Math.round(need / 2);
  }
  return Math.min(to, from + Math.round(0.5 / STEP_S));
}

/** A quiet moment around the middle. */
const middle = (piece: Buffer): number => {
  const third = Math.floor(piece.length / stepBytes / 3) * stepBytes;
  return quietest(piece, third, 2 * third);
};

/** Each cut is in the quietest moment near a piece's end. */
function splitLong(samples: Buffer): Buffer[] {
  const pieces: Buffer[] = [];
  let start = 0;
  while (samples.length - start > PIECE_S * BYTES_PER_S) {
    const end = quietest(
      samples,
      start + (PIECE_S - SEARCH_S) * BYTES_PER_S,
      start + PIECE_S * BYTES_PER_S,
    );
    pieces.push(samples.subarray(start, end));
    start = end;
  }
  pieces.push(samples.subarray(start));
  return pieces;
}

/** The middle of the quietest 0.3 s between two places, in bytes. */
function quietest(samples: Buffer, from: number, to: number): number {
  const step = stepBytes;
  const loudness: number[] = [];
  for (let at = from; at + step <= to; at += step) {
    let sum = 0;
    for (let i = at; i < at + step; i += BYTES_PER_SAMPLE) sum += samples.readInt16LE(i) ** 2;
    loudness.push(sum);
  }
  const window = Math.round(QUIET_S / STEP_S);
  let sum = 0;
  let best = Infinity;
  let bestAt = 0;
  for (const [i, value] of loudness.entries()) {
    sum += value - (i >= window ? (loudness[i - window] ?? 0) : 0);
    if (i >= window - 1 && sum < best) {
      best = sum;
      bestAt = i - (window - 1) / 2;
    }
  }
  return from + Math.round(bestAt + 0.5) * step;
}
