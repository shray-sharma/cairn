import { MAX_VOICE_SECONDS } from "@cairn/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { micName, rms, Silence } from "./silence.ts";

/** WebView2 (Chromium) records Opus in WebM; the server's ffmpeg reads it. */
const MIME = "audio/webm;codecs=opus";

/** What's uploaded. */
export type Recorded = {
  blob: Blob;
  seconds: number;
  /** When recording started (ms since the epoch). */
  startedAt: number;
};

export type Clip = Recorded & {
  /** There's no sound in it, from start to end. Its blob can have nothing in it either. */
  empty: boolean;
};

/** How often to check for silence. */
const SILENCE_MS = 500;

type Session = {
  recorder: MediaRecorder;
  stream: MediaStream;
  audio: AudioContext;
  frame: number;
  /** Stops at the cap even when the window isn't painting (animation frames pause). */
  cap: number;
  /** Checks for silence, also when the window isn't painting. */
  checks: number;
  started: number;
  cancelled: boolean;
};

/**
 * Records one clip at a time from the default microphone (SPEC 4.9a): a level from 0 to 1 for the
 * meter, the elapsed seconds, and a stop at `maxSeconds`. `onClip` gets the clip on Stop or at the
 * cap, never on Cancel. `onPiece` gets each second of sound as it's recorded. `silent`: no sound has
 * come in for a while, from `mic` (its name, null where it isn't known).
 */
export function useRecorder(
  onClip: (clip: Clip) => void,
  maxSeconds = MAX_VOICE_SECONDS,
  onPiece?: (piece: Blob, startedAt: number) => void,
) {
  const [recording, setRecording] = useState(false);
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [silent, setSilent] = useState(false);
  const [mic, setMic] = useState<string | null>(null);
  const session = useRef<Session | null>(null);
  const here = useRef(true);
  const deliver = useRef(onClip);
  const deliverPiece = useRef(onPiece);
  useEffect(() => {
    deliver.current = onClip;
    deliverPiece.current = onPiece;
  }, [onClip, onPiece]);

  const end = useCallback((cancelled: boolean) => {
    const s = session.current;
    if (!s) return;
    s.cancelled = cancelled;
    if (s.recorder.state !== "inactive") s.recorder.stop();
  }, []);

  const start = useCallback(async () => {
    if (session.current) return;
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      setError("Couldn't use the microphone");
      return;
    }
    // Left while Windows was opening the microphone: nothing would ever stop it.
    if (!here.current) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }
    const recorder = new MediaRecorder(stream, { mimeType: MIME, audioBitsPerSecond: 32_000 });
    const audio = new AudioContext();
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    const source = audio.createMediaStreamSource(stream);
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    // About 0.7 s at a time, so no sound falls between two checks.
    const whole = audio.createAnalyser();
    whole.fftSize = 32_768;
    source.connect(whole);
    const heard = new Float32Array(whole.fftSize);
    const silence = new Silence(audio.currentTime);
    const [from] = stream.getAudioTracks();
    setMic(from ? micName(from.label, from.getSettings().deviceId) : null);
    const chunks: Blob[] = [];
    const s: Session = {
      recorder,
      stream,
      audio,
      frame: 0,
      cap: window.setTimeout(() => end(false), maxSeconds * 1000),
      checks: window.setInterval(() => {
        whole.getFloatTimeDomainData(heard);
        silence.measure(rms(heard), audio.currentTime);
        setSilent(silence.long);
      }, SILENCE_MS),
      started: Date.now(),
      cancelled: false,
    };
    session.current = s;

    const tick = () => {
      analyser.getFloatTimeDomainData(samples);
      // Speech RMS sits around 0.02–0.2; scale so normal talking fills most of the meter.
      setLevel(Math.min(1, rms(samples) * 6));
      const elapsed = (Date.now() - s.started) / 1000;
      setSeconds(Math.floor(elapsed));
      if (elapsed >= maxSeconds) end(false);
      s.frame = requestAnimationFrame(tick);
    };

    recorder.ondataavailable = (e) => {
      if (e.data.size === 0) return;
      chunks.push(e.data);
      if (!s.cancelled) deliverPiece.current?.(e.data, s.started);
    };
    recorder.onstop = () => {
      cancelAnimationFrame(s.frame);
      clearTimeout(s.cap);
      clearInterval(s.checks);
      for (const track of stream.getTracks()) track.stop();
      void audio.close();
      session.current = null;
      setRecording(false);
      setLevel(0);
      setSilent(false);
      if (!s.cancelled) {
        deliver.current({
          blob: new Blob(chunks, { type: "audio/webm" }),
          seconds: (Date.now() - s.started) / 1000,
          startedAt: s.started,
          empty: silence.all || chunks.length === 0,
        });
      }
    };
    recorder.start(1000);
    setSeconds(0);
    setRecording(true);
    tick();
  }, [end, maxSeconds]);

  // Leaving (the card closes) drops a clip in progress.
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      end(true);
    };
  }, [end]);

  const stop = useCallback(() => end(false), [end]);
  const cancel = useCallback(() => end(true), [end]);
  return { recording, level, seconds, silent, mic, error, start, stop, cancel };
}

/** Base64 of a blob, without the data: prefix. */
export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  // In pieces: spreading megabytes into one call overflows the stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** "0:07", "2:30". */
export const duration = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
