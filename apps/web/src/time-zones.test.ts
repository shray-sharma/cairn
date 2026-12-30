import { describe, expect, it } from "vitest";
import { sameClock, timeZones, zoneCity } from "./time-zones.ts";

describe("time zones", () => {
  it("go by their city, under its name today", () => {
    expect(zoneCity("America/New_York")).toBe("New York");
    expect(zoneCity("America/Indiana/Knox")).toBe("Knox, Indiana");
    expect(zoneCity("UTC")).toBe("UTC");
    // The same place, whichever of its names the system uses.
    expect(zoneCity("Asia/Calcutta")).toBe("Kolkata");
    expect(zoneCity("Asia/Kolkata")).toBe("Kolkata");
  });

  it("are listed once each, by city, with the name their clocks go by", () => {
    const zones = timeZones();
    const cities = zones.map((z) => z.city);
    expect(new Set(cities).size).toBe(cities.length);
    expect(cities.indexOf("Chicago")).toBeLessThan(cities.indexOf("London"));
    expect(zones.find((z) => z.id === "America/Chicago")?.name).toBe("Central Time");
  });

  it("have the same clock only if it's the same all year", () => {
    const winter = new Date("2027-01-11T15:00:00Z");
    expect(sameClock("America/New_York", "America/Detroit", winter)).toBe(true);
    expect(sameClock("America/New_York", "America/Chicago", winter)).toBe(false);
    // The same in winter, but Phoenix has no summer time.
    expect(sameClock("America/Denver", "America/Phoenix", winter)).toBe(false);
    expect(sameClock("Asia/Kolkata", "Asia/Calcutta", winter)).toBe(true);
  });
});
