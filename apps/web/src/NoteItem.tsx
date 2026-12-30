// What was typed or said at a check-in, as the journal's search finds it (SPEC 4.9e).
import type { AudioClip, CheckinNote } from "@cairn/shared";
import { ClipContext, ClipItem } from "./ClipItem.tsx";
import type { Pairing } from "./pairing.ts";
import { SLOT_LABELS } from "./slots.ts";
import { dayName } from "./tasks.ts";

/** "Evening check-in · Fri, Dec 11" */
const contextOf = (note: CheckinNote) =>
  `${note.slot ? `${SLOT_LABELS[note.slot]} check-in` : "Not saved to a check-in"} · ${dayName(note.logical_date)}`;

export function NoteItem({
  pairing,
  note,
  now,
  onClip,
}: {
  pairing: Pairing;
  note: CheckinNote;
  now: Date;
  /** A recording changed, or was deleted (null). */
  onClip: (id: string, clip: AudioClip | null) => void;
}) {
  const [only, ...others] = note.clips;
  const context = contextOf(note);
  if (only && others.length === 0) {
    return (
      <ClipItem
        pairing={pairing}
        clip={only}
        text={note.text}
        context={context}
        mood={note.mood}
        now={now}
        onChange={(next) => onClip(only.id, next)}
      />
    );
  }
  return (
    <div className="clip">
      <p className="clip-transcript">{note.text}</p>
      <ClipContext mood={note.mood} parts={[context]} />
      {note.clips.map((clip) => (
        <ClipItem
          key={clip.id}
          pairing={pairing}
          clip={clip}
          now={now}
          onChange={(next) => onClip(clip.id, next)}
        />
      ))}
    </div>
  );
}
