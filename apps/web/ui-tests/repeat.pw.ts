import type { Locator, Page } from "@playwright/test";
import type { TaskRepeat } from "@cairn/shared";
import { expect, more, test } from "./fixture.ts";
import { daysAgo, task, TODAY, type MockApi } from "./mock-api.ts";

// TODAY is Monday, December 14.

const weekly = (weekdays: number[], from: string): TaskRepeat => ({
  after_done: false,
  every: 1,
  unit: "week",
  weekdays,
  month_day: null,
  from,
});

const picks = (page: Page) => page.getByRole("region", { name: "Picks" });
const pickRow = (page: Page, title: string) =>
  picks(page).getByRole("listitem").filter({ hasText: title });
const picker = (page: Page) => page.getByRole("dialog", { name: "Repeat" });
const find = (api: MockApi, id: string) => api.tasks.find((t) => t.id === id);
const sent = (api: MockApi, name: string) =>
  api.requests.filter((r) => r.name === name).map((r) => r.body);
const button = (within: Locator, name: string) => within.getByRole("button", { name, exact: true });

test("a weekly rule from a pick's menu", async ({ page, open, api }) => {
  await open();
  await more(pickRow(page, "Book a haircut"), "Repeat");
  const box = picker(page);
  await expect(button(box, "On certain days")).toBeFocused();
  await expect(button(box, "Week")).toHaveAttribute("aria-pressed", "true");
  await expect(button(box, "Monday")).toHaveAttribute("aria-pressed", "true");
  await expect(button(box, "Don't repeat")).toHaveCount(0);
  // The last day can't be taken away.
  await button(box, "Monday").click();
  await expect(button(box, "Monday")).toHaveAttribute("aria-pressed", "true");

  await button(box, "Thursday").click();
  await button(box, "Monday").click();
  await button(box, "More").click();
  await expect(button(box, "Weeks")).toBeVisible();
  await expect(button(box, "Thu, Dec 17")).toBeVisible();
  await expect(box).toHaveScreenshot("repeat-days.png");

  // The other week, from the calendar, where only Thursdays can be picked.
  await button(box, "Thu, Dec 17").click();
  const calendar = page.getByRole("dialog", { name: "Next time" });
  await expect(button(calendar, "Friday, December 18")).toHaveAttribute("aria-disabled", "true");
  await expect(button(calendar, "Today")).toHaveCount(0);
  await expect(calendar).toHaveScreenshot("repeat-next.png");
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(box).toBeVisible();
  await button(box, "Thu, Dec 17").click();
  await button(calendar, "Thursday, December 24").click();
  await button(box, "Set").click();

  await expect
    .poll(() => sent(api, "patchTask"))
    .toEqual([
      {
        repeat: { ...weekly([4], "2026-12-24"), every: 2 },
        scheduled_date: "2026-12-24",
      },
    ]);
  // Its day is still to come: no longer a pick.
  await expect(pickRow(page, "Book a haircut")).toHaveCount(0);
  await expect.poll(() => find(api, "task-haircut")?.pick_date).toBeNull();
});

test("Esc closes only the picker, and focus goes back to ⋯", async ({ page, open, api }) => {
  await open();
  const row = pickRow(page, "Book a haircut");
  await more(row, "Repeat");
  await page.keyboard.press("Escape");
  await expect(picker(page)).toBeHidden();
  await expect(row.getByRole("button", { name: "More actions" })).toBeFocused();
  expect(sent(api, "patchTask")).toEqual([]);
});

test("after it's done, on a backlog task", async ({ page, open, api }) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await more(row, "Repeat");
  const box = picker(page);
  await button(box, "After it's done").click();
  await button(box, "More").click();
  await expect(button(box, "Days")).toBeVisible();
  await expect(box.getByRole("group", { name: "On" })).toHaveCount(0);
  await expect(box).toHaveScreenshot("repeat-after.png");
  await button(box, "Set").click();

  await expect
    .poll(() => sent(api, "patchTask"))
    .toEqual([
      {
        repeat: {
          after_done: true,
          every: 2,
          unit: "week",
          weekdays: [],
          month_day: null,
          from: null,
        },
        scheduled_date: TODAY,
      },
    ]);
  // Next time is today: one of today's picks.
  await expect(pickRow(page, "Order printer ink")).toBeVisible();
});

