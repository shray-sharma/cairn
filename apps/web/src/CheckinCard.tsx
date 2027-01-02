import { DEFAULT_LATE_NIGHT_REASONS, type AnswerRequest, type Slot } from "@cairn/shared";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { updateAudio } from "./api.ts";
import {
  answerCheckin,
  isPast,
  logBasic,
  onJournalWindow,
  openJournal,
  type CheckinContext,
} from "./desktop.ts";
import { loadPairing } from "./pairing.ts";
import { useExtras } from "./server-info.ts";
import { QUESTIONS } from "./slots.ts";
import { Button, Chip, Chips, Faces, levelWord, MOOD_WORDS } from "./ui.tsx";
import { Collapse } from "./motion.tsx";
import { EMPTY_NOTE, keepsRecording, VoiceNote, type NoteValue } from "./VoiceNote.tsx";
import { clock } from "./time-text.ts";
import { useUnsaved } from "./unsaved.ts";

/** A mood check-in answered after its window: it asks about then, not now. */
const PAST_QUESTIONS: Partial<Record<Slot, string>> = {
  morning: "How was the morning?",
  afternoon: "How was the afternoon?",
  evening: "How was the evening?",
};

type Step = "ask" | "purpose";

/**
 * After a mood the card stays this long without interaction: longer with basics or the journal
 * still on offer, shorter when there's only the tap to check. The pointer over the card holds it
 * open, and so does the journal window; a key press, leaving the card or closing the journal starts
 * the wait again.
 */
const LINGER_MS = 60_000;
const LINGER_SHORT_MS = 10_000;
/** After Done, the card stays this long (the picked face still marked), then closes. */
const CLOSE_MS = 600;

/**
 * A check-in (SPEC 4.4) as the popup, Glance and the main window show it. One face tap answers a
 * mood check-in and names the mood; tapping another face changes it. The card then closes on Done
 * or once it's left alone. After the mood, "Add a note" opens a note with a mic (SPEC 4.9a); the
 * card then stays until Done. The evening one also offers "Talk about it" ("Write about it"
 * without voice), which opens the journal beside the card (SPEC 4.9e): while that's open, the card
 * doesn't close by itself. The late-night one asks Yes / No, with its time above; Yes leads to
 * "What are you up to?".
 */
