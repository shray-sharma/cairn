// Voice as a download (SPEC 4.15): its card in Settings from off to on and back, why it can stop,
// and that microphones and pens change places without a restart.
import type { ExtraDownload } from "@cairn/shared";
import type { Page } from "@playwright/test";
import {
  expect,
  ON_SERVERS_PC,
  pairedWith,
  settingsOpened,
  settle,
  tauriCalls,
  test,
} from "./fixture.ts";
import { TAILNET, type MockApi } from "./mock-api.ts";

test.use({ viewport: { width: 1120, height: 760 } });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const card = (page: Page) => page.getByRole("region", { name: "Voice" });
/** The journal's button, while it has a microphone: a pen has no `rect`. */
const mic = (page: Page, name = "New journal entry") => button(page, name).locator("svg rect");
const bar = (page: Page) => page.getByRole("progressbar", { name: "Download" });
const told = async (page: Page) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "emit:data-changed").length;
const asked = (api: MockApi) => api.requests.filter((r) => r.name === "listExtras").length;
/** What the shell tells every window when another one or another device changed something. */
const hears = (page: Page) =>
  page.evaluate(() => void window.dispatchEvent(new Event("tauri:data-changed")));

async function toJournal(page: Page): Promise<void> {
  await button(page, "Settings").click();
  await nav(page).getByRole("button", { name: "Journal" }).click();
  await expect(card(page)).toBeVisible();
}
const still = async (page: Page) => {
  await page.mouse.move(0, 0);
  await settle(page);
};

const toEntries = async (page: Page) => {
  await button(page, "History").click();
  await button(page, "Journal").click();
  await still(page);
};

test("from off to on, and removed again", async ({ page, open, api }) => {
  api.voiceIs({ state: "off" });
  await open("", ON_SERVERS_PC);
  await expect(button(page, "New journal entry")).toBeVisible();
  await expect(mic(page)).toHaveCount(0);
  await toJournal(page);
  await expect(card(page)).toContainText("Off");
  await expect(card(page).locator(".fact-row")).toHaveText([
    "Graphics cardNot needed",
    "LanguagesEnglish and 24 other European ones",
    "RAM1.5 GB, only while it works",
    "Download750 MB, once",
    "Space840 MB",
  ]);
  await still(page);
  await expect(page).toHaveScreenshot("off.png");

  await button(page, "Download").click();
  await expect(card(page)).toContainText("Downloading");
  await expect(bar(page)).toHaveAttribute("aria-valuetext", "0 of 750 MB");
  api.voiceIs({ done: 312_000_000 });
  await expect(card(page)).toContainText("310 of 750 MB");
  await expect(bar(page)).toHaveAttribute("aria-valuenow", "312000000");
  await expect(bar(page)).toHaveAttribute("aria-valuemax", "750346568");
  // The keyboard stays on the button.
  await expect(button(page, "Cancel")).toBeFocused();
  await still(page);
  await expect(page).toHaveScreenshot("downloading.png");

  api.voiceIs({ done: api.voice.size });
  await expect(card(page)).toContainText("Almost ready");
  await expect(card(page)).not.toContainText("MB");
  await still(page);
  await expect(card(page)).toHaveScreenshot("almost-ready.png");

  const before = await told(page);
  api.voiceIs({ state: "on" });
  await expect(button(page, "Remove")).toBeVisible();
  await expect(card(page).locator(".fact-row")).toHaveText([
    "Space840 MB",
    "RAM1.5 GB, only while it works",
  ]);
  // Every window hears of it: the pen is a microphone now.
  await expect.poll(() => told(page)).toBeGreaterThan(before);
  await expect(mic(page)).toBeVisible();
  await still(page);
  await expect(page).toHaveScreenshot("on.png");

  await button(page, "Remove").click();
  await expect(card(page)).toContainText("Remove voice? Entries and recordings stay.");
  await expect(button(page, "No")).toBeFocused();
  await still(page);
  await expect(card(page)).toHaveScreenshot("remove.png");
  await button(page, "No").click();
  await expect(card(page)).toContainText("On");
  expect(api.requests.some((r) => r.name === "removeExtra")).toBe(false);

  await button(page, "Remove").click();
  await button(page, "Yes").click();
  await expect(card(page)).toContainText("Off");
  await expect(button(page, "Download")).toBeVisible();
  await expect(mic(page)).toHaveCount(0);
});

