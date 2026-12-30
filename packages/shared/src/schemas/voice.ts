import { z } from "zod";
import { Timestamp } from "./common.ts";

/** Longest clip, in seconds (SPEC 4.9a). Clients stop recording here. */
export const MAX_VOICE_SECONDS = 180;
/** Largest clip accepted, in bytes before base64: 3 min of Opus at up to ~128 kbps. */
export const MAX_VOICE_BYTES = 3 * 1024 * 1024;
/** Clips longer than this come back with Keep recording suggested (SPEC 4.9a). */
export const KEEP_SUGGESTED_OVER_S = 60;
/** Unkept clips are deleted this long after they were recorded. */
export const UNKEPT_AUDIO_DAYS = 7;

export const AudioId = z.string().regex(/^[A-Za-z0-9_-]{8,56}$/);
export const AudioIdParams = z.object({ id: AudioId });

/** ogg: the same sound in Ogg, which can be skipped through. The desktop's WebM has no index. */
export const AudioQuery = z.object({ format: z.enum(["ogg"]).optional() });
export type AudioQuery = z.infer<typeof AudioQuery>;

/** A recorded clip to transcribe. Sending the same id again returns the stored transcript. */
export const VoiceRequest = z
  .object({
    id: AudioId,
    /** Opus in WebM (desktop) or Ogg (phone); codec parameters left off. */
    media_type: z.enum(["audio/webm", "audio/ogg"]),
    /** Base64, no data: prefix. */
    data: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(Math.ceil(MAX_VOICE_BYTES / 3) * 4),
  })
  .meta({ id: "VoiceRequest" });
export type VoiceRequest = z.infer<typeof VoiceRequest>;

export const VoiceResponse = z
  .object({
    audio_id: AudioId,
    text: z.string(),
    duration_s: z.number(),
    /** Over KEEP_SUGGESTED_OVER_S: the review pre-checks Keep recording. */
    suggested_keep: z.boolean(),
  })
  .meta({ id: "VoiceResponse" });
export type VoiceResponse = z.infer<typeof VoiceResponse>;

export const AudioClip = z
  .object({
    id: AudioId,
    duration_s: z.number(),
    transcript: z.string(),
    kept: z.boolean(),
    /** The check-in whose note it became, if any (set by its answer's audio_ids). */
    checkin_id: z.string().nullable(),
    created_at: Timestamp,
    /** When an unkept clip goes; null while kept. */
    delete_after: Timestamp.nullable(),
  })
  .meta({ id: "AudioClip" });
export type AudioClip = z.infer<typeof AudioClip>;

/** Keep a clip for good, or let it go UNKEPT_AUDIO_DAYS after recording. */
export const AudioUpdate = z.object({ keep: z.boolean() }).meta({ id: "AudioUpdate" });
export type AudioUpdate = z.infer<typeof AudioUpdate>;
