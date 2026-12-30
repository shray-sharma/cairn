import type { Page } from "@playwright/test";
import { expect, more, settle, tauriCalls, test } from "./fixture.ts";
import { daysAgo, event, type MockApi, MockError, NOW, task, TODAY } from "./mock-api.ts";

// The Glance window is a fixed 360 px wide (SPEC 4.9).
test.use({ viewport: { width: 360, height: 900 } });

test("the Glance window", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 1000 });
  await open("glance");
  await expect(page.getByText("Renew passport")).toBeVisible();
  await expect(page).toHaveScreenshot("glance.png");
});

test("Open Cairn shows the main window", async ({ page, open }) => {
  await open("glance");
  await page.getByRole("button", { name: "Open Cairn" }).click();
  await expect
    .poll(async () => (await tauriCalls(page)).filter((c) => c.cmd === "tray_action"))
    .toEqual([{ cmd: "tray_action", args: { action: "open" } }]);
});

test("Hide work leaves out work calendars' events", async ({ page, open, api }) => {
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
  await open("glance");
  const agenda = page.getByRole("region", { name: "Agenda" });
  await expect(agenda.getByText("Busy")).toBeVisible();
  await agenda.getByRole("button", { name: "Hide work" }).click();
  await expect(agenda.getByText("Busy")).toHaveCount(0);
  await expect(agenda.getByRole("button", { name: "Show work" })).toBeVisible();
});

test("an event since last night says when it ends", async ({ page, open, api }) => {
  api.events = [
    {
      ...event("event-train001", "Night train", daysAgo(1), 22, 23),
      end: "2026-12-14T22:30:00.000Z",
    },
  ];
  await open("glance");
  const agenda = page.getByRole("region", { name: "Agenda" });
  await expect(agenda.getByText("to 5:30 PM")).toBeVisible();
  await expect(agenda).toHaveScreenshot("glance-agenda.png");
});

/** So many backlog tasks beside today's picks, and so many events today and tomorrow. */
const fill = (api: MockApi, tasks: number, today = 2) => {
  api.tasks = [
    ...api.tasks.filter((t) => t.pick_date === TODAY),
    ...Array.from({ length: tasks }, (_, i) => task(`task-long-${i}`, `Backlog task ${i + 1}`)),
  ];
  api.events = [
    ...Array.from({ length: today }, (_, i) =>
      event(`event-today-${i}`, `Event ${i + 1}`, TODAY, 16 + i, 17 + i),
    ),
    event("event-tomorrow", "Team lunch", daysAgo(-1), 12, 13),
  ];
};

/** The sizes are measured again in the frame after the window changes. */
const nextFrame = (page: Page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );

const backlog = (page: Page) => page.getByRole("region", { name: "Backlog" });
const rows = (page: Page) => backlog(page).getByRole("listitem");
const agenda = (page: Page) => page.getByRole("region", { name: "Agenda" });
const showMore = (page: Page) => backlog(page).getByRole("button", { name: /^Show \d+ more$/ });
const scrolls = (page: Page) =>
  page.locator(".glance-body").evaluate((body) => body.scrollHeight > body.clientHeight);

