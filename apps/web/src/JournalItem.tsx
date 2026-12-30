// A journal entry in History (SPEC 4.9e, 4.12): read it and correct it, delete it, and play it if
// it was spoken. While the server is still transcribing, the entry checks back until the text is in.
import type { JournalChanges, JournalEntry } from "@cairn/shared";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ApiError, deleteJournal, listJournal, retranscribeJournal, updateJournal } from "./api.ts";
import { Player } from "./ClipItem.tsx";
import { Collapse } from "./motion.tsx";
import type { Pairing } from "./pairing.ts";
import { PointsField } from "./PointsField.tsx";
import { useExtras } from "./server-info.ts";
import { Button, IconButton, TextArea, TrashIcon } from "./ui.tsx";
import { useUnsaved } from "./unsaved.ts";

/** How often an entry being transcribed checks for its text. */
const POLL_MS = 5000;

function failure(err: unknown, fallback: string): string {
  if (err instanceof ApiError && err.code === "not_configured") {
    return "Voice isn't set up on the server";
  }
  return fallback;
}

/** `onChange(null)` means it was deleted. */
export function JournalItem({
  pairing,
  entry,
  context,
  onChange,
}: {
  pairing: Pairing;
  entry: JournalEntry;
  /** "Mon, Jan 11 · 9:42 PM" in the Journal list, the time alone under a day. */
  context: string;
  onChange: (entry: JournalEntry | null) => void;
}) {
  const { typed = false } = entry;
  const { voice } = useExtras();
  /** There's a recording, and something to transcribe it again. */
  const canTranscribe = voice && !typed;
  /** What's being put right: the text or the key points, whichever showed. */
  const [editing, setEditing] = useState<{ text: string } | { points: string[] } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const transcribing = entry.status === "transcribing";
  /** A long entry shows its key points, or else its text's first lines, until opened. */
  const [whole, setWhole] = useState(false);
  const points = entry.status === "done" ? entry.key_points : null;
  const [long, setLong] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);

  // Whether the clamped text hides anything, at the current width. Measured only while clamped,
  // and again when the text changes (a new transcript, an edit).
  useUnsaved(editing !== null);
  const shown = editing === null && !points ? entry.text : "";
  useLayoutEffect(() => {
    const el = textRef.current;
    if (!el || whole || !shown) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [shown, whole]);

  // Checks back while transcribing, which can take a minute for a long entry.
  useEffect(() => {
    if (!transcribing) return;
    const timer = setInterval(() => {
      listJournal(pairing).then(
        (res) => {
          const next = res.entries.find((e) => e.id === entry.id);
          if (next && next.status !== "transcribing") onChange(next);
        },
        () => undefined,
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [transcribing, pairing, entry.id, onChange]);

  const run = async (work: () => Promise<void>, fallback: string) => {
    try {
      setError(null);
      await work();
    } catch (err) {
      setError(failure(err, fallback));
    }
  };

  const save = (changes: JournalChanges) =>
    void run(async () => {
      onChange(await updateJournal(pairing, entry.id, changes));
      setEditing(null);
    }, "Couldn't save");

  const retry = () =>
    void run(async () => onChange(await retranscribeJournal(pairing, entry.id)), "Couldn't start");

  const remove = () =>
    void run(async () => {
      await deleteJournal(pairing, entry.id);
      onChange(null);
    }, "Couldn't delete it");

  const text =
    entry.status === "failed"
      ? voice
        ? "Couldn't transcribe it"
        : "Voice is off, so there's no text yet"
      : entry.text || (entry.status === "done" ? "No words were heard" : "");

  return (
    <div className="clip journal-entry">
      {!typed && <Player pairing={pairing} clip={entry} />}
      {/* The text takes the placeholder's place: one closes as the other opens (pattern 4). */}
      <Collapse open={transcribing}>
        <p className="clip-status">Transcribing…</p>
      </Collapse>
      <Collapse open={!transcribing}>
        {editing === null ? (
          entry.status === "done" && entry.text ? (
            points ? (
              <div className="journal-text">
                {whole ? (
                  <p className="clip-transcript">{text}</p>
                ) : (
                  <ul className="journal-points" aria-label="Key points">
                    {points.map((p, i) => (
                      <li key={i}>{p}</li>
                    ))}
                  </ul>
                )}
                <Button kind="quiet" size="sm" onClick={() => setWhole(!whole)}>
                  {whole ? "Show key points" : typed ? "Show text" : "Show transcript"}
                </Button>
              </div>
            ) : (
              <div className="journal-text">
                <p
                  ref={textRef}
                  className={whole ? "clip-transcript" : "clip-transcript is-clamped"}
                >
                  {text}
                </p>
                {(long || whole) && (
                  <Button kind="quiet" size="sm" onClick={() => setWhole(!whole)}>
                    {whole ? "Show less" : "Show all"}
                  </Button>
                )}
              </div>
            )
          ) : (
            <p className="hint">{text}</p>
          )
        ) : (
          <form
            className="journal-edit"
            onSubmit={(e) => {
              e.preventDefault();
              if ("points" in editing) save({ key_points: editing.points });
              else if (editing.text.trim()) save({ text: editing.text.trim() });
            }}
          >
            {"points" in editing ? (
              <PointsField
                points={editing.points}
                onChange={(changed) => setEditing({ points: changed })}
              />
            ) : (
              <TextArea
                aria-label={typed ? "Entry" : "Transcript"}
                rows={Math.min(12, Math.max(3, Math.ceil(editing.text.length / 60)))}
                value={editing.text}
                maxLength={100_000}
                autoFocus
                onChange={(e) => setEditing({ text: e.target.value })}
              />
            )}
            <span className="journal-edit-actions">
              <Button kind="quiet" size="sm" onClick={() => setEditing(null)}>
                Cancel
              </Button>
              <Button type="submit" size="sm" disabled={"text" in editing && !editing.text.trim()}>
                Save
              </Button>
            </span>
          </form>
        )}
      </Collapse>
      <div className="clip-meta">
        <span className="clip-context">{context}</span>
        {confirming ? (
          <span className="clip-tools appear">
            <span className="clip-ask">Delete the entry?</span>
            <Button kind="secondary" size="sm" onClick={remove}>
              Yes
            </Button>
            <Button kind="quiet" size="sm" onClick={() => setConfirming(false)}>
              No
            </Button>
          </span>
        ) : (
          <span className="clip-tools">
            {canTranscribe && entry.status === "failed" && (
              <Button kind="quiet" size="sm" onClick={retry}>
                Try again
              </Button>
            )}
            {/* A corrected transcript isn't transcribed again: it would be replaced. */}
            {canTranscribe && entry.status === "done" && !entry.edited && editing === null && (
              <Button kind="quiet" size="sm" onClick={retry}>
                Re-transcribe
              </Button>
            )}
            {entry.status === "done" && editing === null && (
              <Button
                kind="quiet"
                size="sm"
                onClick={() => setEditing(points && !whole ? { points } : { text: entry.text })}
              >
                Edit
              </Button>
            )}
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
