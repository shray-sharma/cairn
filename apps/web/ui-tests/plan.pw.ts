import { expect, more, settle, tauriCalls, test } from "./fixture.ts";
import { daysAgo, event, MockError } from "./mock-api.ts";

test("the Plan view", async ({ page, open }) => {
  await open();
  await expect(page.getByText("Renew passport")).toBeVisible();
  await expect(page).toHaveScreenshot("plan.png");
});

test("ticking a pick marks it done", async ({ page, open, api }) => {
  await open();
  await page.getByRole("checkbox", { name: "Done: Book a haircut" }).click();
  await expect.poll(() => api.tasks.find((t) => t.id === "task-haircut")?.status).toBe("done");
});

test("Delete takes a task out, and Undo brings it back", async ({ page, open, api }) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await more(row, "Delete");

  await expect(page.getByText("Deleted")).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect.poll(() => api.tasks.find((t) => t.id === "task-ink00001")?.status).toBe("dropped");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Order printer ink")).toBeVisible();
  await expect.poll(() => api.tasks.find((t) => t.id === "task-ink00001")?.status).toBe("open");
});

test("a change that isn't saved is named, and nothing typed is lost", async ({ page, open }) => {
  await open();
  await expect(page.getByText("Renew passport")).toBeVisible();
  await page.route("http://mock/api/**", (route) => route.abort());
  const alert = (text: string) => page.getByRole("alert").filter({ hasText: text });

  await page.getByRole("checkbox", { name: "Done: Book a haircut" }).click();
  await expect(alert("Can't reach Cairn")).toContainText("Task changes aren't saved");
  await expect(alert("Not saved")).toHaveText("Not saved: Book a haircut");
  await expect(page).toHaveScreenshot("plan-away.png");

  const box = page.getByRole("textbox", { name: "New task" });
  await box.fill("Buy stamps");
  await box.press("Enter");
  await expect(alert("Not saved")).toHaveText("Not saved: Buy stamps and 1 more");
  await expect(box).toHaveValue("Buy stamps");

  await page.unroute("http://mock/api/**");
  await expect(alert("Can't reach Cairn")).toHaveCount(0);
  await box.press("Enter");
  await expect(alert("Not saved")).toHaveText("Not saved: Book a haircut");
  await expect(box).toHaveValue("");
});

test("a task that can't be deleted comes back", async ({ page, open, api }) => {
  await open();
  api.on("putTask", () => {
    throw new MockError(500, "internal");
  });
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await more(row, "Delete");
  await expect(page.getByRole("alert")).toHaveText("Not saved: Order printer ink");
  await expect(row).toBeVisible();
  await expect(row).toHaveCSS("opacity", "1");
});

test("deleting again after it wasn't saved still offers Undo", async ({ page, open }) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await expect(row).toBeVisible();
  await page.route("http://mock/api/**", (route) => route.abort());
  await more(row, "Delete");
  await expect(page.getByText("Not saved: Order printer ink")).toBeVisible();
  await page.unroute("http://mock/api/**");
  await expect(page.getByText("Can't reach Cairn")).toHaveCount(0);

  await more(row, "Delete");
  await expect(row).toHaveCount(0);
  // Longer than a toast takes to fade, and well within how long this one stays.
  await page.waitForTimeout(1000);
  await expect(page.getByRole("status").filter({ hasText: "Deleted" })).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(row).toBeVisible();
});

test("ticking a basic goes through the desktop's queue", async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "Take meds" }).click();
  await expect
    .poll(async () => (await tauriCalls(page)).find((c) => c.cmd === "log_basic")?.args)
    .toMatchObject({ id: "basic-meds-0001", body: { logical_date: "2026-12-14", done: true } });
});

test("History and Settings open, and Back returns to the Plan", async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByText("Renew passport")).toBeVisible();

  await page.getByRole("button", { name: "Settings" }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByText("Renew passport")).toBeVisible();
});