test.describe("a long backlog", () => {
  test.use({ viewport: { width: 360, height: 1400 } });

  test("makes room for the agenda, and shows the rest when asked", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    await expect(agenda(page).getByText("Event 1")).toBeInViewport();
    await expect(agenda(page).getByText("Event 2")).toBeInViewport();
    expect(await scrolls(page)).toBe(false);
    const shown = await rows(page).count();
    expect(shown).toBeGreaterThan(8);
    await expect(showMore(page)).toHaveText(`Show ${24 - shown} more`);
    await expect(page).toHaveScreenshot("glance-long-backlog.png");

    await showMore(page).click();
    await expect(rows(page)).toHaveCount(24);
    await agenda(page).scrollIntoViewIfNeeded();
    await expect(agenda(page).getByText("Event 2")).toBeInViewport();
    await backlog(page).getByRole("button", { name: "Show less" }).click();
    await expect(rows(page)).toHaveCount(shown);
  });

  test("in any window height, the next events are there", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    for (const height of [1400, 1100, 900, 700, 500]) {
      await page.setViewportSize({ width: 360, height });
      await expect(agenda(page).getByText("Event 2")).toBeVisible();
      // It scrolls only when it's too short for three tasks and the events.
      await expect
        .poll(async () => (await rows(page).count()) === 3 || !(await scrolls(page)))
        .toBe(true);
      expect(await rows(page).count()).toBeGreaterThanOrEqual(3);
    }
    await expect(rows(page)).toHaveCount(3);
  });

  test("folded, it leaves its room to the agenda", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    await expect(agenda(page).getByText("Team lunch")).toBeHidden();
    await backlog(page).getByRole("button", { name: "Backlog · 24" }).click();
    await expect(agenda(page).getByText("Team lunch")).toBeVisible();
  });

  test("a busy day says how many more events it has", async ({ page, open, api }) => {
    fill(api, 24, 7);
    await open("glance");
    await expect(agenda(page).getByText("Event 3")).toBeVisible();
    await expect(agenda(page).getByText("Event 4")).toBeHidden();
    await expect(agenda(page)).toHaveScreenshot("glance-agenda-more.png");
    await agenda(page).getByRole("button", { name: "4 more today" }).click();
    await expect
      .poll(async () => (await tauriCalls(page)).filter((c) => c.cmd === "tray_action"))
      .toEqual([{ cmd: "tray_action", args: { action: "open" } }]);
  });

  test("a window made shorter shows as many events as one opened that way", async ({
    page,
    open,
    api,
  }) => {
    fill(api, 4, 8);
    await open("glance");
    const events = agenda(page).locator(".agenda-event:visible");
    const heights = [1400, 1280, 1160, 1040, 1280];
    const opened: number[] = [];
    for (const height of heights) {
      await page.setViewportSize({ width: 360, height });
      await page.reload();
      await settle(page);
      await expect(events.first()).toBeVisible();
      await nextFrame(page);
      opened.push(await events.count());
    }
    // Every count it shows on the way, to see that it gets there at once.
    await agenda(page).evaluate((section) => {
      const shown = () =>
        [...section.querySelectorAll(".agenda-event")].filter(
          (e) => getComputedStyle(e).visibility === "visible",
        ).length;
      const seen: number[] = [];
      new MutationObserver(() => {
        if (seen.at(-1) !== shown()) seen.push(shown());
        document.body.dataset.seen = seen.join(" ");
      }).observe(section, { subtree: true, childList: true, attributeFilter: ["class"] });
    });
    for (const [i, height] of heights.entries()) {
      await page.setViewportSize({ width: 360, height });
      await expect(events).toHaveCount(opened[i] ?? 0);
    }
    await expect(page.locator("body")).toHaveAttribute("data-seen", opened.join(" "));
    expect(new Set(opened).size).toBeGreaterThan(2);
  });

  test("a task just added stays in view, though it comes last", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    const shown = await rows(page).count();
    await backlog(page).getByRole("button", { name: "Add a task" }).click();
    await backlog(page).getByRole("textbox", { name: "New task" }).fill("Buy stamps");
    await page.keyboard.press("Enter");
    await expect(rows(page).last()).toContainText("Buy stamps");
    await page.keyboard.press("Escape");
    await expect(rows(page).last()).toContainText("Buy stamps");
    await expect(rows(page)).toHaveCount(shown);
    expect(await scrolls(page)).toBe(false);
  });

  test("a pick moved to it stays in view", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    const picks = page.getByRole("region", { name: "Today's picks" });
    await more(
      picks.getByRole("listitem").filter({ hasText: "Book a haircut" }),
      "Move to backlog",
    );
    await expect(rows(page).filter({ hasText: "Book a haircut" })).toBeInViewport();
    expect(await scrolls(page)).toBe(false);
  });

  test("a task checked off by mistake can still be brought back", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    const first = page.getByRole("checkbox", { name: "Done: Backlog task 1", exact: true });
    await first.click();
    await expect(backlog(page).getByRole("button", { name: "Backlog · 23" })).toBeVisible();
    // It went to the end of the list, and still shows.
    await expect(rows(page).last()).toContainText("Backlog task 1");
    await first.click();
    await expect(backlog(page).getByRole("button", { name: "Backlog · 24" })).toBeVisible();
    await expect(rows(page).first()).toContainText("Backlog task 1");
  });

  test("a task being changed stays, also when it grows", async ({ page, open, api }) => {
    fill(api, 24);
    await open("glance");
    const last = await rows(page).last().locator(".task-title").innerText();
    await backlog(page)
      .getByRole("button", { name: `Edit: ${last}` })
      .click();
    const field = backlog(page).getByRole("textbox").first();
    await expect(field).toBeFocused();
    await field.fill("A long name that takes up more lines than the one it had before, ".repeat(3));
    await nextFrame(page);
    await expect(field).toBeFocused();
    // The next events moved down rather than away.
    await expect(agenda(page).getByText("Event 2")).toBeVisible();
  });
});

