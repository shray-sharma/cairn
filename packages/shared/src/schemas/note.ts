import { z } from "zod";
import { Timestamp } from "./common.ts";

/** How much can be typed into the note. */
export const NOTE_MAX = 4000;
/** How much is kept: two devices' changes to it can add up to more. */
export const NOTE_STORED_MAX = 20_000;

const NoteText = z.string().max(NOTE_STORED_MAX);

/** The scratch note (SPEC 4.9): free text kept until it's cleared, shared by every device. */
export const Note = z
  .object({
    text: NoteText,
    /** When it last changed; null if it never has. */
    updated_at: Timestamp.nullable(),
  })
  .meta({ id: "Note" });
export type Note = z.infer<typeof Note>;

export const NoteInput = z
  .object({
    text: NoteText,
    /**
     * The text this was changed from. If the note has changed since, on another device, both
     * changes are kept. Left out, the text replaces what's there.
     */
    base: NoteText.optional(),
  })
  .meta({ id: "NoteInput" });
export type NoteInput = z.infer<typeof NoteInput>;