test("Goals: folded under the backlog, and tasks move both ways", async ({ page, open, api }) => {
  await open();
  const goals = page.getByRole("group", { name: "Goals" });
  const fold = goals.getByRole("button", { name: "Goals" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(goals.getByText("Learn Spanish")).toBeHidden();

  await fold.click();
  await expect(goals.getByText("Learn Spanish")).toBeVisible();
  await expect(page.getByRole("region", { name: "Backlog" })).toHaveScreenshot("goals-open.png");

  const row = page.getByRole("listitem").filter({ hasText: "Fix the shelf" });
  await more(row, "Move to Goals");
  await expect(goals.getByText("Fix the shelf")).toBeVisible();
  expect(api.tasks.find((t) => t.id === "task-shelf01")?.status).toBe("someday");

  const goal = goals.getByRole("listitem").filter({ hasText: "Learn Spanish" });
  await goal.hover();
  await goal.getByRole("button", { name: "To backlog" }).click();
  await expect(goals.getByText("Learn Spanish")).toHaveCount(0);
  expect(api.tasks.find((t) => t.id === "goal-spanish")?.status).toBe("open");
});

test("picks have no limit", async ({ page, open, api }) => {
  await open();
  const backlog = page.getByRole("region", { name: "Backlog" });
  for (const title of ["Fix the shelf", "Order printer ink", "Reply to the landlord"]) {
    const row = backlog.getByRole("listitem").filter({ hasText: title });
    await row.hover();
    await row.getByRole("button", { name: "Pick" }).click();
    await expect(page.getByRole("region", { name: "Picks" }).getByText(title)).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "Picks · 5" })).toBeVisible();
  expect(api.tasks.filter((t) => t.pick_date !== null)).toHaveLength(5);
});

test("a ticked pick moves to the bottom", async ({ page, open }) => {
  await open();
  const picks = page.getByRole("region", { name: "Picks" }).getByRole("listitem");
  await expect(picks.first()).toContainText("Renew passport");
  await page.getByRole("checkbox", { name: "Done: Renew passport" }).click();
  await expect(picks.last()).toContainText("Renew passport");
});

test("a pick's tools show on hover, beside its title, and Alt+Down moves it", async ({
  page,
  open,
  api,
}) => {
  await open();
  const picks = page.getByRole("region", { name: "Picks" });
  const first = picks.getByRole("listitem").first();
  await first.hover();
  await expect(first.getByRole("button", { name: "More actions" })).toBeVisible();
  await expect(first).toHaveScreenshot("pick-hover.png");

  await first.getByRole("button", { name: "Edit: Renew passport" }).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(picks.getByRole("listitem").last()).toContainText("Renew passport");
  expect(
    api.tasks
      .filter((t) => t.pick_date !== null)
      .toSorted((a, b) => (a.pick_order ?? 0) - (b.pick_order ?? 0))
      .map((t) => t.title),
  ).toEqual(["Book a haircut", "Renew passport"]);
});

test("adding and picking a task tells Glance", async ({ page, open, api }) => {
  await open();
  const announced = async () =>
    (await tauriCalls(page)).filter((c) => c.cmd === "emit:data-changed").length;
  await page.getByRole("textbox", { name: "New task" }).fill("Water the plants");
  await page.keyboard.press("Enter");
  await expect.poll(() => api.tasks.some((t) => t.title === "Water the plants")).toBe(true);
  await expect.poll(announced).toBe(1);
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await row.hover();
  await row.getByRole("button", { name: "Pick" }).click();
  await expect.poll(announced).toBe(2);
});

test("a long title wraps before the row's tools instead of running under them", async ({
  page,
  open,
  api,
}) => {
  const ink = api.tasks.find((t) => t.id === "task-ink00001")!;
  ink.title = "Order printer ink, and check whether the cartridge for the old printer still fits";
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  const before = (await row.boundingBox())!.height;
  await row.hover();
  // The tools take width but no height: hovering doesn't change the row.
  expect((await row.boundingBox())!.height).toBe(before);
  const title = (await row.locator(".task-title").boundingBox())!;
  const tools = (await row.locator(".task-tools").boundingBox())!;
  expect(title.x + title.width).toBeLessThanOrEqual(tools.x);
  await expect(row).toHaveScreenshot("backlog-long-title.png");
});

