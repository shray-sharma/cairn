import { describe, expect, it } from "vitest";
import { withoutFillers } from "./fillers.ts";

describe("um and uh", () => {
  it.each([
    ["So, um, I went home early today.", "So, I went home early today."],
    ["Um, I think I was, uh, really tired.", "I think I was really tired."],
    ["Uh, maybe later. Um, um, anyway, it's fine.", "Maybe later. Anyway, it's fine."],
    [
      "I was um going to the store and uh, then I forgot.",
      "I was going to the store and then I forgot.",
    ],
    ["We had eggs, um, toast, and, um, coffee.", "We had eggs, toast, and coffee."],
    ["I was tired, uhm, I went home.", "I was tired, I went home."],
    ["I don't know. Um. Maybe it was the weather.", "I don't know. Maybe it was the weather."],
    ["I wanted to go for a walk, um.", "I wanted to go for a walk."],
    ["Did we, uh? No.", "Did we? No."],
    ["I forgot the ERM, the keys.", "I forgot the, the keys."],
  ])("go: %s", (said, written) => {
    expect(withoutFillers(said)).toBe(written);
  });

  it.each([
    "Uh-oh, I forgot the keys. Uh-huh, that happened.",
    "Uh oh, I forgot the keys. Uh huh.",
    "Hmm, not sure. I mean, it was, like, fine, you know.",
    "The umbrella and the album are from UM.",
    "I was, the whole day, really tired.",
    "",
  ])("nothing else does: %s", (said) => {
    expect(withoutFillers(said)).toBe(said);
  });

  it("leaves nothing of an entry that has only those", () => {
    expect(withoutFillers("Um. Uh, um.")).toBe("");
  });
});
