// The journal window (SPEC 4.9e). With voice it opens recording: Stop saves the entry and closes, and
// the server transcribes it afterwards, so nothing here waits for the text. If the upload fails, the
// recording stays in the window until it's saved or discarded. One without any sound is asked about
// first, since the microphone may not have worked. Type instead, and a window without
// voice, is for typing. What's recorded or typed is also on disk from the start (journal-store.ts),
// so a crash or a restart doesn't lose it.
import { MAX_JOURNAL_SECONDS } from "@cairn/shared";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiError } from "./api.ts";
import { announceDataChanged, closeJournal, showJournal, sizeJournal } from "./desktop.ts";
import {
  dropDraft,
  keepDraft,
  keepRecording,
  keepTyped,
  readDraft,
  type Draft,
  type KeptRecording,
} from "./journal-store.ts";
import { uploadRecording, uploadTyped } from "./journal-upload.ts";
import { duration, useRecorder, type Clip } from "./recorder.ts";
import { useExtras } from "./server-info.ts";
import { inBrowser } from "./shell.ts";
import { noSound } from "./silence.ts";
import { Button, IconButton, TextArea } from "./ui.tsx";

/** How long "Saved" shows before the window closes. */
const SAVED_MS = 600;
/** Shorter recordings are dropped without asking. */
const ASK_OVER_S = 5;

type Phase =
  | { kind: "recording" }
  | { kind: "saving"; clip: Clip; id: string }
  | { kind: "failed"; clip: Clip; id: string; message: string }
  /** Nothing came from the microphone. */
  | { kind: "empty"; clip: Clip; id: string }
  | { kind: "saved" };

function message(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "unreachable") return "Can't reach the server";
    if (err.code === "not_configured") return "Voice isn't set up on the server";
  }
  return "Couldn't save it";
}

/** The entry is on the server: the other windows show it, and this one closes. */
function saved() {
  void announceDataChanged();
  setTimeout(() => void closeJournal(), SAVED_MS);
}

/** `write`: opened to type, also with voice set up. */
export function Journal({ write = false }: { write?: boolean }) {
  const { voice } = useExtras();
  // What a crash or a restart left comes first: it would be typed over otherwise.
  const [writing, setWriting] = useState(() => write || !voice || readDraft() !== null);
  useEffect(() => {
    document.body.className = "capture-body";
    // Its size first, so it isn't seen to grow as it opens.
    void sizeJournal(writing).finally(() => void showJournal());
  }, [writing]);
  return writing ? <Writing /> : <Recording voice={voice} onWrite={() => setWriting(true)} />;
}

/** The window's frame: the title to drag it by, and ×. Escape is the same as ×. */
function Frame({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  return (
    <div
      className="capture journal"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
      }}
    >
      <header className="capture-header" data-tauri-drag-region>
        <h1 className="capture-title" data-tauri-drag-region>
          Journal
        </h1>
        <IconButton label="Close" onClick={onClose}>
          ×
        </IconButton>
      </header>
      {children}
    </div>
  );
}

