// Check-ins in a browser (SPEC 4.18): what the desktop app's loop does (checkins.rs), for as long as
// Cairn is open in a tab. One page does it for all of them (background.ts); what it knows is in
// localStorage, where the others find it. Nothing is asked without the server, and an answer that
// doesn't get there shows an error: there's no queue.
import {
  routes,
  ScheduleResponse,
  ScheduleSlot,
  type AnswerRequest,
  type Slot,
} from "@cairn/shared";
import { z } from "zod";
import {
  answerCheckin,
  ApiError,
  claimCheckin,
  fillPath,
  getSchedule,
  getToday,
  releaseCheckin,
  type Auth,
} from "../api.ts";
import type { CheckinContext } from "../desktop.ts";
import { announce } from "./events.ts";
import { HERE } from "./here.ts";
import { closeNotification, notificationsOn, notify } from "./notifications.ts";

const MINUTE = 60_000;
/** One that's due is only asked for here if Cairn was used this recently, or may send notifications. */
const USED_MS = 5 * MINUTE;
/** With nobody at it for this long, the phone asks. */
const RELEASE_MS = 10 * MINUTE;
export const SCHEDULE_MAX_AGE_MS = 10 * MINUTE;
/** Older than it should ever be, as when Cairn was closed or the server is away. */
const TOO_OLD_MS = 15 * MINUTE;

/** The schedule, and the latest check-in that nobody answered, as the server last said. */
const Kept = z.object({
  /** When it was asked for (ms). */
  at: z.number(),
  schedule: ScheduleResponse,
  unanswered: ScheduleSlot.nullable(),
});
export type Kept = z.infer<typeof Kept>;

const Asked = z.object({
  /** `answered` here; `done`: another device has it, or it was given back. */
  phase: z.enum(["shown", "answered", "done"]),
  checkin_id: z.string().nullable(),
  /** Every answer to a check-in has the first one's id, so the server changes that one. */
  answer_id: z.string().nullable(),
  slot: ScheduleSlot.nullable(),
  /** When it was shown here (ms). */
  shown_at: z.number(),
});
export type Asked = z.infer<typeof Asked>;
/** By slot and day (`keyOf`). */
const AskedHere = z.record(z.string(), Asked);
export type AskedHere = z.infer<typeof AskedHere>;

const SCHEDULE = "cairn.browser.schedule";
const ASKED = "cairn.browser.checkins";
const USED = "cairn.browser.used";

