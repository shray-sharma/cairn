import { describe, expect, it } from "vitest";
import { readShortcut, type Pressed } from "./shortcut-keys.ts";

const press = (code: string, keyCode: number, held = ""): Pressed => ({
  code,
  keyCode,
  ctrlKey: held.includes("c"),
  altKey: held.includes("a"),
  shiftKey: held.includes("s"),
  metaKey: held.includes("m"),
});

describe("readShortcut", () => {
  it("orders Ctrl, Alt, Shift, then the key", () => {
    expect(readShortcut(press("KeyK", 75, "sac"))).toEqual({ keys: "Ctrl+Alt+Shift+K" });
    expect(readShortcut(press("Space", 32, "ca"))).toEqual({ keys: "Ctrl+Alt+Space" });
    expect(readShortcut(press("Digit4", 52, "cs"))).toEqual({ keys: "Ctrl+Shift+4" });
  });

  it("takes letters from the key code, whatever the layout puts there", () => {
    // AZERTY: the key where QWERTY has Q types A.
    expect(readShortcut(press("KeyQ", 65, "ca"))).toEqual({ keys: "Ctrl+Alt+A" });
  });

  it("names the other keys", () => {
    expect(readShortcut(press("ArrowLeft", 37, "ca"))).toEqual({ keys: "Ctrl+Alt+Left" });
    expect(readShortcut(press("PageDown", 34, "as"))).toEqual({ keys: "Alt+Shift+PageDown" });
    expect(readShortcut(press("F5", 116, "cs"))).toEqual({ keys: "Ctrl+Shift+F5" });
  });

  it("lets F13 to F24 stand alone", () => {
    expect(readShortcut(press("F13", 124))).toEqual({ keys: "F13" });
    expect(readShortcut(press("F24", 135, "c"))).toEqual({ keys: "Ctrl+F24" });
    expect(readShortcut(press("F12", 123))).toBe("invalid");
  });

  it("needs two of Ctrl, Alt and Shift otherwise", () => {
    expect(readShortcut(press("KeyK", 75))).toBe("invalid");
    expect(readShortcut(press("KeyK", 75, "c"))).toBe("invalid");
    expect(readShortcut(press("Space", 32, "s"))).toBe("invalid");
  });

  it("waits past what can't be one", () => {
    expect(readShortcut(press("ControlLeft", 17, "c"))).toBeNull();
    expect(readShortcut(press("Numpad1", 97, "ca"))).toBeNull();
    expect(readShortcut(press("Enter", 13, "ca"))).toBeNull();
    expect(readShortcut(press("F25", 0, "ca"))).toBeNull();
    expect(readShortcut(press("KeyK", 75, "cam"))).toBeNull();
  });
});
