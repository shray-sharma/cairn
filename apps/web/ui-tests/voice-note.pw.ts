// The check-in note's mic (SPEC 4.9a): a clip that can't be transcribed stays until it's tried
// again or discarded.
import type { VoiceRequest } from "@cairn/shared";
import type { Page } from "@playwright/test";
import { expect, silentMicrophone, test } from "./fixture.ts";
import { MockError } from "./mock-api.ts";

// Chromium's fake microphone (a beep), allowed without a prompt.
test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

const context = {
  slot: {
    slot: "afternoon",
    logical_date: "2026-12-14",
    at: "2026-12-14T21:00:00.000Z",
    expires_at: "2026-12-14T22:30:00.000Z",
  },
  answered: false,
  basics: [],
  late_night_reasons: null,
  today: { logical_date: "2026-12-14", done_basic_ids: [] },
  game: null,
};

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/** Opens a check-in's note and records a clip that the server fails to transcribe. */
async function failedClip(page: Page) {
  await button(page, "Add a note").click();
  await page.getByRole("textbox", { name: "Note" }).fill("Slept badly.");
  await button(page, "Record").click();
  // Stopping before the first sound arrives makes an empty clip, which is dropped.
  await page.waitForFunction(() => document.documentElement.dataset.sound === "yes");
  await button(page, "Stop").click();
  await expect(page.getByText("Couldn't transcribe the clip")).toBeVisible();
}

test.beforeEach(async ({ page, api, open }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  await page.addInitScript(() => {
    window.MediaRecorder = class extends MediaRecorder {
      constructor(stream: MediaStream, options?: MediaRecorderOptions) {
        super(stream, options);
        this.addEventListener("dataavailable", (e) => {
          if (e.data.size > 0) document.documentElement.dataset.sound = "yes";
        });
      }
    };
  });
  api.on("voice", () => {
    throw new MockError(502, "transcribe_failed");
  });
  // Basics keep the card open after the face.
  await open("popup", {
    checkin_context: {
      ...context,
      basics: [{ id: "b1", label: "Stretch", active: true, sort: 0 }],
    },
  });
  await button(page, "Good").click();
});

test("a clip that couldn't be transcribed can be tried again", async ({ page, api }) => {
  await failedClip(page);
  // Done would close the card and lose the clip.
  await expect(button(page, "Done")).toBeDisabled();
  await page.mouse.move(0, 0);
  await expect(page.locator(".voice-note")).toHaveScreenshot("voice-note-failed.png");

  api.on("voice", ({ body }) => ({
    audio_id: (body as VoiceRequest).id,
    text: "The walk at lunch helped.",
    duration_s: 1.2,
    suggested_keep: false,
  }));
  await button(page, "Try again").click();
  await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue(
    "Slept badly. The walk at lunch helped.",
  );
  await expect(page.getByText("Couldn't transcribe the clip")).toHaveCount(0);
  await expect(button(page, "Done")).toBeEnabled();

  // The same clip both times, under one id.
  const sent = api.requests.filter((r) => r.name === "voice").map((r) => r.body as VoiceRequest);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

test("a clip that couldn't be transcribed can be discarded", async ({ page }) => {
  await failedClip(page);
  await button(page, "Discard").click();
  await expect(page.getByText("Couldn't transcribe the clip")).toHaveCount(0);
  await expect(button(page, "Record")).toBeVisible();
  await expect(button(page, "Done")).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Slept badly.");
});

test("a recording stops and is kept when a game hides the popup", async ({ page, api }) => {
  api.on("voice", ({ body }) => ({
    audio_id: (body as VoiceRequest).id,
    text: "The walk at lunch helped.",
    duration_s: 1.2,
    suggested_keep: false,
  }));
  await button(page, "Add a note").click();
  await button(page, "Record").click();
  await page.waitForFunction(() => document.documentElement.dataset.sound === "yes");
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:popup-hidden")));
  await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue(
    "The walk at lunch helped.",
  );
  await expect(button(page, "Record")).toBeVisible();
});

test("a note says so when no sound comes in, and drops an empty clip", async ({ page, api }) => {
  await silentMicrophone(page, "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)");
  // Room for the warning's two lines: on a screen as short as the other tests' the popup scrolls.
  await page.setViewportSize({ width: 360, height: 480 });
  await page.reload();
  await button(page, "Good").click();
  await button(page, "Add a note").click();
  await button(page, "Record").click();
  const warning = page.getByRole("alert");
  await expect(warning).toHaveText("No sound from Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)", {
    timeout: 10_000,
  });
  await expect(page.locator(".popup-frame")).toHaveScreenshot("voice-note-silent.png");
  await button(page, "Stop").click();
  await expect(button(page, "Record")).toBeVisible();
  await expect(warning).toBeVisible();
  expect(api.requests.some((r) => r.name === "voice")).toBe(false);
  // Trying again starts clean.
  await button(page, "Record").click();
  await expect(warning).toHaveCount(0);
});
