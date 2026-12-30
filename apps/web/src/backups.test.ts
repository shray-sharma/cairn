import type { Backups } from "@cairn/shared";
import { describe, expect, it } from "vitest";
import { ApiError } from "./api.ts";
import { backupProblem, lastBackup } from "./backups.ts";

describe("lastBackup", () => {
  const now = new Date(2026, 11, 14, 1, 30);
  const text = (last: Date | null, running = false) =>
    lastBackup(
      {
        state: "on",
        folder: "D:\\Cairn backup",
        running,
        last_at: last?.toISOString() ?? null,
        checked_at: null,
        remind: true,
      } satisfies Backups,
      now,
    );

  it("names the calendar's day, also before the day ends", () => {
    expect(text(new Date(2026, 11, 14, 0, 5))).toBe("Today, 12:05 AM");
    expect(text(new Date(2026, 11, 13, 20, 0))).toBe("Yesterday, 8:00 PM");
    expect(text(new Date(2026, 11, 12, 20, 0))).toBe("Dec 12, 8:00 PM");
  });

  it("says when there's none, and when one is being made", () => {
    expect(text(null)).toBe("None yet");
    expect(text(null, true)).toBe("Running…");
    expect(text(new Date(2026, 11, 13, 20, 0), true)).toBe("Running…");
  });
});

describe("backupProblem", () => {
  it("knows the shell's words and the server's codes", () => {
    expect(backupProblem("missing")).toEqual({
      folder: true,
      text: "That folder isn't there. Choose another.",
    });
    expect(backupProblem(new ApiError(409, "folder_has_backups", "…")).folder).toBe(true);
    expect(backupProblem(new ApiError(0, "unreachable", "Failed to fetch"))).toEqual({
      folder: false,
      text: "Can't reach the server",
    });
    expect(backupProblem(new ApiError(500, "internal", "Something broke")).text).toBe(
      "Couldn't save: Something broke",
    );
  });
});