test("screen time: the PC from the desktop app and the phone from the server", async ({
  page,
  open,
}) => {
  await open("glance");
  const screen = page.getByRole("region", { name: "Screen time" });
  // The shell sends minutes: 95 + 40 + 12 + 180.
  await expect(screen.getByRole("group", { name: "PC" }).getByText("5h 27m")).toBeVisible();
  await expect(screen.getByText("Games 1h 35m")).toBeVisible();
  await expect(screen.getByRole("group", { name: "Phone" }).getByText("YouTube 45m")).toBeVisible();
  // Categories with nothing counted are left out.
  await expect(screen.getByRole("group", { name: "Phone" }).getByText("Games")).toHaveCount(0);
});

test("a backlog task: Pick, Pin and Move to Goals", async ({ page, open, api }) => {
  await open("glance");
  const ink = () => backlog(page).getByRole("listitem").filter({ hasText: "Order printer ink" });
  await more(ink(), "Pin");
  await expect(ink()).toHaveClass(/\bis-pinned\b/);
  await page.mouse.move(0, 0);
  await expect(backlog(page)).toHaveScreenshot("backlog-pinned.png");
  expect(api.tasks.find((t) => t.id === "task-ink00001")?.starred).toBe(true);

  const shelf = backlog(page).getByRole("listitem").filter({ hasText: "Fix the shelf" });
  await more(shelf, "Move to Goals");
  await expect(shelf).toHaveCount(0);
  expect(api.tasks.find((t) => t.id === "task-shelf01")?.status).toBe("someday");

  await ink().hover();
  await ink().getByRole("button", { name: "Pick" }).click();
  const picks = page.getByRole("region", { name: "Picks" });
  await expect(picks.getByText("Order printer ink")).toBeVisible();
  expect(api.tasks.find((t) => t.id === "task-ink00001")?.pick_date).not.toBeNull();
  // Picks follow drag order, so a pick shows no pin.
  await expect(
    picks.getByRole("listitem").filter({ hasText: "Order printer ink" }),
  ).not.toHaveClass(/\bis-pinned\b/);
});

test("the backlog's title says how many tasks are open, folded too", async ({ page, open }) => {
  await open("glance");
  const title = (n: number) =>
    backlog(page).getByRole("button", { name: `Backlog · ${n}`, exact: true });
  await expect(title(3)).toBeVisible();
  // Picking one takes it out, and ticking one leaves two, then one.
  const row = backlog(page).getByRole("listitem").filter({ hasText: "Order printer ink" });
  await row.hover();
  await row.getByRole("button", { name: "Pick" }).click();
  await expect(title(2)).toBeVisible();
  await backlog(page).getByRole("checkbox").first().click();
  await expect(title(1)).toBeVisible();
  await title(1).click();
  await expect(title(1)).toHaveAttribute("aria-expanded", "false");
});

test("goals: listed quietly under the backlog, and folded for good", async ({
  page,
  open,
  api,
}) => {
  api.tasks.push({
    ...api.tasks.find((t) => t.id === "goal-spanish")!,
    id: "goal-kitchen",
    title: "Redo the kitchen: new counters, proper lighting and a bigger sink",
    description: "Ask Sam about the electrician.",
  });
  await open("glance");
  const goals = page.getByRole("region", { name: "Goals" });
  await expect(goals.getByText("Learn Spanish")).toBeVisible();
  await expect(goals).toHaveScreenshot("goals.png");

  // A goal can be pinned, edited and deleted here, and moves both ways.
  const spanish = goals.getByRole("listitem").filter({ hasText: "Learn Spanish" });
  await more(spanish, "Pin");
  await expect(spanish).toHaveClass(/\bis-pinned\b/);
  await more(spanish, "Move to backlog");
  await expect(spanish).toHaveCount(0);
  expect(api.tasks.find((t) => t.id === "goal-spanish")?.status).toBe("open");
  await more(
    backlog(page).getByRole("listitem").filter({ hasText: "Learn Spanish" }),
    "Move to Goals",
  );
  await expect(spanish).toBeVisible();

  await more(spanish, "Delete");
  await expect(spanish).toHaveCount(0);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(spanish).toBeVisible();
  expect(api.tasks.find((t) => t.id === "goal-spanish")?.status).toBe("someday");

  // Folding is remembered.
  await goals.getByRole("button", { name: "Goals" }).click();
  await expect(spanish).toBeHidden();
  await page.reload();
  await settle(page);
  await expect(goals.getByRole("button", { name: "Goals" })).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(spanish).toBeHidden();
});

