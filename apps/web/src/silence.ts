// Notices when a recording has no sound in it: the microphone is muted, or the one Windows uses
// belongs to a program that isn't running. A pause to think is quiet too, so it takes a while.
// Times are in seconds, on the sound's own clock: while that stands still, nothing is claimed.

/** Quieter than this (RMS, about -50 dB) isn't sound. Quiet speech is several times louder. */
const SOUND = 0.003;
/** Nothing yet, since it started. */
const NONE_YET_S = 5;
/** Nothing any more: people stop to think. */
const PAUSE_S = 20;
/** Measured later than this after the last time (the window was covered), the rest isn't known. */
const GAP_S = 2;
/** Shorter recordings are never called empty. */
const SHORT_S = 3;

export class Silence {
  /** There was sound, or there may have been. */
  #heard = false;
  #quietSince: number;
  #measuredAt: number;
  readonly #started: number;

  constructor(now: number) {
    this.#started = now;
    this.#quietSince = now;
    this.#measuredAt = now;
  }

  /** How loud the last moment was. */
  measure(loudness: number, now: number): void {
    if (loudness >= SOUND || now - this.#measuredAt > GAP_S) {
      this.#heard = true;
      this.#quietSince = now;
    }
    this.#measuredAt = now;
  }

  /** Long enough without sound to say so. */
  get long(): boolean {
    return this.#measuredAt - this.#quietSince >= (this.#heard ? PAUSE_S : NONE_YET_S);
  }

  /** Not a sound in all of it. */
  get all(): boolean {
    return !this.#heard && this.#measuredAt - this.#started >= SHORT_S;
  }
}

/** How loud it is: speech is around 0.02 to 0.2. */
export function rms(samples: Float32Array): number {
  let sum = 0;
  for (const v of samples) sum += v * v;
  return Math.sqrt(sum / samples.length);
}

/** The microphone's name in Windows. Chromium puts "Default - " before it for the default one. */
export const micName = (label: string, deviceId: string | undefined): string | null =>
  (deviceId === "default" ? label.replace(/^\S+ - /, "") : label).trim() || null;

/** `mic`: its name, or null where it isn't known. */
export const noSound = (mic: string | null): string => `No sound from ${mic ?? "the microphone"}`;
