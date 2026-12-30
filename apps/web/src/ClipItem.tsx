// A recorded clip in History (SPEC 4.9a, 4.12): play it, keep it, delete it.
import type { AudioClip } from "@cairn/shared";
import { useEffect, useRef, useState } from "react";
import { ApiError, deleteAudio, fetchAudio, updateAudio } from "./api.ts";
import type { Pairing } from "./pairing.ts";
import { duration } from "./recorder.ts";
import { Button, Chip, IconButton, MoodFace, PauseIcon, PlayIcon, TrashIcon } from "./ui.tsx";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Only one clip plays at a time: starting one pauses the other. */
let playing: HTMLAudioElement | null = null;

/** "Goes in 5 days" for an unkept clip; null while kept (the Keep chip already says so). */
export function keepText(clip: AudioClip, now: Date): string | null {
  if (clip.kept || !clip.delete_after) return null;
  const days = Math.max(0, Math.ceil((Date.parse(clip.delete_after) - now.getTime()) / DAY_MS));
  return days <= 1 ? "Goes tomorrow" : `Goes in ${days} days`;
}

/** Play and pause with a track you can click to seek. Live values: no easing (motion pattern 8). */
export function Player({
  pairing,
  clip,
}: {
  pairing: Pairing;
  /** A clip, or a journal entry (its recording has the same id). */
  clip: { id: string; duration_s: number };
}) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // MediaRecorder's WebM has no duration in its header, so the server's is the one to trust.
  const total = clip.duration_s;

  useEffect(
    () => () => {
      audio.current?.pause();
      if (url.current) URL.revokeObjectURL(url.current);
    },
    [],
  );

  useEffect(() => {
    if (!on) return;
    let frame = requestAnimationFrame(function tick() {
      setAt(audio.current?.currentTime ?? 0);
      frame = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(frame);
  }, [on]);

  const load = async (): Promise<HTMLAudioElement> => {
    if (audio.current) return audio.current;
    setLoading(true);
    try {
      const blob = await fetchAudio(pairing, clip.id);
      url.current = URL.createObjectURL(blob);
      const el = new Audio(url.current);
      el.addEventListener("ended", () => {
        setOn(false);
        setAt(0);
      });
      el.addEventListener("pause", () => setOn(false));
      el.addEventListener("play", () => setOn(true));
      audio.current = el;
      return el;
    } finally {
      setLoading(false);
    }
  };

  const toggle = async () => {
    try {
      setError(null);
      const el = await load();
      if (!el.paused) {
        el.pause();
        return;
      }
      if (playing && playing !== el) playing.pause();
      playing = el;
      await el.play();
    } catch (err) {
      setError(
        err instanceof ApiError && err.status === 404 ? "The file is gone" : "Couldn't play it",
      );
    }
  };

  const seek = async (fraction: number) => {
    const el = await load().catch(() => null);
    if (!el) return;
    el.currentTime = Math.min(total, Math.max(0, fraction * total));
    setAt(el.currentTime);
  };

  return (
    <div className="clip-player">
      <IconButton label={on ? "Pause" : "Play"} disabled={loading} onClick={() => void toggle()}>
        {on ? <PauseIcon /> : <PlayIcon />}
      </IconButton>
      <button
        type="button"
        className="clip-track"
        aria-label="Position"
        onClick={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          void seek((e.clientX - box.left) / box.width);
        }}
      >
        <span style={{ transform: `scaleX(${total > 0 ? Math.min(1, at / total) : 0})` }} />
      </button>
      <span className="clip-time">
        {duration(Math.floor(at))} / {duration(Math.round(total))}
      </span>
      {error && <span className="clip-error">{error}</span>}
    </div>
  );
}

/** Where something a check-in has came from: its mood, and "Evening check-in · Fri, Dec 11". */
export function ClipContext({ mood = null, parts }: { mood?: number | null; parts: string[] }) {
  return (
    <span className="clip-context">
      {mood !== null && <MoodFace mood={mood} />}
      {parts.join(" · ")}
    </span>
  );
}

/**
 * A clip with its tools. With `text` it says what it says itself (the journal's search); under a
 * check-in the note already does. `onChange(null)` means it was deleted.
 */
export function ClipItem({
  pairing,
  clip,
  text,
  context,
  mood = null,
  now,
  onChange,
}: {
  pairing: Pairing;
  clip: AudioClip;
  text?: string;
  /** "Evening check-in · Fri, Dec 11", where it isn't under its check-in. */
  context?: string;
  mood?: number | null;
  now: Date;
  onChange: (clip: AudioClip | null) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (work: () => Promise<void>, failed: string) => {
    try {
      setError(null);
      await work();
    } catch {
      setError(failed);
    }
  };

  const keep = (on: boolean) =>
    void run(async () => onChange(await updateAudio(pairing, clip.id, on)), "Couldn't save");

  const remove = () =>
    void run(async () => {
      await deleteAudio(pairing, clip.id);
      onChange(null);
    }, "Couldn't delete it");

  return (
    <div className="clip">
      <Player pairing={pairing} clip={clip} />
      {text !== undefined && <p className="clip-transcript">{text}</p>}
      <div className="clip-meta">
        <ClipContext
          mood={mood}
          parts={[context, keepText(clip, now)].filter((part) => typeof part === "string")}
        />
        {confirming ? (
          <span className="clip-tools appear">
            <span className="clip-ask">Delete the recording?</span>
            <Button kind="secondary" size="sm" onClick={remove}>
              Yes
            </Button>
            <Button kind="quiet" size="sm" onClick={() => setConfirming(false)}>
              No
            </Button>
          </span>
        ) : (
          <span className="clip-tools">
            <Chip label="Keep" on={clip.kept} onToggle={keep} />
            <IconButton label="Delete" onClick={() => setConfirming(true)}>
              <TrashIcon />
            </IconButton>
          </span>
        )}
      </div>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