export function CheckinCard({
  ctx,
  onAnswered,
  onFinished,
  onNoteOpened,
  whenHidden,
}: {
  ctx: CheckinContext;
  /** The note opened, or was clicked again: the popup takes keyboard focus. */
  onNoteOpened?: () => void;
  /** Subscribes to the popup going out of sight, which stops a recording. */
  whenHidden?: (stop: () => void) => () => void;
  /** Called when an answer is sent, before the card finishes. */
  onAnswered?: () => void;
  /** Called a moment after the answer is sent, or right after Skip. */
  onFinished: () => void;
}) {
  const { slot } = ctx.slot;
  const late = slot === "late_night";
  const { voice } = useExtras();
  /** The evening one offers the journal. */
  const journal = slot === "evening";
  const [step, setStep] = useState<Step>(ctx.answered && late ? "purpose" : "ask");
  const [answerId] = useState(() => crypto.randomUUID());
  const [tags, setTags] = useState<string[]>([]);
  const [mood, setMood] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [closing, setClosing] = useState(false);
  // Worked out once, so the question doesn't change while it's being read.
  const [question] = useState(() => (isPast(ctx.slot) && PAST_QUESTIONS[slot]) || QUESTIONS[slot]);

  const doneToday =
    ctx.today.logical_date === ctx.slot.logical_date ? ctx.today.done_basic_ids : [];
  // Basics shown when the check-in opened stay listed (ticked) until it closes.
  const [basics] = useState(() =>
    slot === "late_night" ? [] : ctx.basics.filter((b) => !doneToday.includes(b.id)),
  );
  const [ticked, setTicked] = useState<string[]>([]);
  const [note, setNote] = useState<NoteValue | null>(null);
  const [noteBusy, setNoteBusy] = useState(false);
  useUnsaved(note !== null && (noteBusy || note.text.trim() !== "" || note.audioIds.length > 0));

  const finish = () => {
    lingering.current = false;
    clearTimeout(linger.current);
    setClosing(true);
    setTimeout(onFinished, CLOSE_MS);
  };

  // Mood given: close once it's left alone. Any interaction restarts the wait, and it doesn't run
  // while the pointer is over the card or an entry is being made in the journal.
  const linger = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lingering = useRef(false);
  const hovered = useRef(false);
  const inJournal = useRef(false);
  /** The last answer didn't arrive: the card stays, and says so. */
  const unsaved = useRef(false);
  const restartLinger = () => {
    lingering.current = true;
    clearTimeout(linger.current);
    if (hovered.current || inJournal.current || unsaved.current) return;
    linger.current = setTimeout(finish, basics.length > 0 || journal ? LINGER_MS : LINGER_SHORT_MS);
  };
  const interacted = () => {
    if (lingering.current) restartLinger();
  };
  useEffect(() => {
    const timer = linger;
    return () => clearTimeout(timer.current);
  }, [linger]);

  const pickMood = (m: number) => {
    setMood(m);
    void send({ mood: m }, false);
    // An open note keeps the card until Done.
    if (note === null) restartLinger();
  };

  const openNote = () => {
    lingering.current = false;
    clearTimeout(linger.current);
    setNote(EMPTY_NOTE);
    onNoteOpened?.();
  };

  /** Done: the note joins the same answer, and its clips are kept if asked. */
  const done = () => {
    const text = note?.text.trim() ?? "";
    if (!note || (!text && note.audioIds.length === 0)) {
      finish();
      return;
    }
    void send({ note: text || null, audio_ids: note.audioIds }, true);
    if (keepsRecording(note)) {
      void loadPairing().then((p) => {
        if (p) for (const id of note.audioIds) void updateAudio(p, id, true).catch(() => undefined);
      });
    }
  };

  const send = async (fields: Partial<AnswerRequest>, finished: boolean) => {
    const body: AnswerRequest = {
      slot,
      logical_date: ctx.slot.logical_date,
      answer_id: answerId,
      responded_at: new Date().toISOString(),
      ...fields,
    };
    try {
      onAnswered?.();
      await answerCheckin(body, false);
      setError(null);
      if (unsaved.current) {
        unsaved.current = false;
        interacted();
      }
      if (finished) finish();
    } catch (err) {
      unsaved.current = true;
      clearTimeout(linger.current);
      setError(`Couldn't save: ${String(err)}`);
    }
  };

  const skip = async () => {
    await send({ skipped: true }, false);
    onFinished();
  };

  const journalChanged = useEffectEvent((open: boolean) => {
    inJournal.current = open;
    interacted();
  });
  useEffect(() => onJournalWindow((open) => journalChanged(open)), []);

  const toggleBasic = (id: string, on: boolean) => {
    setTicked((t) => (on ? [...t, id] : t.filter((x) => x !== id)));
    if (mood !== null && note === null) restartLinger();
    logBasic(id, {
      logical_date: ctx.slot.logical_date,
      done: on,
      at: new Date().toISOString(),
    }).then(
      () => {
        if (!unsaved.current) setError(null);
      },
      // Only in a browser: the app sends it when it can.
      (err: unknown) => {
        setTicked((t) => (on ? t.filter((x) => x !== id) : [...t, id]));
        setError(`Couldn't save: ${String(err)}`);
      },
    );
  };

  return (
    <div
      className="checkin"
      inert={closing}
      onPointerEnter={() => {
        hovered.current = true;
        clearTimeout(linger.current);
      }}
      onPointerLeave={() => {
        hovered.current = false;
        interacted();
      }}
      onPointerDown={() => {
        interacted();
        // Back from behind a game, the popup is in view but doesn't have the keyboard.
        if (note !== null) onNoteOpened?.();
      }}
      onKeyDown={interacted}
    >
      <p className="context">
        {late
          ? [clock(ctx.slot.at), ctx.game].filter(Boolean).join(" · ")
          : [`${clock(ctx.slot.at)} check-in`, mood !== null && levelWord(MOOD_WORDS, mood)]
              .filter(Boolean)
              .join(" · ")}
      </p>

      {!late && (
        <>
          <h2 className="title">{question}</h2>
          <Faces picked={mood} onPick={pickMood} />
          {basics.length > 0 && (
            <Chips>
              {basics.map((b) => (
                <Chip
                  key={b.id}
                  label={b.label}
                  on={ticked.includes(b.id)}
                  onToggle={(on) => toggleBasic(b.id, on)}
                />
              ))}
            </Chips>
          )}
          <Collapse open={note !== null}>
            {note && (
              <VoiceNote
                value={note}
                onChange={(f) => setNote((n) => n && f(n))}
                onBusy={setNoteBusy}
                whenHidden={whenHidden}
              />
            )}
          </Collapse>
          <div className="links">
            {journal && note === null && (
              <Button kind="quiet" onClick={() => void openJournal()}>
                {voice ? "Talk about it" : "Write about it"}
              </Button>
            )}
            {mood !== null && note === null && (
              <Button kind="quiet" onClick={openNote}>
                Add a note
              </Button>
            )}
            {mood === null ? (
              <Button kind="quiet" onClick={() => void skip()}>
                Skip
              </Button>
            ) : (
              <Button kind="secondary" disabled={noteBusy} onClick={done}>
                Done
              </Button>
            )}
          </div>
        </>
      )}

      {late && step === "ask" && (
        <>
          <h2 className="title">{QUESTIONS.late_night}</h2>
          <div className="choices">
            <Button
              kind="secondary"
              size="touch"
              onClick={() => {
                void send({ late_night: "intentional" }, false);
                setStep("purpose");
              }}
            >
              Yes
            </Button>
            {/* No gets the night fill because it leads somewhere (the M4 offer), not because
                it's the right answer. */}
            <Button
              kind="night"
              size="touch"
              onClick={() => void send({ late_night: "autopilot" }, true)}
            >
              No
            </Button>
          </div>
        </>
      )}

      {late && step === "purpose" && (
        <>
          <h2 className="title">What are you up to?</h2>
          <Chips>
            {(ctx.late_night_reasons ?? DEFAULT_LATE_NIGHT_REASONS).map((reason) => (
              <Chip
                key={reason}
                label={reason}
                on={tags.includes(reason)}
                onToggle={(on) =>
                  setTags((t) => (on ? [...t, reason] : t.filter((x) => x !== reason)))
                }
              />
            ))}
          </Chips>
          <p className="field-label">How are you feeling? (optional)</p>
          <Faces picked={mood} onPick={(m) => setMood((cur) => (cur === m ? null : m))} />
          <Button
            onClick={() => {
              const fields = {
                ...(tags.length > 0 ? { tags } : {}),
                ...(mood === null ? {} : { mood }),
              };
              if (Object.keys(fields).length === 0) {
                finish();
              } else {
                void send(fields, true);
              }
            }}
          >
            Done
          </Button>
        </>
      )}

      {error && <p className="error">{error}</p>}
    </div>
  );
}