test("a task that rolled over 3 times asks before it's picked", async ({ page, open, api }) => {
  const ink = () => api.tasks.find((t) => t.id === "task-ink00001")!;
  ink().rolled_count = 3;
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await row.hover();
  await row.getByRole("button", { name: "Pick" }).click();
  await expect(row).toContainText("Rolled over 3 times.");
  await page.mouse.move(0, 0);
  await expect(row).toHaveScreenshot("rolled-over.png");

  // Keep picks it, and its count starts over.
  await row.getByRole("button", { name: "Keep" }).click();
  await expect(row).not.toContainText("Rolled over");
  await expect.poll(() => [ink().rolled_count, ink().pick_date]).toEqual([0, "2026-12-14"]);
});

test("a pinned backlog task shows its pin without hovering; the menu pins and unpins", async ({
  page,
  open,
  api,
}) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await expect(row).not.toHaveClass(/\bis-pinned\b/);
  await more(row, "Pin");
  await expect(row).toHaveClass(/\bis-pinned\b/);
  // The bar is only visual: screen readers hear "Pinned".
  await expect(row).toContainText("Pinned:");
  await expect(page.getByRole("region", { name: "Backlog" })).toHaveScreenshot(
    "backlog-pinned.png",
  );
  expect(api.tasks.find((t) => t.id === "task-ink00001")?.starred).toBe(true);
  await more(row, "Unpin");
  await expect(row).not.toHaveClass(/\bis-pinned\b/);
});

test("a pick offers no pin and shows it again back in the backlog", async ({ page, open }) => {
  await open();
  // Renew passport is a pinned pick.
  const row = page.getByRole("listitem").filter({ hasText: "Renew passport" });
  await expect(row).not.toHaveClass(/\bis-pinned\b/);
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await expect(row.getByRole("menuitem")).toHaveText(["Repeat", "Move to backlog", "Delete"]);
  await row.getByRole("menuitem", { name: "Move to backlog" }).click();
  const backlog = page.getByRole("region", { name: "Backlog" });
  await expect(backlog.getByRole("listitem").filter({ hasText: "Renew passport" })).toHaveClass(
    /\bis-pinned\b/,
  );
});

test("Pick is an icon button with a tooltip", async ({ page, open, api }) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await row.hover();
  const pick = row.getByRole("button", { name: "Pick" });
  await expect(pick).toHaveAttribute("data-tip", "Pick");
  await pick.click();
  await expect(
    page.getByRole("region", { name: "Picks" }).getByText("Order printer ink"),
  ).toBeVisible();
  expect(api.tasks.find((t) => t.id === "task-ink00001")?.pick_date).not.toBeNull();
});

