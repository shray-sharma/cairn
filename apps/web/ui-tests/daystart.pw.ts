// The day-start popup (SPEC 4.9d): on the first day start of a week, last week comes first, then
// today, planned right there.
import type { Page } from "@playwright/test";
import { expect, settle, tauriCalls, test } from "./fixture.ts";
import { TODAY } from "./mock-api.ts";

const DATE = "2026-12-14"; // a Monday: last week is Dec 7 – 13

test("last week comes first, then today; once moved past, only today", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open("popup", { day_start_date: DATE });

  await expect(page.getByRole("heading", { name: "Last week" })).toBeVisible();
  await expect(page.getByText("Dec 7 – 13")).toBeVisible();
  await expect(page.getByRole("columnheader")).toHaveCount(7);
  await expect(page.getByRole("columnheader").first()).toHaveText("Mon");
  const row = (name: string) => page.getByRole("row", { name });
  await expect(row("Mood").getByRole("img")).toHaveCount(7);
  await expect(row("Brush teeth").getByRole("img", { name: /^(Done|Not done)$/ })).toHaveCount(7);
  await expect(page.getByRole("region", { name: "Games" })).toContainText(
    /Valheim.*Worth it: \d+ yes/,
  );
  // The journal's points for the week (here, the one entry's text as it is).
  await expect(page.getByText(/^Long day at work/)).toBeVisible();
  await expect(page.locator(".popup-frame")).toHaveScreenshot("week-review.png");

  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();

  // Seen: the next day start goes straight to today.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Today", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Last week" })).toHaveCount(0);
});

test("Later on last week brings it back with the next day start", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open("popup", { day_start_date: DATE });
  await page.getByRole("button", { name: "Later" }).click();
  expect((await tauriCalls(page)).some((c) => c.cmd === "day_start_later")).toBe(true);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Last week" })).toBeVisible();
});

/** Today's popup, with last week already seen. */
const seen = (page: Page) =>
  page.addInitScript(() => localStorage.setItem("cairn.weekReview.seen", "2026-12-07"));

test("today: pick from the backlog, tick, put back, Done", async ({ page, open, api }) => {
  await seen(page);
  await page.setViewportSize({ width: 360, height: 720 });
  api.tasks = api.tasks.map((t) => ({ ...t, pick_date: null, pick_order: null }));
  await open("popup", { day_start_date: TODAY });
  const frame = page.locator(".popup-frame");
  const picks = page.getByRole("region", { name: "Today's picks" });
  const backlog = page.getByRole("region", { name: /^Backlog/ });

  // Nothing picked: the events, then the backlog, each task with Pick in view.
  await expect(picks).toHaveCount(0);
  await expect(backlog.getByRole("button", { name: /^Pick: / })).toHaveCount(5);
  await expect(frame).toHaveScreenshot("day-start-no-picks.png");

  await page.getByRole("button", { name: "Pick: Order printer ink" }).click();
  await expect(picks.getByRole("listitem")).toHaveText(["Order printer ink"]);
  await page.getByRole("button", { name: "Pick: Book a haircut" }).click();
  await expect(picks.getByRole("listitem")).toHaveText(["Order printer ink", "Book a haircut"]);
  await expect(backlog).toHaveAttribute("aria-label", "Backlog · 3");
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(frame).toHaveScreenshot("day-start-picked.png");

  await page.getByRole("checkbox", { name: "Done: Order printer ink" }).click();
  await expect.poll(() => api.tasks.find((t) => t.id === "task-ink00001")?.status).toBe("done");
  const haircut = picks.getByRole("listitem").filter({ hasText: "Book a haircut" });
  await haircut.hover();
  await haircut.getByRole("button", { name: "Move to backlog" }).click();
  await expect(picks.getByRole("listitem")).toHaveText(["Order printer ink"]);
  await expect(backlog).toContainText("Book a haircut");

  await page.getByRole("button", { name: "Done", exact: true }).click();
  await page.getByRole("button", { name: "Open Cairn" }).click();
  const calls = (await tauriCalls(page)).map((c) => c.cmd).filter((c) => c.startsWith("day_start"));
  expect(calls.slice(-2)).toEqual(["day_start_done", "day_start_open"]);
});

test("today, a full day: what doesn't fit is counted", async ({ page, open, api }) => {
  await seen(page);
  await page.setViewportSize({ width: 360, height: 760 });
  const [first] = api.events;
  api.events = [
    {
      ...first!,
      id: "event-allday1",
      title: "Conference",
      all_day: true,
      start: TODAY,
      end: "2026-12-15",
    },
    ...api.events,
    {
      ...first!,
      id: "event-long001",
      title: "Planning the spring trip with everyone",
      start: "2026-12-14T21:00:00.000Z",
      end: "2026-12-14T22:00:00.000Z",
    },
    {
      ...first!,
      id: "event-late001",
      title: "Film",
      start: "2026-12-15T01:00:00.000Z",
      end: "2026-12-15T03:00:00.000Z",
    },
  ];
  const [task] = api.tasks;
  const extra = [
    "Water the plants",
    "Send the parcel back to the shop before Friday",
    "Call the bank",
    "Clean the desk",
  ];
  api.tasks = [
    ...api.tasks,
    ...extra.map((title, i) => ({
      ...task!,
      id: `task-extra-${i}`,
      title,
      starred: false,
      pick_order: 2 + i,
    })),
  ];
  await open("popup", { day_start_date: TODAY });
  await expect(page.getByRole("region", { name: "Today's picks" })).toContainText("1 more");
  await expect(page.locator(".popup-frame")).toHaveScreenshot("day-start-full.png");
});

test("taller than the screen: it scrolls, with the buttons in view", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 360 });
  await open("popup", { day_start_date: "2026-12-14" });
  await expect(page.getByRole("heading", { name: "Last week" })).toBeInViewport();
  await expect(page.getByRole("button", { name: "Next" })).toBeInViewport({ ratio: 1 });
  await expect(page).toHaveScreenshot("week-review-small-screen.png");
  await page.getByText(/^Long day at work/).scrollIntoViewIfNeeded();
  await expect(page.getByText(/^Long day at work/)).toBeInViewport();
});

test("a pick that isn't saved is named, and Cairn being away is said", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open("popup", { day_start_date: TODAY });
  const next = page.getByRole("button", { name: "Next" });
  await next.or(page.getByText("Renew passport")).first().waitFor();
  if (await next.isVisible()) await next.click();
  await expect(page.getByText("Renew passport")).toBeVisible();
  await page.route("http://mock/api/**", (route) => route.abort());
  await page.getByRole("checkbox", { name: "Done: Book a haircut" }).click();
  await expect(page.getByRole("alert")).toHaveText("Can't reach CairnTask changes aren't saved");
  await settle(page);
  await expect(page.locator(".popup-frame")).toHaveScreenshot("daystart-away.png");

  // Only once that has failed too may the next ones through.
  const refused = page.waitForEvent("requestfailed", (r) => r.method() !== "GET");
  await page.getByRole("checkbox", { name: "Done: Renew passport" }).click();
  await refused;
  await page.unroute("http://mock/api/**");
  await expect(page.getByRole("alert")).toHaveText("Not saved: Renew passport and 1 more");
  await page.getByRole("checkbox", { name: "Done: Renew passport" }).click();
  await expect(page.getByRole("alert")).toHaveText("Not saved: Book a haircut");
});
