// "Um" and "uh" don't belong in a written entry (SPEC 4.9a). Only those sounds go: "like" or "you
// know" can mean something, and no rule can tell. English only: "um" is a word in German.

/** The sound, and the punctuation after it. "UM" and "uh-huh" are something else. */
const FILLER = /^(?:[Uu]+[mh]+|[Uu]hm+|[Ee]rm+|ERM)([.,?!…;:]*)$/;
/** With "uh" before them they're words: "uh oh", "uh huh". */
const WITH_UH = /^(?:oh|huh)\b/i;
const ENDS_SENTENCE = /[.?!…]["')\]”’]*$/;

/** After these there's no comma: "I was, um, going" is "I was going". */
const RUNS_ON = new Set(
  (
    "a an the my your his her our their this these those " +
    "i i'm i've i'd i'll you we we're he he's she she's they they're it's " +
    "am is are was were be been do does did don't didn't have has had can could will would should " +
    "to of in on at by for from with about into and or but because if that than as very really"
  ).split(" "),
);

const bare = (word: string): string => word.toLowerCase().replace(/[^\p{L}\p{N}'’]/gu, "");

/** The text without them, with the sentence around each one put right. */
export function withoutFillers(text: string): string {
  const words = text.split(/\s+/).filter(Boolean);
  const kept: string[] = [];
  /** A sentence began with one, so its next word needs the capital. */
  let capital = false;
  for (const [i, word] of words.entries()) {
    const filler = FILLER.exec(word);
    const next = words[i + 1] ?? "";
    if (!filler || (!filler[1] && WITH_UH.test(next))) {
      kept.push(capital ? word.replace(/\p{L}/u, (c) => c.toUpperCase()) : word);
      capital = false;
      continue;
    }
    const last = kept.at(-1);
    const after = filler[1] ?? "";
    if (last === undefined || ENDS_SENTENCE.test(last)) {
      capital = true;
    } else if (ENDS_SENTENCE.test(after)) {
      // "I went home, um." The sentence still ends.
      kept[kept.length - 1] = last.replace(/[,;:]+$/, "") + after;
    } else if (bare(last) === bare(next)) {
      // "The, um, the keys." The words said twice stay, and need the comma.
      kept[kept.length - 1] = last.replace(/,$/, "") + ",";
    } else if (last.endsWith(",") && RUNS_ON.has(bare(last))) {
      kept[kept.length - 1] = last.slice(0, -1);
    }
  }
  return kept.join(" ");
}
