import { describe, expect, it } from "vitest";
import { fillPath } from "./api.ts";

describe("fillPath", () => {
  it("fills path parameters", () => {
    expect(fillPath("/api/basics/{id}/log", { id: "test-teeth" })).toBe(
      "/api/basics/test-teeth/log",
    );
    expect(fillPath("/api/schedule")).toBe("/api/schedule");
  });

  it("refuses to send a placeholder", () => {
    expect(() => fillPath("/api/basics/{id}")).toThrow(/id/);
  });
});
