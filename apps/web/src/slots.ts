import type { Slot } from "@cairn/shared";

/** The check-ins, in the order a day has them. */
export const SLOTS: [Slot, string][] = [
  ["morning", "Morning"],
  ["afternoon", "Afternoon"],
  ["evening", "Evening"],
  ["late_night", "Late night"],
];

/** What each one asks. */
export const QUESTIONS: Record<Slot, string> = {
  morning: "How's the morning?",
  afternoon: "How's the afternoon?",
  evening: "How's the evening?",
  late_night: "Do you actually want to be up?",
};

export const SLOT_LABELS = Object.fromEntries(SLOTS) as Record<Slot, string>;