test("Cancel stops the download", async ({ page, open, api }) => {
  api.voiceIs({ state: "downloading", done: 312_000_000 });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await button(page, "Cancel").click();
  await expect(card(page)).toContainText("Off");
  expect(api.voice.done).toBe(0);
  await expect(bar(page)).toHaveCount(0);
});

test("it's asked how far it is while it downloads and the window can be seen", async ({
  page,
  open,
  api,
}) => {
  api.voiceIs({ state: "downloading", done: 10_000_000 });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  const seen = (visible: boolean) =>
    page.evaluate((v) => {
      Object.defineProperty(document, "hidden", { value: !v, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visible);
  const first = asked(api);
  await expect.poll(() => asked(api)).toBeGreaterThan(first + 1);
  await seen(false);
  await settle(page);
  const hidden = asked(api);
  await page.waitForTimeout(1500);
  expect(asked(api)).toBe(hidden);
  await seen(true);
  await expect.poll(() => asked(api)).toBeGreaterThan(hidden);
  // Off, there's nothing to wait for.
  await button(page, "Cancel").click();
  await expect(card(page)).toContainText("Off");
  await settle(page);
  const off = asked(api);
  await page.waitForTimeout(1500);
  expect(asked(api)).toBe(off);
});

for (const [problem, says] of [
  ["offline", "No connection. It goes on by itself once there is one."],
  ["no_space", "The drive with Cairn's data is too full"],
  ["damaged", "The download was damaged"],
  ["gone", "These files have moved. Update Cairn, then try again."],
  ["doesnt_run", "Voice doesn't run on this PC"],
] satisfies [ExtraDownload["problem"], string][]) {
  test(`stopped: ${problem}`, async ({ page, open, api }) => {
    api.voiceIs({ state: "failed", done: 312_000_000, problem });
    await open("", ON_SERVERS_PC);
    await toJournal(page);
    await expect(card(page)).toContainText("Stopped");
    await expect(card(page)).toContainText(says);
    await still(page);
    await expect(card(page)).toHaveScreenshot(`${problem.replace("_", "-")}.png`);

    await button(page, "Try again").click();
    await expect(card(page)).toContainText("310 of 750 MB");
    await expect(card(page)).not.toContainText(says);
    api.voiceIs({ state: "failed", problem });
    await expect(card(page)).toContainText(says);
    // What's there of it can be deleted.
    await button(page, "Cancel").click();
    await expect(card(page)).toContainText("Off");
    await expect(card(page)).not.toContainText(says);
  });
}

test("without a connection it goes on by itself, and shows it", async ({ page, open, api }) => {
  api.voiceIs({ state: "failed", done: 312_000_000, problem: "offline" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  api.voiceIs({ state: "downloading", problem: null });
  await expect(card(page)).toContainText("Downloading", { timeout: 8000 });
});

test("a server that doesn't answer: it says so, and nothing changes", async ({
  page,
  open,
  api,
}) => {
  api.voiceIs({ state: "off" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await page.route("**/api/extras/voice/download", (route) => route.abort());
  await button(page, "Download").click();
  await expect(page.locator(".settings-group > .error")).toHaveText("Can't reach the server");
  await expect(card(page)).toContainText("Off");
  await page.unroute("**/api/extras/voice/download");
  await button(page, "Download").click();
  await expect(card(page)).toContainText("Downloading");
  await expect(card(page).locator(".error")).toHaveCount(0);
});

test("on another PC it says whose PC does the work", async ({ page, open, api }) => {
  api.voiceIs({ state: "off" });
  await open("", pairedWith(TAILNET));
  await toJournal(page);
  await expect(card(page)).toContainText("Your server turns them into text");
  await still(page);
  await expect(card(page)).toHaveScreenshot("other-pc.png");
  await button(page, "Download").click();
  await expect(card(page)).toContainText("restart your server.");
});

test("in the smallest window all of it fits", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  api.voiceIs({ state: "failed", problem: "gone" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await still(page);
  await expect(card(page)).toHaveScreenshot("small-gone.png");
  await button(page, "Cancel").click();
  await expect(card(page)).toContainText("Off");
  await still(page);
  await expect(card(page)).toHaveScreenshot("small-off.png");
  await button(page, "Download").click();
  await expect(bar(page)).toBeVisible();
  await still(page);
  await expect(card(page)).toHaveScreenshot("small-downloading.png");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
});

test("where it can't be downloaded, Settings has no Journal page", async ({ page, open, api }) => {
  await open("", ON_SERVERS_PC);
  await button(page, "Settings").click();
  await expect(nav(page).getByRole("button", { name: "Calendar" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Journal" })).toHaveCount(0);
  // Nor from an older server, which doesn't say.
  api.server = { ...api.server, voice_available: undefined };
  await hears(page);
  await settle(page);
  await expect(nav(page).getByRole("button", { name: "Journal" })).toHaveCount(0);
  api.voiceIs({ state: "off" });
  await hears(page);
  await expect(nav(page).getByRole("button", { name: "Journal" })).toBeVisible();
});

test("an open window switches between the microphone and the pen", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  api.voiceIs({ state: "off" });
  await open("glance");
  await expect(button(page, "Journal")).toBeVisible();
  await expect(mic(page, "Journal")).toHaveCount(0);
  api.voiceIs({ state: "on" });
  await hears(page);
  await expect(mic(page, "Journal")).toBeVisible();
  api.voiceIs({ state: "off" });
  await hears(page);
  await expect(mic(page, "Journal")).toHaveCount(0);
});

test.describe("History", () => {
  test("an empty journal has the way to voice, while it's off", async ({ page, open, api }) => {
    api.journal = [];
    api.checkinNotes = [];
    api.voiceIs({ state: "off" });
    await open("", ON_SERVERS_PC);
    await toEntries(page);
    await expect(page.getByText("No entries")).toBeVisible();
    await expect(page).toHaveScreenshot("journal-empty.png");
    await button(page, "Turn on voice").click();
    await expect(card(page)).toContainText("Off");
    // The main window goes there itself.
    expect(await settingsOpened(page)).toEqual([]);

    api.voiceIs({ state: "on" });
    await hears(page);
    await toEntries(page);
    await expect(page.getByText("No entries")).toBeVisible();
    await expect(button(page, "Turn on voice")).toHaveCount(0);
  });

  test("an empty journal where voice can't be downloaded", async ({ page, open, api }) => {
    api.journal = [];
    api.withoutVoice();
    await open("", ON_SERVERS_PC);
    await toEntries(page);
    await expect(page.getByText("No entries")).toBeVisible();
    await expect(button(page, "Turn on voice")).toHaveCount(0);
  });

  test("a recording without text says that voice is off, and plays", async ({
    page,
    open,
    api,
  }) => {
    api.voiceIs({ state: "off" });
    await open("", ON_SERVERS_PC);
    await toEntries(page);
    await expect(button(page, "Turn on voice")).toHaveCount(0);
    const entry = page.locator(".journal-entry").nth(2);
    await expect(entry).toContainText("Voice is off, so there's no text yet");
    await expect(button(page, "Re-transcribe")).toHaveCount(0);
    await expect(button(page, "Try again")).toHaveCount(0);
    await expect(entry).toHaveScreenshot("entry-without-voice.png");
    await entry.getByRole("button", { name: "Play" }).click();
    await expect(entry.getByRole("button", { name: "Pause" })).toBeVisible();
  });

  test("a check-in's recording isn't transcribed again without voice", async ({
    page,
    open,
    api,
  }) => {
    api.voiceIs({ state: "off" });
    await open("", ON_SERVERS_PC);
    await button(page, "History").click();
    const clip = page.locator(".history-checkin .clip").first();
    await expect(clip.getByRole("button", { name: "Play" })).toBeVisible();
    await expect(clip.getByRole("button", { name: "Keep" })).toBeVisible();
    await expect(clip.getByRole("button", { name: "Re-transcribe" })).toHaveCount(0);
  });
});
