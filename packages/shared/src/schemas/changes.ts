import { z } from "zod";

export const ChangesQuery = z.object({
  /** The `version` from the last answer; left out the first time. */
  since: z.string().max(40).default(""),
});
export type ChangesQuery = z.infer<typeof ChangesQuery>;

export const ChangesResponse = z
  .object({
    version: z.string(),
    /** Another device changed something since then, or that isn't known (the server restarted). */
    changed: z.boolean(),
  })
  .meta({ id: "ChangesResponse" });
export type ChangesResponse = z.infer<typeof ChangesResponse>;
