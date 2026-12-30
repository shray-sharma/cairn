// A message whose fix is in Settings has a button that opens the page: alerts in the main window,
// the day-start popup and Glance, and Capture. (The event editor's is in events.pw.ts.)
import { CAIRN_REFUSED, type Alert } from "@cairn/shared";
import type { Page } from "@playwright/test";
import { expect, settingsOpened, settle, test } from "./fixture.ts";
import { MockError, TODAY } from "./mock-api.ts";

/** As the server says them. */
const NOT_SET_UP: Alert = {
  id: "backup_not_configured",
  message: "Backups aren't set up. That's in Settings on the PC.",
  since: null,
};
const REAUTH: Alert = {
  id: "calendar_reauth",
  message: "Calendar sync needs re-auth. Reconnect in Settings on the PC.",
  since: "2026-12-12T15:00:00.000Z",
};
const STALE: Alert = {
  id: "backup_stale",
  message: "Last backup was 3 days ago.",
  since: "2026-12-11T15:00:00.000Z",
};
/** Fixed elsewhere, and too long for one line in a small window. */
const OFFSITE: Alert = {
  id: "offsite_failed",
  message: "The last off-site backup failed.",
  since: "2026-12-12T15:00:00.000Z",
};

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const onPage = async (page: Page, name: string) => {
  await expect(nav(page).locator("[aria-current]")).toHaveText(name);
};

/** As the shell does when another window asks for a page while this one is open. */
const asks = (page: Page, name: string) =>
  page.evaluate((p) => {
    window.cairnTauri!.overrides.take_settings_page = p;
    window.dispatchEvent(new Event("tauri:settings-page"));
  }, name);

test("alerts in the main window open their page of Settings", async ({ page, open, api }) => {
  api.on("alerts", () => ({ alerts: [NOT_SET_UP, OFFSITE, REAUTH] }));
  await open();
  const alerts = page.locator(".alerts");
  await expect(alerts.getByRole("listitem")).toHaveText([
    "Backups aren't set up.Set up",
    "The last off-site backup failed. Check that Google Drive is running and signed in.",
    "Google sign-in expired.Reconnect",
  ]);
  await expect(page).toHaveScreenshot("alerts-main.png");

  await button(page, "Set up").click();
  await onPage(page, "Server");
  // From one page of Settings to another.
  await button(page, "Reconnect").click();
  await onPage(page, "Calendar");
  expect(await settingsOpened(page)).toEqual([]);

  // Opened by its icon, it starts at the top again.
  await button(page, "History").click();
  await button(page, "Settings").click();
  await onPage(page, "Day and check-ins");
});

test("Google refusing Cairn itself: it says so, and doesn't offer to reconnect", async ({
  page,
  open,
  api,
}) => {
  const message = "Google isn't accepting Cairn. Events aren't up to date.";
  api.on("alerts", () => ({ alerts: [{ ...REAUTH, cause: CAIRN_REFUSED, message }] }));
  await open();
  const alerts = page.locator(".alerts");
  await expect(alerts).toHaveText(message);
  await expect(alerts.getByRole("button")).toHaveCount(0);
  await expect(alerts).toHaveScreenshot("alert-refused.png");
});

test("a backup that failed or is old: the server's words, and Open", async ({
  page,
  open,
  api,
}) => {
  api.on("alerts", () => ({ alerts: [STALE] }));
  await open();
  await expect(page.locator(".alerts")).toHaveText("Last backup was 3 days ago.Open");
  await button(page, "Open").click();
  await onPage(page, "Server");
});

test("a new main window opens on the page that was asked for, once", async ({ page, open }) => {
  await open("", { take_settings_page: "calendar" });
  await onPage(page, "Calendar");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("region", { name: "Calendar" })).toBeVisible();
  await expect(nav(page)).toHaveCount(0);
});

test("an open main window goes to it, from the plan or from Settings", async ({ page, open }) => {
  await open();
  await asks(page, "server");
  await onPage(page, "Server");
  await asks(page, "calendar");
  await onPage(page, "Calendar");
  // Asked again after moving on by hand.
  await nav(page).getByRole("button", { name: "Day and check-ins" }).click();
  await button(page, "Late-night reasons").click();
  await asks(page, "day");
  await expect(page.getByRole("heading", { name: "Check-ins" })).toBeVisible();
  // A page this version doesn't have changes nothing.
  await asks(page, "nowhere");
  await settle(page);
  await onPage(page, "Day and check-ins");
});

test("alerts in the day-start popup", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  api.newServer({ setUp: true });
  api.on("alerts", () => ({ alerts: [NOT_SET_UP, OFFSITE, REAUTH] }));
  await open("popup", { day_start_date: TODAY });
  await expect(page.locator(".popup-frame")).toHaveScreenshot("alerts-day-start.png");
  await button(page, "Set up").click();
  expect(await settingsOpened(page)).toEqual([{ page: "server" }]);
});

test("Capture with an expired sign-in: Reconnect", async ({ page, open, api }) => {
  api.on("confirmCapture", () => {
    throw new MockError(409, "calendar_reauth");
  });
  await open("capture");
  const add = page.getByRole("textbox", { name: "Add item" });
  await add.fill("Dinner");
  await add.press("Enter");
  await button(page, "Add").click();
  await expect(page.getByText("Google sign-in expired")).toBeVisible();
  await button(page, "Reconnect").click();
  expect(await settingsOpened(page)).toEqual([{ page: "calendar" }]);
});

test("alerts in Glance", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  api.on("alerts", () => ({ alerts: [NOT_SET_UP, OFFSITE, REAUTH] }));
  await open("glance");
  await expect(page).toHaveScreenshot("alerts-glance.png");
  await button(page, "Reconnect").click();
  expect(await settingsOpened(page)).toEqual([{ page: "calendar" }]);
});

test("Capture without a calendar: Connect, and what was typed stays", async ({
  page,
  open,
  api,
}) => {
  await page.setViewportSize({ width: 460, height: 320 });
  api.on("confirmCapture", () => {
    throw new MockError(409, "calendar_not_connected");
  });
  await open("capture");
  const add = page.getByRole("textbox", { name: "Add item" });
  await add.fill("Dinner");
  await add.press("Enter");
  await add.fill("Buy stamps");
  await button(page, "Add 2 items").click();
  await expect(page.getByText("Calendar isn't connected")).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("capture-connect.png");
  await button(page, "Connect").click();
  expect(await settingsOpened(page)).toEqual([{ page: "calendar" }]);
  expect((await page.evaluate(() => window.cairnTauri!.calls)).map((c) => c.cmd)).not.toContain(
    "close_capture",
  );
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue("Dinner");
  await expect(add).toHaveValue("Buy stamps");
});

test("Capture on a PC that isn't connected", async ({ page, open }) => {
  await page.setViewportSize({ width: 460, height: 130 });
  await open("capture", { load_pairing: null });
  await expect(page.getByText("This PC isn't connected to a server")).toBeVisible();
  await expect(page).toHaveScreenshot("capture-not-connected.png");
});