test("the ⋯ menu works from the keyboard", async ({ page, open }) => {
  await open();
  const row = page.getByRole("listitem").filter({ hasText: "Order printer ink" });
  await row.getByRole("button", { name: "More actions" }).focus();
  await page.keyboard.press("Enter");
  await expect(row.getByRole("menuitem", { name: "Repeat" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row.getByRole("menuitem", { name: "Pin" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(row.getByRole("menuitem", { name: "Move to Goals" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(row.getByRole("menu")).toBeHidden();
  await expect(row.getByRole("button", { name: "More actions" })).toBeFocused();
});

test.describe("full screen", () => {
  test.use({ viewport: { width: 1920, height: 1080 } });

  test("the day across the top, the calendar under it", async ({ page, open }) => {
    await open();
    await expect(page.locator(".day-week .recharts-area-area")).toBeVisible();
    const picks = (await page.getByRole("region", { name: "Picks" }).boundingBox())!;
    const backlog = (await page.getByRole("region", { name: "Backlog" }).boundingBox())!;
    const calendar = (await page.getByRole("region", { name: "Calendar" }).boundingBox())!;
    expect(backlog.y).toBe(picks.y);
    expect(calendar.y).toBeGreaterThan(backlog.y + backlog.height);
    await expect(page).toHaveScreenshot("plan-wide.png");
  });
});

test("the Schedule is listed only when the week doesn't show the day", async ({ page, open }) => {
  await open();
  const schedule = page.getByRole("region", { name: "Schedule" });
  await expect(page.getByRole("region", { name: "Picks" })).toBeVisible();
  await expect(schedule).toHaveCount(0);
  await page.getByRole("button", { name: "Next week" }).click();
  await expect(schedule).toBeVisible();
  await page.getByRole("button", { name: "This week" }).click();
  await expect(schedule).toHaveCount(0);
  await page.getByRole("button", { name: "Month" }).click();
  await expect(schedule).toBeVisible();
});

test("a week card's height follows the event's length, up to 6 hours", async ({
  page,
  open,
  api,
}) => {
  api.events.push(
    event("event-three-h", "Three hours", "2026-12-16", 13, 16),
    event("event-ninehrs", "Nine hours", "2026-12-18", 9, 18),
  );
  await open();
  const height = async (title: string) =>
    (await page.locator(".week-event", { hasText: title }).boundingBox())!.height;
  // 48 px an hour; a 15-minute standup stays as tall as its text.
  expect(await height("Three hours")).toBeCloseTo(144, 0);
  expect(await height("Nine hours")).toBeCloseTo(288, 0);
  expect(await height("Standup")).toBeLessThan(70);
  await expect(page.getByRole("region", { name: "Calendar" })).toHaveScreenshot("week-lengths.png");
});

test("Hide work leaves out work calendars' events, for Glance too", async ({ page, open, api }) => {
  api.events.push({
    id: "event-work-blk",
    calendar_id: "work-calendar",
    title: "Busy",
    all_day: false,
    busy_only: true,
    work: true,
    start: "2026-12-14T23:00:00.000Z",
    end: "2026-12-15T00:00:00.000Z",
    html_link: null,
    editable: false,
    recurring: false,
  });
  await open();
  const calendar = page.getByRole("region", { name: "Calendar" });
  await expect(calendar.getByText("Busy")).toBeVisible();
  await calendar.getByRole("button", { name: "Hide work" }).click();
  await expect(calendar.getByText("Busy")).toHaveCount(0);
  await expect(calendar.getByRole("button", { name: "Show work" })).toBeVisible();
  // One setting with Glance's, and Glance is told to read it again.
  expect(await page.evaluate(() => localStorage.getItem("cairn.glance.busy"))).toBe("hidden");
  await expect
    .poll(async () => (await tauriCalls(page)).some((c) => c.cmd === "emit:data-changed"))
    .toBe(true);
});

test("the last 7 days: each dot is over its day's label", async ({ page, open }) => {
  await open();
  const week = page.getByRole("region", { name: "Last 7 days" });
  const middles = async (selector: string) => {
    const boxes = await week.locator(selector).evaluateAll((els) =>
      els.map((el) => {
        const box = el.getBoundingClientRect();
        return box.x + box.width / 2;
      }),
    );
    return boxes.toSorted((a, b) => a - b);
  };
  await expect(week.locator(".recharts-line-dot")).toHaveCount(7);
  const dots = await middles(".recharts-line-dot");
  const labels = await middles(".recharts-cartesian-axis-tick-value");
  expect(labels).toHaveLength(7);
  for (const [i, x] of dots.entries()) expect(Math.abs(x - labels[i]!)).toBeLessThan(1.5);
});

test("the last 7 days: mood over basics, and a day opens in History", async ({ page, open }) => {
  await open();
  const week = page.getByRole("region", { name: "Last 7 days" });
  await expect(week.locator(".recharts-area-area")).toBeVisible();
  await expect(week.locator(".recharts-xAxis .recharts-cartesian-axis-tick")).toHaveCount(7);
  // The first day: the middle of the first of 7 bands, right of the 28 px mood axis.
  const box = (await week.locator(".recharts-wrapper").first().boundingBox())!;
  const band = (box.width - 28 - 8) / 7;
  // One tip, whichever of the two synced charts is hovered.
  const bars = (await week.locator(".recharts-wrapper").nth(1).boundingBox())!;
  await page.mouse.move(bars.x + 28 + band / 2, bars.y + bars.height / 2);
  await expect(page.locator(".chart-tip")).toHaveCount(1);
  await page.mouse.move(box.x + 28 + band / 2, box.y + box.height / 2);
  await expect(page.locator(".chart-tip")).toHaveCount(1);
  await expect(page.locator(".chart-tip")).toContainText(/\d of 4 basics/);
  await page.mouse.click(box.x + 28 + band / 2, box.y + box.height / 2);
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await settle(page);
  await expect(page.locator(`#day-${daysAgo(6)}`)).toBeInViewport();
});