function read<T>(schema: z.ZodType<T>, key: string): T | null {
  try {
    return schema.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

const readAsked = () => read(AskedHere, ASKED) ?? {};
const writeAsked = (asked: AskedHere) => localStorage.setItem(ASKED, JSON.stringify(asked));

/** What the server last said, unless that's too long ago to go by. */
export function readKept(now = Date.now()): Kept | null {
  const kept = read(Kept, SCHEDULE);
  return kept && Math.abs(now - kept.at) < TOO_OLD_MS ? kept : null;
}

/** This browser isn't connected any more. */
export function forgetCheckins(): void {
  for (const key of [SCHEDULE, ASKED]) localStorage.removeItem(key);
}

/** Someone is at Cairn now. */
export const used = () => localStorage.setItem(USED, String(Date.now()));
const usedAt = () => Number(localStorage.getItem(USED) ?? 0);

export const keyOf = ({ slot, logical_date }: { slot: Slot; logical_date: string }) =>
  `${slot}|${logical_date}`;

const isOpen = (slot: ScheduleSlot, now: number) =>
  Date.parse(slot.at) <= now && now < Date.parse(slot.expires_at);

/**
 * The check-in to show: the latest one that's being asked here, or else the latest one that nobody
 * answered. One answered here isn't offered again.
 */
export function toShow(
  asked: AskedHere,
  unanswered: ScheduleSlot | null,
  now: number,
): ScheduleSlot | null {
  const [latest] = Object.values(asked)
    .filter((a) => a.phase === "shown")
    .flatMap(({ slot }) => (slot && isOpen(slot, now) ? [slot] : []))
    .toSorted((a, b) => b.at.localeCompare(a.at));
  if (latest) return latest;
  return unanswered && asked[keyOf(unanswered)]?.phase !== "answered" ? unanswered : null;
}

/** `unanswered`: a page that has asked the server itself knows better. */
export function checkinContext(unanswered: ScheduleSlot | null): CheckinContext | null {
  const now = Date.now();
  const kept = readKept(now);
  const slot = kept && toShow(readAsked(), unanswered ?? kept.unanswered, now);
  if (!slot) return null;
  const { basics, late_night_reasons, today } = kept.schedule;
  return { slot, answered: false, basics, late_night_reasons, today, game: null };
}

/** The day it is, by the server's schedule: a day ends when its night does. */
export function logicalToday(now = Date.now()): string | null {
  const days = read(Kept, SCHEDULE)?.schedule.days ?? [];
  const today = days.find((d) => Date.parse(d.starts_at) <= now && now < Date.parse(d.ends_at));
  return today?.logical_date ?? null;
}

export async function answer(body: AnswerRequest): Promise<void> {
  const key = keyOf(body);
  const before = readAsked()[key];
  const answer_id = before?.answer_id ?? body.answer_id;
  const set = (phase: Asked["phase"]) =>
    writeAsked({
      ...readAsked(),
      [key]: {
        checkin_id: null,
        slot: null,
        shown_at: 0,
        ...before,
        phase,
        answer_id,
      },
    });
  // Before it's sent: if only the server's word gets lost, the next try has to have the same id.
  set(before?.phase ?? "done");
  await answerCheckin(HERE, { ...body, answer_id });
  set("answered");
  closeNotification(key);
  announce("checkin-changed");
  announce("schedule-stale");
}

/** Asks the server again, and tells the pages if something is different. */
async function refresh(auth: Auth): Promise<Kept> {
  const at = Date.now();
  const before = readKept();
  const [schedule, today] = await Promise.all([getSchedule(auth), getToday(auth)]);
  const kept = { at, schedule, unanswered: today.unanswered_checkin ?? null };
  localStorage.setItem(SCHEDULE, JSON.stringify(kept));
  const said = (k: Kept | null) =>
    k && JSON.stringify([{ ...k.schedule, generated_at: "" }, k.unanswered]);
  if (said(before) !== said(kept)) announce("checkin-changed");
  return kept;
}

/**
 * Without the days that are over, and with the check-ins that were turned off taken off the screen.
 */
export function upToDate(asked: AskedHere, { schedule }: Kept): AskedHere {
  const listed = new Set(schedule.slots.map(keyOf));
  const made = Date.parse(schedule.generated_at);
  return Object.fromEntries(
    Object.entries(asked)
      .filter(([key]) => (key.split("|")[1] ?? "") >= schedule.today.logical_date)
      .map(([key, a]) => {
        const off = a.slot && Date.parse(a.slot.expires_at) > made && !listed.has(key);
        return [key, a.phase === "shown" && off ? { ...a, phase: "done" as const } : a];
      }),
  );
}

/** Whether asking again could end differently: no answer, signed out, or trouble on the server. */
const notFinal = (err: unknown) =>
  !(err instanceof ApiError) || err.status === 0 || err.status === 401 || err.status >= 500;

/** Asks whether it's for this browser to show. Null: too early by the server's clock. */
async function claim(auth: Auth, slot: ScheduleSlot): Promise<Asked | null> {
  try {
    const { claimed, checkin } = await claimCheckin(auth, {
      slot: slot.slot,
      logical_date: slot.logical_date,
    });
    return {
      phase: claimed ? "shown" : "done",
      checkin_id: checkin.id,
      answer_id: null,
      slot,
      shown_at: Date.now(),
    };
  } catch (err) {
    if (notFinal(err)) throw err;
    if (err instanceof ApiError && err.code === "not_due") return null;
    return { phase: "done", checkin_id: null, answer_id: null, slot, shown_at: Date.now() };
  }
}

/** So the phone asks. One that the server doesn't let go of any more is over here too. */
const release = (auth: Auth, id: string) =>
  releaseCheckin(auth, id).catch((err: unknown) => {
    if (notFinal(err)) throw err;
  });

/** One look at what's due. `stale`: the schedule has changed. */
export async function look(auth: Auth, stale: boolean): Promise<void> {
  const fresh = stale ? null : readKept();
  const kept = fresh && Date.now() - fresh.at < SCHEDULE_MAX_AGE_MS ? fresh : await refresh(auth);
  const now = Date.now();
  const before = readAsked();
  const asked = upToDate(before, kept);
  const mayAsk = now - usedAt() < USED_MS || notificationsOn();
  for (const slot of kept.schedule.checkins_on ? kept.schedule.slots : []) {
    if (!isOpen(slot, now)) continue;
    const key = keyOf(slot);
    const here = asked[key];
    if (!here && mayAsk) {
      // oxlint-disable-next-line no-await-in-loop -- there's hardly ever more than one
      const claimed = await claim(auth, slot);
      if (!claimed) continue;
      asked[key] = claimed;
      if (claimed.phase === "shown") void notify(key, slot);
    } else if (here?.phase === "shown" && now - Math.max(usedAt(), here.shown_at) >= RELEASE_MS) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      if (here.checkin_id) await release(auth, here.checkin_id);
      asked[key] = { ...here, phase: "done" };
    }
  }
  for (const [key, a] of Object.entries(asked)) {
    if (a.phase !== "shown" || !a.slot || !isOpen(a.slot, now)) closeNotification(key);
  }
  if (JSON.stringify(asked) === JSON.stringify(before)) return;
  // Answered in another tab while the server was asked: that stays.
  const answered = Object.entries(readAsked()).filter(([, a]) => a.phase === "answered");
  writeAsked({ ...asked, ...Object.fromEntries(answered) });
  announce("checkin-changed");
}

/**
 * This may be the last page that's closing, so the phone can ask what's waiting here. A page that
 * stays, or this one when it was only loaded again, asks for it once more.
 */
export function giveBack(): void {
  const asked = readAsked();
  for (const [key, { phase, checkin_id }] of Object.entries(asked)) {
    if (phase !== "shown" || checkin_id === null) continue;
    const path = fillPath(routes.releaseCheckin.path, { id: checkin_id });
    // It outlives the page.
    void fetch(path, { method: "POST", keepalive: true });
    closeNotification(key);
    delete asked[key];
  }
  writeAsked(asked);
}
