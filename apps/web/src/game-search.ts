// Settings' game search (SPEC 4.6a): which programs to offer for a typed query.
import type { GameCandidate, GameCandidates } from "./desktop.ts";

export type GameOption =
  | { kind: "program"; group: "recent" | "running"; exe: string; title: string }
  | { kind: "typed"; exe: string };

const NAME_MAX = 64;

/** The options for `query`: matching recent, then running programs not already listed, then
 * the typed program file itself when it ends in .exe and isn't one of them. */
export function gameOptions(
  candidates: GameCandidates,
  listed: ReadonlySet<string>,
  query: string,
): GameOption[] {
  const q = query.trim().toLowerCase();
  const matches = (c: GameCandidate) =>
    !listed.has(c.exe) && (q === "" || c.title.toLowerCase().includes(q) || c.exe.includes(q));
  const options: GameOption[] = [
    ...candidates.recent
      .filter(matches)
      .map((c) => ({ kind: "program" as const, group: "recent" as const, ...c })),
    ...candidates.running
      .filter(matches)
      .map((c) => ({ kind: "program" as const, group: "running" as const, ...c })),
  ];
  const typed = q.replaceAll(/\s+/g, "");
  if (
    typed.endsWith(".exe") &&
    typed.length > 4 &&
    !listed.has(typed) &&
    !options.some((o) => o.exe === typed)
  ) {
    options.push({ kind: "typed", exe: typed });
  }
  return options;
}

/** A game's name from its window title, or its program file without ".exe". */
export function gameName(option: GameOption): string {
  const title = option.kind === "program" ? option.title.trim() : "";
  const name = title || option.exe.replace(/\.exe$/, "");
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).trimEnd()}…` : name;
}
