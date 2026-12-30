import { z } from "zod";

export const HealthResponse = z
  .object({
    status: z.literal("ok"),
    /** Random, and another one after each start: tells whether two addresses are one server. */
    run: z.string().optional(),
  })
  .meta({ id: "HealthResponse" });
export type HealthResponse = z.infer<typeof HealthResponse>;