test("no goals: no Goals section", async ({ page, open, api }) => {
  api.tasks = api.tasks.filter((t) => t.status !== "someday");
  await open("glance");
  await expect(page.getByText("Renew passport")).toBeVisible();
  await expect(page.getByRole("region", { name: "Goals" })).toHaveCount(0);
});

test("a pick: Move to backlog, and Delete with Undo", async ({ page, open, api }) => {
  await open("glance");
  const picks = page.getByRole("region", { name: "Picks" });
  await more(picks.getByRole("listitem").filter({ hasText: "Book a haircut" }), "Move to backlog");
  await expect(picks.getByText("Book a haircut")).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "Backlog" }).getByText("Book a haircut"),
  ).toBeVisible();
  expect(api.tasks.find((t) => t.id === "task-haircut")?.pick_date).toBeNull();

  await more(picks.getByRole("listitem").filter({ hasText: "Renew passport" }), "Delete");
  await expect(page.getByText("Deleted")).toBeVisible();
  await expect(picks.getByText("Renew passport")).toHaveCount(0);
  expect(api.tasks.find((t) => t.id === "task-passport")?.status).toBe("dropped");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(picks.getByText("Renew passport")).toBeVisible();
  expect(api.tasks.find((t) => t.id === "task-passport")?.status).toBe("open");
  expect(api.tasks.find((t) => t.id === "task-passport")?.pick_date).not.toBeNull();
});

const noteBox = (page: Page) => page.getByRole("textbox", { name: "Note" });
/** What the 30 s refresh does, without the wait. */
const refresh = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));
/** What the desktop shell sends once the server says another device changed something. */
const changedElsewhere = (page: Page) =>
  page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));

test.describe("the note while the server can't save it", () => {
  test("what was typed stays, and is sent once it can be", async ({ page, open, api }) => {
    api.note = "Old note";
    const save = api.handler("putNote");
    api.on("putNote", () => {
      throw new MockError(503, "unavailable");
    });
    await open("glance");
    await expect(noteBox(page)).toHaveValue("Old note");
    await noteBox(page).fill("Ring the plumber");
    await noteBox(page).blur();
    await expect(page.getByText("Not saved yet. Trying again.")).toBeVisible();

    // A refresh tries again. It doesn't put the server's old note back.
    const loads = () => api.requests.filter((r) => r.name === "getNote").length;
    const tries = () => api.requests.filter((r) => r.name === "putNote").length;
    const [loadsBefore, triesBefore] = [loads(), tries()];
    await refresh(page);
    await expect.poll(tries).toBeGreaterThan(triesBefore);
    await settle(page);
    expect(loads()).toBe(loadsBefore);
    await expect(noteBox(page)).toHaveValue("Ring the plumber");

    api.on("putNote", save);
    await refresh(page);
    await expect(page.getByText("Not saved yet. Trying again.")).toHaveCount(0);
    expect(api.note).toBe("Ring the plumber");
    await expect(noteBox(page)).toHaveValue("Ring the plumber");
  });

  test("it outlives the window", async ({ page, open, api }) => {
    api.note = "Old note";
    const save = api.handler("putNote");
    api.on("putNote", () => {
      throw new MockError(503, "unavailable");
    });
    await open("glance");
    await noteBox(page).fill("Ring the plumber");
    await noteBox(page).blur();
    await expect(page.getByText("Not saved yet. Trying again.")).toBeVisible();

    api.on("putNote", save);
    await page.reload();
    await expect(noteBox(page)).toHaveValue("Ring the plumber");
    await expect.poll(() => api.note).toBe("Ring the plumber");
  });
});

