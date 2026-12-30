import { describe, expect, it } from "vitest";
import { gameName, gameOptions } from "./game-search.ts";

const candidates = {
  recent: [{ exe: "eldenring.exe", title: "ELDEN RING™" }],
  running: [
    { exe: "spotify.exe", title: "Spotify Premium" },
    { exe: "valorant-win64-shipping.exe", title: "VALORANT  " },
  ],
};

describe("gameOptions", () => {
  it("lists recent, then running programs, leaving out listed ones", () => {
    const options = gameOptions(candidates, new Set(["spotify.exe"]), "");
    expect(options.map((o) => o.exe)).toEqual(["eldenring.exe", "valorant-win64-shipping.exe"]);
    expect(options.map((o) => o.kind === "program" && o.group)).toEqual(["recent", "running"]);
  });

  it("matches the title or the program file, ignoring case", () => {
    expect(gameOptions(candidates, new Set(), "elden").map((o) => o.exe)).toEqual([
      "eldenring.exe",
    ]);
    expect(gameOptions(candidates, new Set(), "win64").map((o) => o.exe)).toEqual([
      "valorant-win64-shipping.exe",
    ]);
  });

  it("offers a typed program file that isn't running", () => {
    expect(gameOptions(candidates, new Set(), " Hades.exe ")).toEqual([
      { kind: "typed", exe: "hades.exe" },
    ]);
    expect(gameOptions(candidates, new Set(), "hades")).toEqual([]);
    expect(gameOptions(candidates, new Set(["hades.exe"]), "hades.exe")).toEqual([]);
    expect(gameOptions(candidates, new Set(), "eldenring.exe").map((o) => o.kind)).toEqual([
      "program",
    ]);
  });
});

describe("gameName", () => {
  it("uses the window title, else the program file", () => {
    expect(gameName({ kind: "program", group: "running", exe: "v.exe", title: " VALORANT " })).toBe(
      "VALORANT",
    );
    expect(gameName({ kind: "program", group: "running", exe: "hades.exe", title: "" })).toBe(
      "hades",
    );
    expect(gameName({ kind: "typed", exe: "hades.exe" })).toBe("hades");
    expect(gameName({ kind: "typed", exe: `${"x".repeat(80)}.exe` })).toHaveLength(64);
  });
});
