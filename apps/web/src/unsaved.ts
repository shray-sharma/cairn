import { useEffect } from "react";
import { setUnsaved } from "./desktop.ts";

/** What on this page has something typed or recorded that isn't saved yet. */
const open = new Set<symbol>();
let told: boolean | null = null;

function tell(): void {
  const unsaved = open.size > 0;
  if (unsaved === told) return;
  told = unsaved;
  setUnsaved(unsaved).catch(() => undefined);
}

/** While `unsaved`, Cairn doesn't close itself for an update (SPEC 4.16). */
export function useUnsaved(unsaved: boolean): void {
  useEffect(() => {
    const me = Symbol("unsaved");
    if (unsaved) open.add(me);
    tell();
    return () => {
      open.delete(me);
      tell();
    };
  }, [unsaved]);
}
