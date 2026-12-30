import type { HistoryDay, HistoryGame } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { gameTotals, worthText } from "./game-totals.ts";

const session = (name: string, minutes: number, worth_it: HistoryGame["worth_it"] = null) =>
  ({ name, started_at: "2027-01-01T20:00:00Z", minutes, worth_it }) satisfies HistoryGame;
const day = (...games: HistoryGame[]) => ({ games }) as unknown as HistoryDay;

describe("gameTotals", () => {
  it("adds each game's time, sessions and answers across days, most time first", () => {
    const totals = gameTotals([
      day(session("Celeste", 30), session("Valheim", 95, "yes")),
      day(session("Valheim", 60, "no"), session("Valheim", 20)),
      day(),
    ]);
    expect(totals).toEqual([
      { name: "Valheim", minutes: 175, sessions: 3, worth: { yes: 1, meh: 0, no: 1 } },
      { name: "Celeste", minutes: 30, sessions: 1, worth: { yes: 0, meh: 0, no: 0 } },
    ]);
  });
});

describe("worthText", () => {
  it("lists only the answers given", () => {
    expect(worthText({ yes: 5, meh: 0, no: 1 })).toBe("5 yes · 1 no");
    expect(worthText({ yes: 0, meh: 0, no: 0 })).toBeNull();
  });
});
