import { z } from "zod";

/** An extra that's downloaded onto the server's PC when someone wants it (SPEC 4.15). */
export const ExtraId = z.enum(["voice", "key_points"]).meta({ id: "ExtraId" });
export type ExtraId = z.infer<typeof ExtraId>;

export const ExtraDownload = z
  .object({
    id: ExtraId,
    /**
     * `downloading` until it works, so also while the server unpacks and tries it: `done` is `size`
     * then. `failed` stopped, for the reason in `problem`, and keeps what it has for the next try.
     */
    state: z.enum(["off", "downloading", "failed", "on"]),
    /** How much is downloaded in all, in bytes. */
    size: z.number().int().positive(),
    /** How much of that is here. */
    done: z.number().int().min(0),
    /** The space it takes on the drive once it's on, in bytes. */
    disk: z.number().int().positive(),
    /** The RAM it takes while it works, in bytes. None of it in between. */
    ram: z.number().int().positive(),
    /**
     * Why it failed, otherwise null. `offline`: no connection, and the server tries again by itself.
     * `no_space`: the drive is too full. `damaged`: it isn't the file it should be. `gone`: it's no
     * longer at its address, which a newer Cairn knows. `doesnt_run`: this PC can't run it.
     */
    problem: z.enum(["offline", "no_space", "damaged", "gone", "doesnt_run"]).nullable(),
  })
  .meta({ id: "ExtraDownload" });
export type ExtraDownload = z.infer<typeof ExtraDownload>;

export const ExtraDownloads = z
  .object({ extras: z.array(ExtraDownload) })
  .meta({ id: "ExtraDownloads" });
export type ExtraDownloads = z.infer<typeof ExtraDownloads>;
