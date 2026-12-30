// What isn't set up doesn't show (M18): every window on a new server without extras, and each
// extra on its own.
import type { Page } from "@playwright/test";
import { expect, settle, tauriCalls, test } from "./fixture.ts";
import { TODAY } from "./mock-api.ts";

/** As the shell answers on its first minute. */
const quiet = {
  glance_state: {
    break: null,
    screen: null,
    stretch_minutes: 0,
    break_minutes: 50,
    paused_until: null,
    offline: false,
  },
};
const evening = {
  slot: {
    slot: "evening",
    logical_date: TODAY,
    at: "2026-12-14T19:30:00.000Z",
    expires_at: "2026-12-14T21:00:00.000Z",
  },
  answered: false,
  basics: [],
  today: { logical_date: TODAY, done_basic_ids: [] },
};
const page1 = { width: 1120, height: 760 };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test.describe("a new server", () => {
  test.beforeEach(({ api }) => api.newServer({ setUp: true }));

  test("Plan has tasks and days, and nothing about events", async ({ page, open, api }) => {
    await page.setViewportSize(page1);
    await open("", quiet);
    await expect(page.getByRole("region", { name: "Calendar" })).toBeVisible();
    await expect(page).toHaveScreenshot("plan.png");
    await expect(button(page, "New journal entry")).toBeVisible();
    await expect(page.getByText(/event/)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Last 7 days" })).toHaveCount(0);
    expect(api.requests.some((r) => r.name === "getCalendar")).toBe(false);

    // Month lists the day's schedule at its left, when there can be events.
    await button(page, "Month").click();
    await expect(page.getByRole("grid", { name: "Month" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Schedule" })).toHaveCount(0);
  });

  test("History is only today", async ({ page, open }) => {
    await page.setViewportSize(page1);
    await open("", quiet);
    await button(page, "History").click();
    await expect(page.getByText("No check-ins in these days yet")).toBeVisible();
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("history.png");
    for (const name of ["Show work", "Screen time", "Events"]) {
      await expect(button(page, name)).toHaveCount(0);
    }
    await button(page, "Journal").click();
    await expect(page.getByText("No entries")).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("history-journal.png");
    await button(page, "Write").click();
    expect((await tauriCalls(page)).filter((c) => c.cmd === "open_journal")).toHaveLength(1);
  });

  for (const [i, group] of [
    "Day and check-ins",
    "Basics",
    "Breaks",
    "Games",
    "This PC",
    "Devices",
    "Server",
  ].entries()) {
    test(`Settings: ${group}`, async ({ page, open }) => {
      await page.setViewportSize(page1);
      await open("", quiet);
      await button(page, "Settings").click();
      const groups = page.getByRole("navigation", { name: "Settings" });
      // All but the calendar's.
      await expect(groups.getByRole("button")).toHaveCount(7);
      await groups.getByText(group).click();
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot(`settings-${i + 1}.png`, { fullPage: true });
    });
  }

  test("Capture is for typing, and leaves the clipboard alone", async ({ page, open, api }) => {
    await page.setViewportSize({ width: 460, height: 200 });
    await open("capture", { read_clipboard: { kind: "text", text: "secret", copied_secs_ago: 3 } });
    const add = page.getByRole("textbox", { name: "Add item" });
    await expect(add).toBeFocused();
    await expect(page).toHaveScreenshot("capture.png");
    await expect(button(page, "Load from clipboard")).toHaveCount(0);

    await add.fill("Buy stamps");
    await add.press("Enter");
    await button(page, "Type: Task").click();
    await expect(page.getByRole("option")).toHaveText(["Task", "Note"]);
    await page.keyboard.press("Escape");
    await expect(button(page, "Unpack")).toHaveCount(0);
    expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("read_clipboard");

    api.on("confirmCapture", ({ params }) => ({ id: params.id, tasks: [], events: [], notes: [] }));
    await expect(button(page, "Add")).toBeEnabled();
  });

  test("Glance has the picks, the backlog and the note", async ({ page, open }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await open("glance", quiet);
    await expect(page.getByRole("region", { name: "Note" })).toBeVisible();
    await expect(page).toHaveScreenshot("glance.png");
    for (const name of ["Agenda", "Screen time", "Basics"]) {
      await expect(page.getByRole("region", { name })).toHaveCount(0);
    }
    await expect(button(page, "Journal")).toBeVisible();
  });

  test("the tray panel has the journal too", async ({ page, open }) => {
    await page.setViewportSize({ width: 232, height: 200 });
    await open("tray", quiet);
    const items = page.getByRole("navigation", { name: "Cairn" });
    await expect(items.locator(".menu-option-label")).toHaveText([
      "Open Cairn",
      "Capture",
      "Journal",
      "Hide Glance",
      "Pause reminders 1h",
      "Quit",
    ]);
    await expect(page.locator(".tray-panel")).toHaveScreenshot("tray.png");
  });

  test("the evening check-in offers to write, and its note is typed", async ({ page, open }) => {
    await page.setViewportSize({ width: 360, height: 208 });
    await open("popup", { checkin_context: evening });
    await expect(page.getByRole("heading", { name: "How's the evening?" })).toBeVisible();
    await expect(page).toHaveScreenshot("evening.png");
    await expect(button(page, "Talk about it")).toHaveCount(0);

    await button(page, "Good").click();
    await button(page, "Write about it").click();
    await expect
      .poll(async () => (await tauriCalls(page)).some((c) => c.cmd === "open_journal"))
      .toBe(true);
  });

  test("an evening check-in's note is typed", async ({ page, open }) => {
    await page.setViewportSize({ width: 360, height: 420 });
    await open("popup", { checkin_context: evening });
    await button(page, "Good").click();
    await button(page, "Add a note").click();
    await expect(page.getByRole("textbox", { name: "Note" })).toBeFocused();
    await expect(button(page, "Record")).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(page.locator(".popup-frame")).toHaveScreenshot("evening-note.png");
  });

  test("the day start says what there is", async ({ page, open, api }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await open("popup", { day_start_date: TODAY });
    await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
    await expect(page.locator(".popup-frame")).toHaveScreenshot("day-start.png");
    expect(api.requests.some((r) => r.name === "journalWeek")).toBe(true);
  });
});

test("the server's last answer holds while it's away", async ({ page, open, api }) => {
  api.newServer({ setUp: true });
  await open("popup", { checkin_context: evening });
  await expect(button(page, "Write about it")).toBeVisible();
  await page.route("http://mock/api/**", (route) => route.abort());
  await page.reload();
  await settle(page);
  await expect(button(page, "Write about it")).toBeVisible();
});

test("an extra set up later shows without a restart", async ({ page, open, api }) => {
  api.withoutVoice();
  await open();
  await button(page, "History").click();
  await button(page, "Journal").click();
  await expect(page.locator(".journal-entry")).toHaveCount(3);
  await expect(button(page, "Re-transcribe")).toHaveCount(0);
  api.server = { ...api.server, extras: { ...api.server.extras, voice: true } };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(button(page, "Re-transcribe").first()).toBeVisible();
});

test("without a calendar, what an old one left isn't shown", async ({ page, open, api }) => {
  api.server.extras.calendar = false;
  await open();
  await expect(page.getByText("0 of 2 picks done", { exact: true })).toBeVisible();
  await expect(page.getByText("Dentist")).toHaveCount(0);
  await expect(button(page, "Hide work")).toHaveCount(0);
  await button(page, "History").click();
  await expect(page.locator(".history-day-summary").first()).toContainText("basics");
  await expect(page.getByText("Lisbon trip")).toHaveCount(0);
  await expect(page.getByText(/\d events?/)).toHaveCount(0);
  await expect(button(page, "Show work")).toHaveCount(0);
});

test("without voice, what was spoken still plays but isn't transcribed again", async ({
  page,
  open,
  api,
}) => {
  api.withoutVoice();
  await open();
  await button(page, "History").click();
  await expect(page.getByRole("region", { name: "Journal" }).first()).toBeVisible();
  await button(page, "Journal").click();
  const entries = page.locator(".journal-entry");
  await expect(entries).toHaveCount(3);
  await expect(entries.first().getByRole("button", { name: "Play" })).toBeVisible();
  await expect(button(page, "Re-transcribe")).toHaveCount(0);
  await expect(button(page, "Try again")).toHaveCount(0);
});

test("without voice last week still says what the journal did", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  api.withoutVoice();
  await open("popup", { day_start_date: TODAY });
  await expect(page.getByRole("heading", { name: "Last week" })).toBeVisible();
  await expect(page.getByText(/^Long day at work/)).toBeVisible();
});

test("without key points last week doesn't wait for them", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  api.server.extras.key_points = false;
  api.on("journalWeek", ({ query }) => ({
    start: query.get("start") ?? TODAY,
    entries: 1,
    points: null,
  }));
  await open("popup", { day_start_date: TODAY });
  await expect(page.getByRole("heading", { name: "Last week" })).toBeVisible();
  await expect(page.getByText("Being written")).toHaveCount(0);
});
