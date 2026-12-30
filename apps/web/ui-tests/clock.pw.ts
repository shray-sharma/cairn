// Times as Windows shows them: each window with 24-hour times. The shell says so before the page
// loads; every other test has 12-hour ones.
import type { Page } from "@playwright/test";
import { expect, ON_SERVERS_PC, test, windowsHours } from "./fixture.ts";
import { TODAY } from "./mock-api.ts";

test.beforeEach(({ page }) => windowsHours(page, false));

/** Nothing on the page still says AM or PM. */
const noHalves = (page: Page) => expect(page.getByText(/\d ?[AP]M\b/)).toHaveCount(0);
const field = (page: Page, name: string) => page.getByRole("combobox", { name });

test("Plan, and an event's fields", async ({ page, open, api }) => {
  await open();
  const today = page.getByRole("region", { name: "Mon Dec 14" });
  await expect(today).toContainText("10:00");
  await expect(today).toContainText("16:30");
  await noHalves(page);
  await page.getByText("Dentist").click();
  await expect(page.getByRole("button", { name: "16:30 – 17:15" })).toBeVisible();
  await page.getByRole("button", { name: "16:30 – 17:15" }).click();
  const start = page.getByRole("combobox").first();
  await expect(start).toHaveValue("16:30");
  await start.fill("3:30 pm");
  await start.press("Tab");
  await expect(start).toHaveValue("15:30");
  await noHalves(page);
  expect(api.requests.some((r) => r.name === "updateEvent")).toBe(false);
});

test("the month", async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "Month" }).click();
  await expect(page.getByText("16:30 Dentist")).toBeVisible();
  await noHalves(page);
});

test("Settings: the day's end and the check-ins", async ({ page, open, api }) => {
  await open();
  await page.getByRole("button", { name: "Settings" }).click();
  await expect(field(page, "Morning time")).toHaveValue("11:00");
  await field(page, "Evening time").fill("8:30 pm");
  await page.keyboard.press("Enter");
  await expect(field(page, "Evening time")).toHaveValue("20:30");
  await page.getByRole("button", { name: "Day ends at" }).click();
  await expect(page.getByRole("option", { name: "03:00" })).toBeVisible();
  await page.getByRole("option", { name: "07:00" }).click();
  await expect(page.getByText("Starts Tue 07:00. Days so far keep their dates.")).toBeVisible();
  await noHalves(page);
  const changes = api.requests.filter((r) => r.name === "patchSettings").map((r) => r.body);
  expect(changes[0]).toEqual({ checkin_times: { evening: "20:30" } });
});

test("History", async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Show work" }).click();
  const calendar = page.getByRole("region", { name: "Calendar" }).first();
  await expect(calendar).toContainText("10:00");
  await expect(calendar).toContainText("13:00");
  await noHalves(page);
  await page.getByRole("button", { name: "Journal", exact: true }).click();
  await expect(page.getByText("Mon, Dec 14 · 09:30")).toBeVisible();
  await noHalves(page);
});

test("Glance", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 1200 });
  await open("glance", {
    glance_state: {
      break: null,
      screen: { games: 95, youtube: 40, reddit: 12, other: 180 },
      stretch_minutes: 22,
      break_minutes: 50,
      paused_until: "2026-12-15T02:40:00.000Z",
      offline: false,
    },
  });
  await expect(page.getByText("Mon, Dec 14 · 15:00")).toBeVisible();
  await expect(page.getByText("Reminders paused until 21:40")).toBeVisible();
  await expect(page.getByText("16:30 – 17:15")).toBeVisible();
  await noHalves(page);
  await expect(page).toHaveScreenshot("glance.png");
});

test("Capture", async ({ page, open }) => {
  await page.setViewportSize({ width: 460, height: 420 });
  await open("capture");
  await page.getByRole("textbox", { name: "Add item" }).fill("Dinner");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Type: Task" }).click();
  await page.getByRole("option", { name: "Event" }).click();
  await page.getByRole("button", { name: "Add time" }).click();
  const start = page.getByRole("combobox").first();
  await expect(start).toHaveValue("09:00");
  await start.fill("7 pm");
  await start.press("Tab");
  await expect(start).toHaveValue("19:00");
  await expect(page.getByRole("button", { name: "19:00" })).toBeVisible();
  await noHalves(page);
});

test("the check-in popup and the day start", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 420 });
  const slot = {
    slot: "afternoon",
    logical_date: TODAY,
    at: "2026-12-14T19:30:00.000Z",
    expires_at: "2026-12-14T21:00:00.000Z",
  };
  const today = { logical_date: TODAY, done_basic_ids: [] };
  await open("popup", { checkin_context: { slot, answered: false, basics: [], today } });
  await expect(page.getByText("14:30 check-in")).toBeVisible();

  await page.evaluate((date) => {
    Object.assign(window.cairnTauri!.overrides, { checkin_context: null, day_start_date: date });
    window.dispatchEvent(new Event("tauri:checkin-changed"));
  }, TODAY);
  // Last week comes first.
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("list", { name: "Events" })).toContainText("16:30 – 17:15");
  await noHalves(page);
});

test("the first questions", async ({ page, open, api }) => {
  api.newServer();
  await page.setViewportSize({ width: 1120, height: 760 });
  await open("", ON_SERVERS_PC);
  await expect(field(page, "Wake up")).toHaveValue("08:00");
  await expect(field(page, "Go to bed")).toHaveValue("00:30");
  await expect(page.getByText("Your day ends at 03:00.")).toBeVisible();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(field(page, "Evening time")).toHaveValue("22:30");
  await expect(page.getByText("09:00 check-in")).toBeVisible();
  await noHalves(page);
  await expect(page).toHaveScreenshot("setup-checkins.png");
});

test("12-hour times still take 24-hour ones", async ({ page, open }) => {
  await windowsHours(page, true);
  await open();
  await page.getByRole("button", { name: "Settings" }).click();
  await field(page, "Afternoon time").fill("15:30");
  await page.keyboard.press("Enter");
  await expect(field(page, "Afternoon time")).toHaveValue("3:30 PM");
});