test.describe("the note changed on another device", () => {
  test("it shows at once, but never over what's being typed", async ({ page, open, api }) => {
    api.note = "Shelf: 25 cm";
    await open("glance");
    await expect(noteBox(page)).toHaveValue("Shelf: 25 cm");
    api.note = "Shelf: 30 cm";
    await changedElsewhere(page);
    await expect(noteBox(page)).toHaveValue("Shelf: 30 cm");

    await noteBox(page).focus();
    api.note = "From the phone";
    await changedElsewhere(page);
    await settle(page);
    await expect(noteBox(page)).toHaveValue("Shelf: 30 cm");
    await noteBox(page).blur();
    await expect(noteBox(page)).toHaveValue("From the phone");
  });

  test("a change on both keeps both", async ({ page, open, api }) => {
    api.note = "Milk";
    await open("glance");
    await expect(noteBox(page)).toHaveValue("Milk");
    api.note = "Eggs";
    await noteBox(page).fill("Bread");
    await noteBox(page).blur();
    await expect(noteBox(page)).toHaveValue("Eggs\nBread");
    expect(api.requests.findLast((r) => r.name === "putNote")?.body).toEqual({
      text: "Bread",
      base: "Milk",
    });
  });

  test("a save whose answer got lost is sent again as it was", async ({ page, open, api }) => {
    api.note = "Milk";
    const save = api.handler("putNote");
    await open("glance");
    await expect(noteBox(page)).toHaveValue("Milk");
    api.on("putNote", (r) => {
      save(r);
      throw new MockError(503, "unavailable");
    });
    await noteBox(page).fill("Milk, eggs");
    await noteBox(page).blur();
    await expect(page.getByText("Not saved yet. Trying again.")).toBeVisible();

    api.on("putNote", save);
    await noteBox(page).fill("Milk, eggs, bread");
    await noteBox(page).blur();
    await expect.poll(() => api.note).toBe("Milk, eggs, bread");
    await expect(noteBox(page)).toHaveValue("Milk, eggs, bread");
  });
});

const tick = (page: Page, title: string) =>
  page.getByRole("checkbox", { name: `Done: ${title}` }).click();
const notSaved = (page: Page) => page.getByRole("alert").filter({ hasText: "Not saved" });
const away = (page: Page) => page.getByRole("alert").filter({ hasText: "Can't reach Cairn" });

test.describe("a change that isn't saved", () => {
  test("the server is away: it says so and names what to do again", async ({ page, open, api }) => {
    await open("glance");
    await expect(page.getByText("Renew passport")).toBeVisible();
    await page.route("http://mock/api/**", (route) => route.abort());

    await tick(page, "Book a haircut");
    await expect(away(page)).toHaveText("Can't reach CairnTask changes aren't saved");
    await expect(notSaved(page)).toHaveText("Not saved: Book a haircut");
    await expect(page).toHaveScreenshot("glance-away.png");
    // Above what scrolls, so it's there wherever the task was.
    await page.locator(".glance-body").evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(away(page)).toBeInViewport();

    await tick(page, "Renew passport");
    await tick(page, "Renew passport");
    await expect(notSaved(page)).toHaveText("Not saved: Renew passport and 1 more");

    // Back within seconds, and what wasn't saved is still named.
    await page.unroute("http://mock/api/**");
    await expect(away(page)).toHaveCount(0);
    await expect(notSaved(page)).toBeVisible();

    await tick(page, "Renew passport");
    await expect(notSaved(page)).toHaveText("Not saved: Book a haircut");
    await tick(page, "Book a haircut");
    await expect(notSaved(page)).toHaveCount(0);
    const done = api.tasks.filter((t) => t.status === "done").map((t) => t.id);
    expect(done).toEqual(expect.arrayContaining(["task-passport", "task-haircut"]));
  });

  test("the server refuses it: named until it's closed", async ({ page, open, api }) => {
    await open("glance");
    await expect(page.getByText("Renew passport")).toBeVisible();
    api.on("putTask", () => {
      throw new MockError(500, "internal");
    });
    await tick(page, "Book a haircut");
    await expect(notSaved(page)).toHaveText("Not saved: Book a haircut");
    await expect(away(page)).toHaveCount(0);
    await notSaved(page).getByRole("button", { name: "Close" }).click();
    await expect(notSaved(page)).toHaveCount(0);
  });

  test("a new task that isn't saved keeps what was typed", async ({ page, open }) => {
    await open("glance");
    await page.getByRole("button", { name: "Add a task" }).click();
    await page.route("http://mock/api/**", (route) => route.abort());
    const box = page.getByRole("textbox", { name: "New task" });
    await box.fill("Buy stamps");
    await box.press("Enter");
    await expect(notSaved(page)).toHaveText("Not saved: Buy stamps");
    await expect(box).toHaveValue("Buy stamps");
  });

  test("without anything loaded, it only says that Cairn is away", async ({ page, open }) => {
    await page.route("http://mock/api/**", (route) => route.abort());
    await open("glance");
    await expect(away(page)).toHaveText("Can't reach Cairn");
    await page.unroute("http://mock/api/**");
    await expect(page.getByText("Renew passport")).toBeVisible();
    await expect(away(page)).toHaveCount(0);
  });
});

