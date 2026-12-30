// Key points as a download (SPEC 4.15): its card under the one for voice, which is a choice of its
// own. How such a card behaves otherwise is in voice-download.pw.ts.
import type { Page } from "@playwright/test";
import { expect, ON_SERVERS_PC, pairedWith, settle, test } from "./fixture.ts";
import { TAILNET } from "./mock-api.ts";

test.use({ viewport: { width: 1120, height: 960 } });

const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const card = (page: Page, name = "Key points") => page.getByRole("region", { name });
const button = (page: Page, name: string, on = card(page)) =>
  on.getByRole("button", { name, exact: true });

async function toJournal(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await nav(page).getByRole("button", { name: "Journal" }).click();
  await expect(card(page)).toBeVisible();
}
const still = async (page: Page) => {
  await page.mouse.move(0, 0);
  await settle(page);
};

test("it's a choice of its own, next to voice", async ({ page, open, api }) => {
  api.voiceIs({ state: "off" });
  api.pointsAre({ state: "off" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await expect(card(page).locator(".fact-row")).toHaveText([
    "Graphics cardNot needed",
    "TimeAbout a minute for each entry",
    "RAM3.7 GB, only while it works",
    "Download4.2 GB, once",
    "Space4.3 GB",
  ]);
  await still(page);
  await expect(page).toHaveScreenshot("both-off.png");

  await button(page, "Download").click();
  await expect(card(page)).toContainText("Downloading");
  await expect(card(page, "Voice")).toContainText("Off");
  api.pointsAre({ done: 1_290_000_000 });
  await expect(card(page)).toContainText("1.2 of 4.2 GB");
  await expect(button(page, "Cancel")).toBeFocused();

  api.pointsAre({ state: "on" });
  await expect(button(page, "Remove")).toBeVisible();
  await still(page);
  await expect(card(page)).toHaveScreenshot("on.png");
  await button(page, "Remove").click();
  await expect(card(page)).toContainText("Remove key points? The ones written so far stay.");
  await expect(button(page, "No")).toBeFocused();
  await button(page, "Yes").click();
  await expect(card(page)).toContainText("Off");
  expect(api.server.extras).toMatchObject({ key_points: false, voice: false });
});

test("both can be downloaded at once, and what goes wrong is told where it did", async ({
  page,
  open,
  api,
}) => {
  api.voiceIs({ state: "downloading", done: 312_000_000 });
  api.pointsAre({ state: "off" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await page.route("**/api/extras/key_points/download", (route) => route.abort());
  await button(page, "Download").click();
  await expect(page.locator(".settings-group > .error")).toHaveText("Can't reach the server");
  await page.unroute("**/api/extras/key_points/download");
  await button(page, "Download").click();
  await expect(page.locator(".settings-group > .error")).toHaveCount(0);
  api.pointsAre({ state: "failed", problem: "doesnt_run" });
  await expect(card(page)).toContainText("Key points don't run on this PC");
  await expect(card(page, "Voice")).toContainText("310 of 750 MB");
  await still(page);
  await expect(page).toHaveScreenshot("both-under-way.png");
});

test("where only key points can be downloaded, they have the page to themselves", async ({
  page,
  open,
  api,
}) => {
  api.pointsAre({ state: "off" });
  await open("", pairedWith(TAILNET));
  await toJournal(page);
  await expect(card(page, "Voice")).toHaveCount(0);
  await expect(card(page)).toContainText("Your server writes them");
});

test("in the smallest window all of it fits", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  api.pointsAre({ state: "off" });
  await open("", ON_SERVERS_PC);
  await toJournal(page);
  await still(page);
  await expect(card(page)).toHaveScreenshot("small-off.png");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
});
