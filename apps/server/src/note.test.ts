import { describe, expect, it } from "vitest";
import { getNote, mergeNotes, putNote } from "./note.ts";
import { testConnection } from "./test-helpers.ts";

const text = (...lines: string[]) => lines.join("\n");

describe("mergeNotes", () => {
  const base = text("Shelf: 25 cm", "Ask Sam", "Milk");

  it("takes the only change", () => {
    expect(mergeNotes(base, base, "New")).toBe("New");
    expect(mergeNotes(base, "New", base)).toBe("New");
    expect(mergeNotes(base, "New", "New")).toBe("New");
    expect(mergeNotes(base, base, "")).toBe("");
  });

  it("keeps lines added on both devices", () => {
    expect(mergeNotes(base, text(base, "Eggs"), text("Keys", base))).toBe(
      text("Keys", base, "Eggs"),
    );
    expect(mergeNotes(base, text(base, "Eggs"), text(base, "Bread"))).toBe(
      text(base, "Eggs", "Bread"),
    );
    expect(mergeNotes("", "From the PC", "From the phone")).toBe(
      text("From the PC", "From the phone"),
    );
  });

  it("keeps an edit and a removal of other lines", () => {
    expect(
      mergeNotes(base, text("Shelf: 30 cm", "Ask Sam", "Milk"), text("Shelf: 25 cm", "Ask Sam")),
    ).toBe(text("Shelf: 30 cm", "Ask Sam"));
  });

  it("keeps both versions of a line changed twice", () => {
    expect(
      mergeNotes(
        base,
        text("Shelf: 25 cm", "Ask Sam on Monday", "Milk"),
        text("Shelf: 25 cm", "Ask Alex", "Milk"),
      ),
    ).toBe(text("Shelf: 25 cm", "Ask Sam on Monday", "Ask Alex", "Milk"));
  });

  it("keeps only what one device wrote when the other cleared the note", () => {
    expect(mergeNotes("Old", "", text("Old", "New"))).toBe("New");
    expect(mergeNotes("Old", text("Old", "New"), "")).toBe(text("Old", "New"));
  });

  it("loses nothing that was written, and changes nothing when the same text is sent again", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
    let line = 0;
    /** Drops, rewrites and adds lines here and there. */
    const edit = (from: string[]) => {
      const to = from.flatMap((l) => {
        const what = next(6);
        if (what === 0) return [];
        if (what === 1) return [`line ${++line}`];
        return what === 2 ? [l, `line ${++line}`] : [l];
      });
      return next(3) === 0 ? [...to, `line ${++line}`] : to;
    };
    for (let n = 0; n < 5000; n++) {
      const was = Array.from({ length: next(6) }, () => `line ${++line}`);
      const [ours, theirs] = [edit(was), edit(was)];
      const once = mergeNotes(text(...was), text(...ours), text(...theirs));
      const kept = once.split("\n");
      const lost = [...ours, ...theirs].filter((l) => !was.includes(l) && !kept.includes(l));
      const again = mergeNotes(text(...was), once, text(...theirs));
      const twice = kept.length - new Set(kept).size;
      // The texts are in here so a failure shows which ones.
      const texts = { was, ours, theirs };
      expect({ texts, lost, again, twice }).toEqual({ texts, lost: [], again: once, twice: 0 });
    }
  });
});

const at = (minute: number) => new Date(Date.UTC(2027, 0, 11, 15, minute));

describe("putNote", () => {
  it("replaces the note without a base, and merges with one", () => {
    const { db } = testConnection();
    putNote(db, { text: "First" }, at(0));
    putNote(db, { text: "First\nPC", base: "First" }, at(1));
    expect(putNote(db, { text: "First\nPhone", base: "First" }, at(2))).toEqual({
      text: "First\nPC\nPhone",
      updated_at: at(2).toISOString(),
    });
    // An older app, which doesn't say what it started from.
    expect(putNote(db, { text: "Only this" }, at(3)).text).toBe("Only this");
    expect(putNote(db, { text: "", base: "Only this" }, at(4)).text).toBe("");
    expect(getNote(db).text).toBe("");
  });

  it("isn't a change when the text is already there", () => {
    const { db } = testConnection();
    const first = putNote(db, { text: "Once", base: "" }, at(0));
    expect(putNote(db, { text: "Once", base: "" }, at(5))).toEqual(first);
  });
});
