import { z } from "zod";
import { ClientId, LogicalDate } from "./checkins.ts";
import { Timestamp } from "./common.ts";

/** A program file name as Windows lists it, e.g. `VALORANT-Win64-Shipping.exe`. Matched without case. */
const ProcessName = z.string().trim().min(1).max(128);

/** A game the desktop watches for (SPEC 4.6a). Never deleted, only deactivated. */
export const GameInput = z
  .object({
    name: z.string().trim().min(1).max(64),
    /** Any of these in the foreground means the game is in front. */
    process_names: z.array(ProcessName).min(1).max(8),
    /** For games whose client and match are separate: only this process counts as playing. */
    match_process: ProcessName.nullable(),
    /** A habit someone wants to look at: its sessions of 45+ min end with "Worth it?". */
    watched: z.boolean(),
    /**
     * Break reminders come up while it's played; otherwise they wait until it's left. Left out, a
     * game keeps its choice, and one without a choice goes by the server's list of online matches.
     */
    breaks_during: z.boolean().optional(),
    active: z.boolean(),
  })
  .meta({ id: "GameInput" });
export type GameInput = z.infer<typeof GameInput>;

export const Game = GameInput.extend({ id: z.string(), breaks_during: z.boolean() }).meta({
  id: "Game",
});
export type Game = z.infer<typeof Game>;

export const GamesResponse = z.object({ games: z.array(Game) }).meta({ id: "GamesResponse" });

export const GameIdParams = z.object({ id: ClientId });

/** A stretch of play, written by the desktop when it starts and again when it ends. */
export const GameSessionInput = z
  .object({
    game_id: ClientId,
    started_at: Timestamp,
    ended_at: Timestamp.nullable(),
  })
  .meta({ id: "GameSessionInput" });
export type GameSessionInput = z.infer<typeof GameSessionInput>;

export const WorthIt = z.enum(["yes", "meh", "no"]).meta({ id: "WorthIt" });
export type WorthIt = z.infer<typeof WorthIt>;

export const GameSession = GameSessionInput.extend({
  id: z.string(),
  /** The logical day the session started on. */
  logical_date: LogicalDate,
  worth_it: WorthIt.nullable(),
}).meta({ id: "GameSession" });
export type GameSession = z.infer<typeof GameSession>;

export const SessionIdParams = z.object({ id: ClientId });

export const WorthItRequest = z.object({ worth_it: WorthIt }).meta({ id: "WorthItRequest" });
export type WorthItRequest = z.infer<typeof WorthItRequest>;

/** Seconds of active PC time per category for one logical day (SPEC 4.6b). */
const Seconds = z
  .int()
  .min(0)
  .max(2 * 86_400);
export const ScreenTimeDay = z
  .object({
    games: Seconds,
    youtube: Seconds,
    reddit: Seconds,
    other: Seconds,
  })
  .meta({ id: "ScreenTimeDay" });
export type ScreenTimeDay = z.infer<typeof ScreenTimeDay>;

/** The phone's categories (SPEC 4.6c), in display order. Stored as text: no CHECK to rebuild. */
export const PHONE_CATEGORIES = [
  "games",
  "youtube",
  "twitch",
  "browser",
  "social",
  "video",
  "other",
] as const;

/**
 * Seconds of phone use per category for one logical day (SPEC 4.6c), from Android's usage stats.
 * App names never leave the phone. A category left out is 0, so an older phone app still fits.
 */
const PhoneSeconds = Seconds.default(0);
export const PhoneScreenTimeDay = z
  .object({
    games: PhoneSeconds,
    youtube: PhoneSeconds,
    twitch: PhoneSeconds,
    browser: PhoneSeconds,
    social: PhoneSeconds,
    video: PhoneSeconds,
    other: PhoneSeconds,
  })
  .meta({ id: "PhoneScreenTimeDay" });
export type PhoneScreenTimeDay = z.infer<typeof PhoneScreenTimeDay>;

export const ScreenTimeParams = z.object({ date: LogicalDate });

export const BreakOutcome = z
  .enum(["done", "snoozed", "dismissed", "ignored", "auto_idle"])
  .meta({ id: "BreakOutcome" });
export type BreakOutcome = z.infer<typeof BreakOutcome>;

/** One break reminder (SPEC 4.6), written when it's due and again when it's resolved. */
export const BreakInput = z
  .object({
    due_at: Timestamp,
    delivered_at: Timestamp.nullable(),
    outcome: BreakOutcome.nullable(),
    /** It waited for a game to end before showing. */
    deferred_for_game: z.boolean(),
    resolved_at: Timestamp.nullable(),
  })
  .meta({ id: "BreakInput" });
export type BreakInput = z.infer<typeof BreakInput>;

export const Break = BreakInput.extend({ id: z.string() }).meta({ id: "Break" });
export type Break = z.infer<typeof Break>;

export const BreakIdParams = z.object({ id: ClientId });