test("monthly", async ({ page, open, api }) => {
  await open();
  await more(pickRow(page, "Book a haircut"), "Repeat");
  const box = picker(page);
  await button(box, "Month").click();
  await box.getByRole("button", { name: "On", exact: true }).click();
  await page.getByRole("option", { name: "The 1st" }).click();
  await expect(button(box, "Fri, Jan 1")).toBeVisible();
  await expect(box).toHaveScreenshot("repeat-month.png");
  await button(box, "Set").click();

  await expect
    .poll(() => sent(api, "patchTask"))
    .toEqual([
      {
        repeat: {
          after_done: false,
          every: 1,
          unit: "month",
          weekdays: [],
          month_day: 1,
          from: "2027-01-01",
        },
        scheduled_date: "2027-01-01",
      },
    ]);
});

test("Don't repeat leaves the day", async ({ page, open, api }) => {
  api.tasks = [
    task("task-trash", "Take out the trash", {
      pick_date: TODAY,
      pick_order: 0,
      scheduled_date: TODAY,
      repeat: weekly([1], TODAY),
    }),
  ];
  await open();
  const row = pickRow(page, "Take out the trash");
  await expect(row.getByRole("img", { name: "Repeats" })).toBeVisible();
  await more(row, "Repeat");
  await button(picker(page), "Don't repeat").click();
  await expect.poll(() => sent(api, "patchTask")).toEqual([{ repeat: null }]);
  await expect(row.getByRole("img", { name: "Repeats" })).toHaveCount(0);
  expect(find(api, "task-trash")?.scheduled_date).toBe(TODAY);
});

test("Skip this time, and Undo", async ({ page, open, api }) => {
  api.tasks = [
    task("task-passport", "Renew passport", { pick_date: TODAY, pick_order: 0 }),
    task("task-trash", "Take out the trash", {
      pick_date: TODAY,
      pick_order: 1,
      scheduled_date: TODAY,
      repeat: weekly([1], TODAY),
    }),
  ];
  await open();
  const row = pickRow(page, "Take out the trash");
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await expect(row.getByRole("menuitem")).toHaveText([
    "Repeat",
    "Skip this time",
    "Move to backlog",
    "Delete",
  ]);
  await row.getByRole("menuitem", { name: "Skip this time" }).click();

  await expect(page.getByText("Skipped")).toBeVisible();
  await expect(row).toHaveCount(0);
  expect(sent(api, "skipTask")).toEqual([{ date: TODAY }]);
  expect(find(api, "task-trash")?.scheduled_date).toBe("2026-12-21");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
  expect(find(api, "task-trash")).toMatchObject({
    scheduled_date: TODAY,
    pick_date: TODAY,
    pick_order: 1,
  });
});

test("a repeating task in the backlog, and its question", async ({ page, open, api }) => {
  api.tasks = [
    task("task-coffee", "Clean the coffee machine", {
      scheduled_date: daysAgo(4),
      repeat: weekly([4], daysAgo(4)),
      rolled_count: 3,
    }),
  ];
  await open();
  const backlog = page.getByRole("region", { name: "Backlog" });
  const row = backlog.getByRole("listitem");
  await expect(row.getByRole("img", { name: "Repeats" })).toBeVisible();
  await expect(row).toContainText("Thu Dec 10");
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await expect(row.getByRole("menuitem")).toHaveText(["Repeat", "Skip this time", "Pin", "Delete"]);
  await page.keyboard.press("Escape");

  await row.getByRole("button", { name: "Pick" }).click();
  await expect(button(backlog, "Keep")).toBeVisible();
  await expect(button(backlog, "Move to Goals")).toHaveCount(0);
  await button(backlog, "Skip this time").click();
  await expect(page.getByText("Skipped")).toBeVisible();
  expect(find(api, "task-coffee")?.scheduled_date).toBe("2026-12-17");
});

