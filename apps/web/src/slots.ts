import type { Slot } from "@cairn/shared";

/** The check-ins, in the order a day has them. */
export const SLOTS: [Slot, string][] = [
  ["morning", "Morning"],
  ["afternoon", "Afternoon"],
  ["evening", "Evening"],
  ["late_night", "Late night"],
];

export const SLOT_LABELS = Object.fromEntries(SLOTS) as Record<Slot, string>;
