import { expect, settle, tauriCalls, test } from "./fixture.ts";
import { daysAgo } from "./mock-api.ts";

test.beforeEach(async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "History" }).click();
  // Off the header, so the History icon's tip isn't in the screenshots.
  await page.mouse.move(0, 0);
  await settle(page);
});

test("Days: the chart and the day list", async ({ page }) => {
  await expect(page.getByRole("region", { name: "Mood over time" })).toBeVisible();
  // The mood band draws a moment after the line; an early frame would otherwise pass the
  // comparison (it retries until a frame matches).
  await expect(page.locator(".recharts-area-area")).toBeVisible();
  await expect(page).toHaveScreenshot("history-days.png", { fullPage: true });
});

test("moods and energy read as words, not numbers", async ({ page }) => {
  const days = page.locator(".history-checkin");
  await expect(days.first()).toBeVisible();
  const text = (await days.allInnerTexts()).join("\n");
  expect(text).not.toMatch(/of 5|Energy \d/);
  await expect(page.getByText(/^Energy: (Drained|Low|Okay|Good|High)/).first()).toBeVisible();
  await expect(
    page.getByRole("img", { name: /^(Awful|Bad|Meh|Good|Great)$/ }).first(),
  ).toBeVisible();
});

test("a day's calendar lists its events, all-day first, work only when asked", async ({ page }) => {
  const today = page.locator(".history-day").first();
  const calendar = today.getByRole("region", { name: "Calendar" });
  const events = calendar.locator(".history-event");
  // Work (free/busy-only) events are left out by default: from the list, its time and the count.
  await expect(events).toHaveText(["All dayLisbon trip", "10:00 AMStandup"]);
  await expect(calendar.getByText("Calendar · 15m")).toBeVisible();
  await expect(today.locator(".history-day-summary")).toContainText("2 events");

  await page.getByRole("button", { name: "Show work" }).click();
  await expect(events).toHaveText(["All dayLisbon trip", "10:00 AMStandup", "1:00 PMBusy"]);
  await expect(calendar.getByText("Calendar · 1h 15m")).toBeVisible();
  await expect(today.locator(".history-day-summary")).toContainText("3 events");
  await expect(page.getByRole("button", { name: "Hide work" })).toBeVisible();
});

test("an open day: basics and screen time across the top, done and the calendar under them", async ({
  page,
}) => {
  const today = page.locator(".history-day").first();
  const top = async (name: string) => (await today.getByRole("region", { name }).boundingBox())!.y;
  expect(await top("Basics")).toBe(await top("Screen time"));
  expect(await top("Done")).toBe(await top("Calendar"));
  expect(await top("Done")).toBeGreaterThan(await top("Basics"));
  // Games sit under the calendar, so screen time alone sets the top row's height.
  expect(await top("Games")).toBeGreaterThan(await top("Calendar"));
});

test("a day's screen time: PC and phone apart, and their total", async ({ page }) => {
  const group = page.locator(".history-group").filter({ hasText: "Screen time" }).first();
  await expect(group.getByRole("group", { name: "PC" })).toBeVisible();
  const phone = group.getByRole("group", { name: "Phone" });
  await expect(phone.getByText("Browser", { exact: false })).toBeVisible();
  await expect(group).toHaveScreenshot("history-screen-time.png");
});

test("games: one line per game, sessions folded under it", async ({ page }) => {
  const valheim = page.getByRole("button", { name: /Valheim 1h 22m/ });
  await expect(valheim).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByText("Celeste 25m")).toBeVisible();
  await valheim.click();
  const games = page.locator(".history-group").filter({ hasText: "Valheim" });
  await expect(games.getByText("Worth it: Yes")).toBeVisible();
  await expect(games).toHaveScreenshot("history-games.png");
});

test("the mood line stops where there were no check-ins", async ({ page }) => {
  const line = page.locator(".recharts-line-curve");
  await expect(line).toBeVisible();
  // Nov 15 to 18, Nov 24 to Dec 12, then today on its own: a separate stretch each.
  expect((await line.getAttribute("d"))?.match(/M/g)).toHaveLength(3);
});

test("a long range is by week: averages a day, and a week scrolls to its days", async ({
  page,
}) => {
  await page.getByRole("button", { name: "90" }).click();
  const chart = page.getByRole("region", { name: "Mood over time" });
  await expect(chart.getByRole("heading", { name: "Mood · weekly average" })).toBeVisible();
  // 90 days ending Monday, Dec 14.
  await expect(chart.locator(".recharts-line-dot")).toHaveCount(14);

  const dot = (await chart.locator(".recharts-line-dot").nth(8).boundingBox())!;
  await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
  const tip = page.locator(".chart-tip");
  await expect(tip).toContainText("Nov 9 – 15");
  await expect(tip).toContainText(/days from \w+ to \w+ · \d+ check-ins/);
  await expect(tip).toContainText(/\dh \d\dm a day/);
  await page.mouse.click(dot.x + dot.width / 2, dot.y + dot.height / 2);
  const week = page.getByRole("region", { name: "Nov 9 – 15" });
  await expect(week).toBeInViewport();
  // Nothing opens: it's a week, not a day.
  await expect(week.locator('[aria-expanded="true"]')).toHaveCount(0);
});

