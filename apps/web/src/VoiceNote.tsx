import { NOTE_MAX } from "@cairn/shared";
import { useEffect, useState } from "react";
import { ApiError, postVoice } from "./api.ts";
import { loadPairing } from "./pairing.ts";
import { duration, toBase64, useRecorder, type Clip } from "./recorder.ts";
import { useExtras } from "./server-info.ts";
import { noSound } from "./silence.ts";
import { Button, Chip, IconButton, MicIcon, TextArea } from "./ui.tsx";

export type NoteValue = {
  text: string;
  /** Clips dictated into this note, linked to the check-in when it's saved. */
  audioIds: string[];
  /** Keep recording: null follows the suggestion (any clip over 60 s), else what was picked. */
  keep: boolean | null;
  suggestKeep: boolean;
};

export const EMPTY_NOTE: NoteValue = { text: "", audioIds: [], keep: null, suggestKeep: false };

export const keepsRecording = (n: NoteValue) => n.keep ?? n.suggestKeep;

/**
 * A note with a mic (SPEC 4.9a): the transcript is added to the text to review before saving.
 * While recording, a level meter, the time, Stop and Cancel replace the mic. If transcribing fails,
 * the clip stays until Try again works or Discard. A clip without any sound is dropped, and says so.
 * Without voice set up it's typed only.
 */
export function VoiceNote({
  value,
  onChange,
  onBusy,
  whenHidden,
}: {
  value: NoteValue;
  onChange: (update: (n: NoteValue) => NoteValue) => void;
  /** Recording, transcribing, or a clip that isn't in the note yet: Done waits. */
  onBusy: (busy: boolean) => void;
  /** The popup can go out of sight mid-recording: it stops there, as Stop would. */
  whenHidden?: (stop: () => void) => () => void;
}) {
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A clip that couldn't be transcribed. Its id stays, so the server never saves it twice. */
  const [failed, setFailed] = useState<{ clip: Clip; id: string } | null>(null);

  const transcribe = async (clip: Clip, id: string) => {
    setTranscribing(true);
    setError(null);
    try {
      const pairing = await loadPairing();
      if (!pairing) throw new ApiError(401, "unpaired", "Not paired");
      const res = await postVoice(pairing, {
        id,
        media_type: "audio/webm",
        data: await toBase64(clip.blob),
      });
      onChange((n) => ({
        ...n,
        text: [n.text.trimEnd(), res.text]
          .filter(Boolean)
          .join(n.text.trim() ? " " : "")
          .slice(0, NOTE_MAX),
        audioIds: [...n.audioIds, res.audio_id],
        suggestKeep: n.suggestKeep || res.suggested_keep,
      }));
      if (!res.text) setError("No words were heard");
      setFailed(null);
    } catch (err) {
      setFailed({ clip, id });
      setError(
        err instanceof ApiError && err.code === "not_configured"
          ? "Voice isn't set up on the server"
          : "Couldn't transcribe the clip",
      );
    } finally {
      setTranscribing(false);
    }
  };

  /** The last clip had no sound in it. */
  const [empty, setEmpty] = useState(false);
  const recorder = useRecorder((clip) => {
    setEmpty(clip.empty);
    if (!clip.empty) void transcribe(clip, crypto.randomUUID());
  });
  const busy = recorder.recording || transcribing || failed !== null;
  useEffect(() => onBusy(busy), [busy, onBusy]);
  const { stop } = recorder;
  const { voice } = useExtras();
  useEffect(() => whenHidden?.(stop), [whenHidden, stop]);

  return (
    <div className="voice-note">
      <TextArea
        rows={3}
        autoFocus
        maxLength={NOTE_MAX}
        placeholder="Note"
        aria-label="Note"
        value={value.text}
        onChange={(e) => {
          const text = e.target.value;
          onChange((n) => ({ ...n, text }));
        }}
      />
      {(voice || busy || value.audioIds.length > 0) && (
        <div className="voice-note-tools">
          {recorder.recording ? (
            <>
              <span className="voice-meter" aria-hidden>
                <span style={{ transform: `scaleX(${Math.max(0.04, recorder.level)})` }} />
              </span>
              <span className="voice-time">{duration(recorder.seconds)}</span>
              <Button kind="secondary" size="sm" onClick={recorder.stop}>
                Stop
              </Button>
              <Button kind="quiet" size="sm" onClick={recorder.cancel}>
                Cancel
              </Button>
            </>
          ) : transcribing ? (
            <span className="voice-status">Transcribing</span>
          ) : failed ? (
            <span className="row row-end">
              <Button
                kind="secondary"
                size="sm"
                onClick={() => void transcribe(failed.clip, failed.id)}
              >
                Try again
              </Button>
              <Button
                kind="quiet"
                size="sm"
                onClick={() => {
                  setFailed(null);
                  setError(null);
                }}
              >
                Discard
              </Button>
            </span>
          ) : (
            voice && (
              <IconButton
                label="Record"
                onClick={() => {
                  setError(null);
                  setEmpty(false);
                  void recorder.start();
                }}
              >
                <MicIcon />
              </IconButton>
            )
          )}
          {value.audioIds.length > 0 && !recorder.recording && !failed && (
            <span className="voice-keep">
              <Chip
                label="Keep recording"
                on={keepsRecording(value)}
                onToggle={(keep) => onChange((n) => ({ ...n, keep }))}
              />
            </span>
          )}
        </div>
      )}
      {(recorder.silent || empty) && (
        <p className="voice-silent" role="alert">
          {noSound(recorder.mic)}
        </p>
      )}
      {(error ?? recorder.error) && <p className="error">{error ?? recorder.error}</p>}
    </div>
  );
}
