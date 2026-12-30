import { describe, expect, it } from "vitest";
import { micName, noSound, rms, Silence } from "./silence.ts";

/** Measured twice a second from `from` to `to`. */
function during(silence: Silence, from: number, to: number, level: number) {
  for (let at = from + 0.5; at <= to; at += 0.5) silence.measure(level, at);
}

describe("a recording without sound", () => {
  it("is told after 5 seconds, and all of it was silent", () => {
    const silence = new Silence(100);
    during(silence, 100, 104.5, 0);
    expect(silence.long).toBe(false);
    during(silence, 104.5, 105, 0.0004);
    expect(silence.long).toBe(true);
    expect(silence.all).toBe(true);
  });

  it("isn't once there's sound, however little", () => {
    const silence = new Silence(0);
    during(silence, 0, 8, 0);
    silence.measure(0.006, 8.5);
    expect(silence.long).toBe(false);
    expect(silence.all).toBe(false);
  });

  it("isn't told in a pause to think, but is when the sound is gone", () => {
    const silence = new Silence(0);
    during(silence, 0, 60, 0.05);
    during(silence, 60, 79.5, 0.0002);
    expect(silence.long).toBe(false);
    during(silence, 79.5, 80, 0.0002);
    expect(silence.long).toBe(true);
    expect(silence.all).toBe(false);
    silence.measure(0.05, 80.5);
    expect(silence.long).toBe(false);
  });

  it("claims nothing about a time it didn't measure", () => {
    const silence = new Silence(0);
    during(silence, 0, 2, 0);
    // The window was covered for a minute.
    silence.measure(0, 62);
    expect(silence.long).toBe(false);
    expect(silence.all).toBe(false);
    // The sound's clock never started.
    const stopped = new Silence(0);
    for (let i = 0; i < 100; i++) stopped.measure(0, 0);
    expect(stopped.long).toBe(false);
    expect(stopped.all).toBe(false);
  });

  it("is never called empty when it's short", () => {
    const silence = new Silence(0);
    during(silence, 0, 2.5, 0);
    expect(silence.all).toBe(false);
  });
});

it("measures loudness", () => {
  expect(rms(new Float32Array(4))).toBe(0);
  expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBe(0.5);
});

it("names the microphone as Windows does", () => {
  const name = "Microphone (USB Audio - 2)";
  expect(micName(`Default - ${name}`, "default")).toBe(name);
  expect(micName(name, "default")).toBe(name);
  expect(micName(name, "0123")).toBe(name);
  expect(noSound(name)).toBe("No sound from Microphone (USB Audio - 2)");
  expect(noSound(micName("", "default"))).toBe("No sound from the microphone");
});
