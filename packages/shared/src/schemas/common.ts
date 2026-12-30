import { z } from "zod";

/** Body of every non-2xx response. `error` is a stable code; `message` is for logs, not UI. */
export const ErrorResponse = z
  .object({
    error: z.string(),
    message: z.string(),
  })
  .meta({ id: "ErrorResponse" });
export type ErrorResponse = z.infer<typeof ErrorResponse>;

/** UTC timestamp, ISO-8601 with milliseconds and `Z`. */
export const Timestamp = z.iso.datetime();
