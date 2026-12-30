import { describe, expect, it } from "vitest";
import { codeItself, newPairingCode, newSetupKey, withProof } from "./tokens.ts";

const A = "a".repeat(64);
const B = "b".repeat(64);

describe("a typed code that says which certificate is the server's", () => {
  it("has a third group, which the app works out the same way", () => {
    // The same ones are in apps/desktop/src-tauri/src/pinned.rs.
    expect(withProof("K7QM-3XRD", A)).toBe("K7QM-3XRD-DR9E");
    expect(withProof("K7QM-3XRD", B)).toBe("K7QM-3XRD-T4S5");
    expect(withProof("K7QM-3XRE", A)).toBe("K7QM-3XRE-QFBK");
  });

  it("is the same code to the server, with or without that group", () => {
    const code = newPairingCode();
    expect(codeItself(withProof(code, A))).toBe(codeItself(code));
    expect(codeItself(` ${withProof(code, A).toLowerCase().replaceAll("-", " ")} `)).toBe(
      code.replace("-", ""),
    );
    const key = newSetupKey();
    expect(codeItself(key)).toBe(key);
  });
});