function Recording({ voice, onWrite }: { voice: boolean; onWrite: () => void }) {
  const [phase, setPhase] = useState<Phase>({ kind: "recording" });
  /** What Yes does to a recording that would be lost. */
  const [asking, setAsking] = useState<"close" | "write" | null>(null);

  /** The copy on disk, from the first second of sound. */
  const kept = useRef<KeptRecording | null>(null);

  const save = async (clip: Clip, id: string) => {
    // At 30 minutes it saves by itself, also under the question.
    setAsking(null);
    setPhase({ kind: "saving", clip, id });
    try {
      await uploadRecording(id, clip);
      await kept.current?.drop();
      setPhase({ kind: "saved" });
      saved();
    } catch (err) {
      setPhase({ kind: "failed", clip, id, message: message(err) });
    }
  };

  const recorder = useRecorder(
    (clip) => {
      const id = kept.current?.id ?? crypto.randomUUID();
      if (clip.empty) {
        setAsking(null);
        setPhase({ kind: "empty", clip, id });
      } else {
        void save(clip, id);
      }
    },
    MAX_JOURNAL_SECONDS,
    (piece, startedAt) => {
      kept.current ??= keepRecording(startedAt);
      kept.current.add(piece);
    },
  );

  // Recording starts as the window opens: there's nothing to set first. Once, even when React
  // runs effects twice.
  const started = useRef(false);
  const { start } = recorder;
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void start();
  }, [start]);

  // The server answered that it has no voice (nothing was known about it), before any sound.
  const off = !voice && phase.kind === "recording" && !recorder.recording;
  const switchToWriting = useRef(onWrite);
  useEffect(() => {
    if (off) switchToWriting.current();
  }, [off]);

  const long = recorder.recording && recorder.seconds >= ASK_OVER_S;
  const discard = () => {
    recorder.cancel();
    return Promise.resolve(kept.current?.drop());
  };
  const close = () => {
    if ((long || phase.kind === "failed") && !asking) return setAsking("close");
    // Off the disk before the window goes, or the next start would upload it.
    void discard().finally(() => void closeJournal());
  };
  const write = () => {
    if (long && !asking) return setAsking("write");
    void discard();
    onWrite();
  };
  const again = () => {
    void discard();
    kept.current = null;
    setPhase({ kind: "recording" });
    void start();
  };

  // The rows of buttons have keys, so each starts on its own first choice (autoFocus).
  return (
    <Frame onClose={close}>
      <div className="journal-body">
        {asking ? (
          <>
            <p className="journal-line">Discard the recording?</p>
            <div key="asking" className="journal-actions">
              <Button kind="quiet" autoFocus onClick={() => setAsking(null)}>
                No
              </Button>
              <Button kind="secondary" onClick={asking === "write" ? write : close}>
                Yes
              </Button>
            </div>
          </>
        ) : recorder.error ? (
          <>
            <p className="journal-line error">{recorder.error}</p>
            <div key="error" className="journal-actions">
              <Button kind="quiet" onClick={close}>
                Close
              </Button>
              <Button kind="secondary" autoFocus onClick={write}>
                Type instead
              </Button>
            </div>
          </>
        ) : phase.kind === "recording" ? (
          <>
            <div className="journal-line">
              {recorder.silent ? (
                <p className="voice-silent" role="alert">
                  {noSound(recorder.mic)}
                </p>
              ) : (
                <span className="voice-meter" aria-hidden>
                  <span style={{ transform: `scaleX(${Math.max(0.04, recorder.level)})` }} />
                </span>
              )}
              <span className="voice-time" aria-label="Recording time">
                {duration(recorder.seconds)}
              </span>
            </div>
            <div key="recording" className="journal-actions">
              <Button kind="quiet" className="journal-actions-start" onClick={write}>
                Type instead
              </Button>
              <Button kind="quiet" onClick={close}>
                Cancel
              </Button>
              <Button autoFocus disabled={!recorder.recording} onClick={recorder.stop}>
                Stop
              </Button>
            </div>
          </>
        ) : phase.kind === "empty" ? (
          <>
            <div className="journal-line">
              <p className="voice-silent" role="alert">
                {noSound(recorder.mic)}
              </p>
            </div>
            <div key="empty" className="journal-actions">
              {phase.clip.blob.size > 0 && (
                <Button
                  kind="quiet"
                  className="journal-actions-start"
                  onClick={() => void save(phase.clip, phase.id)}
                >
                  Save
                </Button>
              )}
              <Button kind="quiet" onClick={write}>
                Type instead
              </Button>
              <Button autoFocus onClick={again}>
                Record again
              </Button>
            </div>
          </>
        ) : phase.kind === "failed" ? (
          <>
            <p className="journal-line error">{phase.message}</p>
            <div key="failed" className="journal-actions">
              <Button kind="quiet" onClick={close}>
                Discard
              </Button>
              <Button autoFocus onClick={() => void save(phase.clip, phase.id)}>
                Try again
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="journal-line voice-status" role="status">
              {phase.kind === "saving" ? "Saving…" : "Saved"}
            </p>
            <div key="done" className="journal-actions" />
          </>
        )}
      </div>
    </Frame>
  );
}