test("Repeating: folded under Goals, with each next day", async ({ page, open, api }) => {
  api.tasks.push(
    task("task-sheets", "Change the sheets", {
      scheduled_date: "2026-12-24",
      repeat: weekly([4], "2026-12-24"),
    }),
    task("task-plants", "Water the plants", {
      scheduled_date: "2026-12-20",
      repeat: weekly([0], "2026-12-20"),
    }),
  );
  await open();
  const group = page.getByRole("group", { name: "Repeating" });
  const fold = group.getByRole("button", { name: "Repeating" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await fold.click();
  await expect(group.getByRole("listitem")).toHaveText([/Water the plants/, /Change the sheets/]);
  await expect(group.getByRole("listitem").first()).toContainText("Dec 20");
  await group.getByRole("listitem").last().scrollIntoViewIfNeeded();
  await expect(page.getByRole("region", { name: "Backlog" })).toHaveScreenshot("repeating.png");

  const row = group.getByRole("listitem").filter({ hasText: "Water the plants" });
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await expect(row.getByRole("menuitem")).toHaveText(["Repeat", "Skip this time", "Delete"]);
  await page.keyboard.press("Escape");
  await more(row, "Delete");
  await expect(page.getByText("Deleted", { exact: true })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("a finished one shows its next day", async ({ page, open, api }) => {
  api.tasks = [
    task("task-trash", "Take out the trash", {
      pick_date: TODAY,
      pick_order: 0,
      scheduled_date: TODAY,
      repeat: weekly([1], TODAY),
    }),
    task("task-plants", "Water the plants", {
      status: "done",
      pick_date: TODAY,
      pick_order: 1,
      repeat: weekly([0], TODAY),
      next_date: "2026-12-20",
      completed_at: "2026-12-14T15:00:00.000Z",
    }),
  ];
  await open();
  await expect(
    pickRow(page, "Water the plants").getByRole("img", { name: "Repeats, next Dec 20" }),
  ).toHaveText("Dec 20");
  await expect(picks(page)).toHaveScreenshot("repeat-picks.png");
  await expect(page.getByRole("region", { name: "Calendar" })).toHaveScreenshot("repeat-week.png");
});

test("capture: Repeat on a task's value line", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 460, height: 560 });
  await open("capture", { logical_today: TODAY });
  const add = page.getByRole("textbox", { name: "Add item" });
  await add.fill("Replace the water filter");
  await add.press("Enter");
  await add.fill("Book the vet");
  await add.press("Enter");

  const first = page.getByRole("listitem").filter({ has: page.locator('[value*="filter"]') });
  await first.getByRole("button", { name: "Repeat" }).click();
  const box = picker(page);
  await button(box, "Month").click();
  for (let i = 0; i < 2; i++) await button(box, "More").click();
  await button(box, "Set").click();
  await expect(first.getByRole("button", { name: "Every 3 months on the 14th" })).toBeVisible();
  await expect(first.getByRole("button", { name: "Mon, Dec 14" })).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("capture-repeat.png");

  await page.getByRole("button", { name: "Add 2 items" }).click();
  await expect
    .poll(() => sent(api, "confirmCapture"))
    .toMatchObject([
      {
        items: [
          {
            start: TODAY,
            repeat: { unit: "month", every: 3, month_day: 14, from: TODAY },
          },
          { title: "Book the vet", start: null },
        ],
      },
    ]);
});

test("capture: No date and another type drop the repeat", async ({ page, open, api }) => {
  await open("capture", { logical_today: TODAY });
  const add = page.getByRole("textbox", { name: "Add item" });
  await add.fill("Water plants");
  await add.press("Enter");
  await button(page.locator("body"), "Repeat").click();
  await button(picker(page), "Set").click();
  await button(page.locator("body"), "Mon, Dec 14").click();
  await button(page.getByRole("dialog", { name: "Date" }), "No date").click();
  await expect(button(page.locator("body"), "Repeat")).toBeVisible();

  await button(page.locator("body"), "Repeat").click();
  await button(picker(page), "Set").click();
  await page.getByRole("button", { name: "Type: Task" }).click();
  await page.getByRole("option", { name: "Note" }).click();
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect.poll(() => sent(api, "confirmCapture").length).toBe(1);
  expect(JSON.stringify(sent(api, "confirmCapture"))).not.toContain("after_done");
});

test("a pick with a coming day keeps it in the backlog", async ({ page, open, api }) => {
  api.tasks = [
    task("task-sheets", "Change the sheets", {
      pick_date: TODAY,
      pick_order: 0,
      scheduled_date: "2026-12-17",
      repeat: weekly([4], "2026-12-17"),
    }),
  ];
  await open();
  await more(pickRow(page, "Change the sheets"), "Move to backlog");
  await expect(page.getByRole("group", { name: "Repeating" })).toBeVisible();
  expect(find(api, "task-sheets")).toMatchObject({
    scheduled_date: "2026-12-17",
    pick_date: null,
  });
});