// 11:00 AM, missed: "now" is 3:00 PM.
const missedMorning = {
  slot: "morning" as const,
  logical_date: "2026-12-14",
  at: "2026-12-14T16:00:00.000Z",
  expires_at: "2026-12-14T17:30:00.000Z",
};

test("the last check-in, when it was missed, can be answered", async ({ page, api, open }) => {
  await page.clock.install({ time: NOW });
  api.unanswered = missedMorning;
  await open("glance");
  const card = page.getByRole("region", { name: "Check-in" });
  await expect(card.getByRole("heading", { name: "How was the morning?" })).toBeVisible();
  await expect(card).toHaveScreenshot("missed-checkin.png");

  await card.getByRole("button", { name: "Good" }).click();
  await expect(card.getByText("11:00 AM check-in · Good")).toBeVisible();
  // The server hasn't heard yet and still lists it: the card stays for the basics, then goes for
  // good.
  await page.clock.runFor(31_000);
  await expect(card).toBeVisible();
  await card.getByRole("button", { name: "Done" }).click();
  await page.clock.runFor(1_000);
  await expect(card).toHaveCount(0);
  await page.clock.runFor(31_000);
  await expect(card).toHaveCount(0);
  const sent = (await tauriCalls(page)).filter((c) => c.cmd === "answer_checkin");
  expect(sent.map((c) => (c.args as { body: unknown }).body)).toMatchObject([
    { slot: "morning", logical_date: "2026-12-14", mood: 4 },
  ]);
});

test("a waiting check-in looks like the popup, and stays while the journal is open", async ({
  page,
  open,
}) => {
  await page.clock.install({ time: NOW });
  await open("glance", {
    checkin_context: {
      slot: {
        slot: "evening" as const,
        logical_date: "2026-12-14",
        at: "2026-12-14T20:00:00.000Z",
        expires_at: "2026-12-14T21:30:00.000Z",
      },
      answered: false,
      basics: [
        { id: "teeth", label: "Brush teeth", active: true, sort: 0 },
        { id: "outside", label: "Go outside", active: true, sort: 1 },
        { id: "stretch", label: "Stretch", active: true, sort: 2 },
      ],
      late_night_reasons: null,
      today: { logical_date: "2026-12-14", done_basic_ids: [] },
      game: null,
    },
  });
  const card = page.getByRole("region", { name: "Check-in" });
  await card.getByRole("button", { name: "Brush teeth" }).click();
  await page.mouse.move(0, 0);
  // Every face and chip shows on the card, ticked or not.
  await expect(card).toHaveScreenshot("waiting-checkin.png");

  await card.getByRole("button", { name: "Good" }).click();
  await card.getByRole("button", { name: "Talk about it" }).click();
  await page.mouse.move(0, 0);
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:journal-opened")));
  await page.clock.runFor(10 * 60_000);
  await expect(card.locator(".checkin")).not.toHaveAttribute("inert");
  await card.getByRole("button", { name: "Go outside" }).click();
  await expect(card.getByRole("button", { name: "Go outside" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

test("a missed check-in goes when it's answered elsewhere, or skipped", async ({
  page,
  api,
  open,
}) => {
  await page.clock.install({ time: NOW });
  api.unanswered = missedMorning;
  await open("glance");
  const card = page.getByRole("region", { name: "Check-in" });
  await expect(card).toBeVisible();
  // Answered on the phone.
  api.unanswered = null;
  await page.clock.runFor(31_000);
  await expect(card).toHaveCount(0);

  api.unanswered = missedMorning;
  await page.clock.runFor(31_000);
  await card.getByRole("button", { name: "Skip" }).click();
  await expect(card).toHaveCount(0);
});

test("a change on the phone shows at once, not at the next poll", async ({ page, open, api }) => {
  await open("glance");
  const passport = api.tasks.find((t) => t.title === "Renew passport");
  if (!passport) throw new Error("no such task");
  await expect(page.getByText("Renew passport")).toBeVisible();
  passport.title = "Renew passport online";
  await changedElsewhere(page);
  await expect(page.getByText("Renew passport online")).toBeVisible();
});