type WritingPhase =
  | "writing"
  | "saving"
  | "saved"
  /** The server didn't take it: the text is still here. */
  | "failed"
  /** The server can't be reached: the tray panel sends it later. */
  | "kept";

function discardDraft() {
  dropDraft();
  void closeJournal();
}

function Writing() {
  const [draft, setDraft] = useState<Draft>(
    () => readDraft() ?? { id: crypto.randomUUID(), text: "", written_at: null },
  );
  const [phase, setPhase] = useState<WritingPhase>("writing");
  const [asking, setAsking] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const busy = phase === "saving" || phase === "saved";
  const typing = !asking && !busy;

  // Typing goes on where it was: at the end of a draft, and after No or a failed save.
  useEffect(() => {
    const el = box.current;
    if (!el || !typing) return;
    if (el.selectionEnd === 0) el.setSelectionRange(el.value.length, el.value.length);
    el.focus();
  }, [typing]);

  const change = (next: Draft) => {
    setDraft(next);
    keepDraft(next);
  };

  const save = async () => {
    const text = draft.text.trim();
    if (!text || !typing) return;
    const written_at = draft.written_at ?? new Date().toISOString();
    change({ ...draft, written_at });
    setPhase("saving");
    const entry = { id: draft.id, written_at, text };
    try {
      try {
        await uploadTyped(entry);
        setPhase("saved");
        saved();
      } catch (err) {
        if (!(err instanceof ApiError && err.code === "unreachable")) throw err;
        keepTyped(entry);
        setPhase("kept");
      }
      dropDraft();
    } catch {
      setPhase("failed");
    }
  };

  /** ×, Escape and Cancel. Escape again is No, so holding it down doesn't lose the text. */
  const close = () => {
    if (phase === "kept") void closeJournal();
    else if (busy) return;
    else if (asking) setAsking(false);
    else if (draft.text.trim()) setAsking(true);
    else discardDraft();
  };

  if (phase === "kept") {
    return (
      <Frame onClose={close}>
        <div className="journal-body">
          <p className="journal-line journal-kept" role="status">
            Can't reach the server. The entry is kept {inBrowser ? "in this browser" : "on this PC"}{" "}
            and sent later.
          </p>
          <div key="kept" className="journal-actions">
            <Button kind="secondary" autoFocus onClick={close}>
              Close
            </Button>
          </div>
        </div>
      </Frame>
    );
  }

  return (
    <Frame onClose={close}>
      <div
        className="journal-body journal-writing"
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !e.ctrlKey) return;
          e.preventDefault();
          void save();
        }}
      >
        <TextArea
          ref={box}
          aria-label="Journal entry"
          value={draft.text}
          maxLength={100_000}
          readOnly={!typing}
          onChange={(e) => change({ ...draft, text: e.target.value })}
        />
        {phase === "failed" && <p className="error">Couldn't save it</p>}
        <div key={asking ? "asking" : "writing"} className="journal-actions">
          {asking ? (
            <>
              <p className="journal-actions-start">Discard the entry?</p>
              <Button kind="quiet" autoFocus onClick={() => setAsking(false)}>
                No
              </Button>
              <Button kind="secondary" onClick={discardDraft}>
                Yes
              </Button>
            </>
          ) : busy ? (
            <p className="journal-actions-start voice-status" role="status">
              {phase === "saving" ? "Saving…" : "Saved"}
            </p>
          ) : (
            <>
              <Button kind="quiet" onClick={close}>
                Cancel
              </Button>
              <Button disabled={!draft.text.trim()} onClick={() => void save()}>
                Save
              </Button>
            </>
          )}
        </div>
      </div>
    </Frame>
  );
}