test("the chart's tip leaves out a measure with nothing recorded", async ({ page }) => {
  await page.getByRole("button", { name: "All", exact: true }).click();
  const chart = page.getByRole("region", { name: "Mood over time" });
  await expect(chart.getByRole("heading", { name: "Mood · weekly average" })).toBeVisible();
  // The first week holds only imported moods, from before Cairn.
  const dot = (await chart.locator(".recharts-line-dot").first().boundingBox())!;
  const tip = page.locator(".chart-tip");
  for (const measure of ["Screen time", "Basics", "Events"]) {
    await chart.getByRole("button", { name: measure }).click();
    await page.mouse.move(dot.x + dot.width / 2, dot.y + dot.height / 2);
    await expect(tip.locator("span")).toHaveText(["Aug 17 – 23", /Daylio$/]);
  }
});

test("the chart's measure and the range switch", async ({ page, api }) => {
  const measures = page.getByRole("group", { name: "Shown under mood" });
  await measures.getByRole("button", { name: "Tasks done" }).click();
  await expect(measures.getByRole("button", { name: "Tasks done" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.getByRole("button", { name: "90" }).click();
  await expect
    .poll(() => api.requests.some((r) => r.name === "history" && r.query.includes("days=90")))
    .toBe(true);
  await expect(page.getByRole("region", { name: "Mood over time" })).toHaveScreenshot(
    "history-chart-90.png",
  );
});

test("All reaches back to imported days, marked with their app", async ({ page, api }) => {
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect
    .poll(() => api.requests.some((r) => r.name === "history" && r.query.includes("days=all")))
    .toBe(true);
  await expect(page.locator(".recharts-area-area")).toBeVisible();
  await expect(page.getByRole("region", { name: "Mood over time" })).toHaveScreenshot(
    "history-chart-all.png",
  );

  // A Daylio day: its mood face on the line, and the entry under "From Daylio".
  const daylio = page.locator(`#day-${daysAgo(100)}`);
  await daylio.locator(".history-day-head").click();
  await expect(daylio.getByText("From Daylio")).toBeVisible();
  await expect(daylio.getByText("Quiet evening in.")).toBeVisible();
  await expect(daylio.getByText("None answered")).toHaveCount(0);

  // A Finch day: its goals counted as basics, listed under "From Finch". Cairn had no basics yet,
  // so there's no total.
  const day = page.locator(`#day-${daysAgo(95)}`);
  await expect(day.locator(".history-day-summary")).toHaveText("4 basics");
  await day.locator(".history-day-head").click();
  await expect(day.getByText("From Finch")).toBeVisible();
  await expect(day).toHaveScreenshot("history-day-finch.png");
});

test("a recent day's basics can be ticked after it ended", async ({ page }) => {
  await page.getByRole("button", { name: /^Sun, Dec 13/ }).click();
  const day = page.locator("#day-2026-12-13");
  const outside = day.getByRole("button", { name: "Go outside" });
  await expect(outside).toHaveAttribute("aria-pressed", "false");
  // The summary counts it out of the day's basics.
  const summary = day.locator(".history-day-summary");
  const done = Number(/(\d+) of 4 basics/.exec((await summary.textContent()) ?? "")?.[1]);
  await outside.click();
  await expect(outside).toHaveAttribute("aria-pressed", "true");
  await expect(summary).toContainText(`${done + 1} of 4 basics`);
  const calls = await tauriCalls(page);
  expect(calls.find((c) => c.cmd === "log_basic")?.args).toMatchObject({
    id: "basic-outside01",
    body: { logical_date: "2026-12-13", done: true },
  });
});

test("a day more than a week back lists its basics, read-only", async ({ page }) => {
  const head = page.locator(".history-day-head").filter({ hasText: "Mon, Dec 7" });
  await head.click();
  const day = page.locator("#day-2026-12-07");
  await expect(day.getByRole("region", { name: "Basics" })).toBeVisible();
  await expect(day.locator(".chip")).toHaveCount(0);
});

test("days are grouped by week, each week one list", async ({ page }) => {
  await expect(page.getByRole("region", { name: "This week" })).toBeVisible();
  const last = page.getByRole("region", { name: "Last week" });
  await expect(last.locator(".history-day-date")).toHaveText([
    "Sun, Dec 13",
    "Sat, Dec 12",
    "Fri, Dec 11",
    "Thu, Dec 10",
    "Wed, Dec 9",
    "Tue, Dec 8",
    "Mon, Dec 7",
  ]);
  // A run of days with nothing recorded stops at the week's start.
  await page.getByRole("button", { name: "90 days" }).click();
  await expect(
    page.getByRole("region", { name: "Nov 16 – 22" }).locator(".history-empty"),
  ).toHaveText("Thu, Nov 19 – Sun, Nov 22 · Nothing recorded");
  await expect(
    page.getByRole("region", { name: "Nov 23 – 29" }).locator(".history-empty"),
  ).toHaveText("Mon, Nov 23 · Nothing recorded");
});

test("a long stretch with nothing recorded is one line between the weeks", async ({
  page,
  api,
}) => {
  // Oct 24 to Dec 3.
  api.historyGap = [11, 51];
  await page.getByRole("button", { name: "90 days" }).click();
  const gap = page.locator(".history-gap");
  await expect(gap).toHaveText("Oct 24 – Dec 3 · Nothing recorded");
  // No empty blocks for the weeks in between, and no leftover rows at either end.
  await expect(page.getByRole("region", { name: "Nov 16 – 22" })).toHaveCount(0);
  for (const name of ["Nov 30 – Dec 6", "Oct 19 – 25"]) {
    const week = page.getByRole("region", { name });
    await expect(week).toBeVisible();
    await expect(week.locator(".history-empty")).toHaveCount(0);
  }
  await gap.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("history-gap.png");

  // An empty week clicked in the chart goes to the gap it's in: Nov 9, the 9th of 14.
  const chart = page.getByRole("region", { name: "Mood over time" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(gap).not.toBeInViewport();
  const box = (await chart.locator(".recharts-wrapper").nth(1).boundingBox())!;
  const x = box.x + 28 + ((box.width - 36) * 8.5) / 14;
  await page.mouse.move(x, box.y + 20);
  await expect(page.locator(".chart-tip")).toHaveText("Nov 9 – 15No check-ins");
  await page.mouse.click(x, box.y + 20);
  await expect(gap).toBeInViewport();
});

test("an open day leads with its journal", async ({ page }) => {
  const today = page.locator(".history-day").first();
  const top = async (name: string) => (await today.getByRole("region", { name }).boundingBox())!.y;
  expect(await top("Journal")).toBeLessThan(await top("Check-ins"));
});

test("what goes with mood: mood with and without each basic and day fact, once there are enough", async ({
  page,
}) => {
  await page.getByRole("button", { name: "90 days" }).click();
  const card = page.getByRole("region", { name: "What goes with mood" });
  await expect(card.locator(".basics-mood-name")).toHaveText([
    "Brush teeth",
    "Take meds",
    "2h+ of games",
    "Drink water",
    "8h+ of screen time",
  ]);
  await expect(
    card.getByRole("img", { name: /^Brush teeth: \w+ with, \w+ without$/ }),
  ).toBeVisible();
  await expect(
    card.getByText("Not enough days yet (10 each way): After a late night, Go outside"),
  ).toBeVisible();
  await expect(card).toHaveScreenshot("mood-factors.png");
});

test("what goes with mood: no card until something has enough days", async ({ page }) => {
  // 30 days: nothing has 10 days each way yet.
  await expect(page.getByRole("region", { name: "This week" })).toBeVisible();
  await expect(page.getByRole("region", { name: "What goes with mood" })).toHaveCount(0);
});

test("games: each game's time, sessions and Worth it? answers over the range", async ({ page }) => {
  const card = page.getByRole("region", { name: "Games" }).first();
  await expect(card.locator(".game-totals-name")).toHaveText(["Valheim", "Celeste"]);
  await expect(card.locator(".game-totals-row").first()).toContainText("Worth it:");
  await expect(card.locator(".game-totals-row").last()).toHaveText(/^Celeste25m · 1 session$/);
  await expect(card).toHaveScreenshot("game-totals.png");
});

test("recorded moods are colored orange to blue, never red or green", async ({ page }) => {
  const color = (mood: number) =>
    page
      .locator(`.history-day-faces .mood-face[data-mood="${mood}"] .face-circle`)
      .first()
      .evaluate((el) => getComputedStyle(el).fill);
  expect(await color(1)).toBe("rgb(240, 127, 60)");
  expect(await color(5)).toBe("rgb(59, 142, 242)");
});

test("a check-in's mood can be corrected", async ({ page, api }) => {
  const today = page.locator(".history-day").first();
  const face = today.getByRole("button", { name: /^Change mood:/ }).first();
  await expect(face).toHaveAccessibleName("Change mood: Meh");
  await face.click();
  const moods = today.getByRole("listbox", { name: "Change mood" });
  await expect(moods.locator("[data-mood]"), "only the one it is now has its color").toHaveCount(1);
  await expect(moods).toHaveScreenshot("change-mood.png");
  await moods.getByRole("option", { name: "Great" }).click();
  await expect(face).toHaveAccessibleName("Change mood: Great");
  // The day's line follows.
  await expect(today.locator(".history-day-faces .mood-face").first()).toHaveAttribute(
    "data-mood",
    "5",
  );
  const sent = api.requests.filter((r) => r.name === "putCheckinMood");
  expect(sent.map((r) => r.body)).toEqual([{ mood: 5 }]);
});
