import type { Locator, Page } from "@playwright/test";
import { copied, expect, ON_SERVERS_PC, pairedWith, settle, tauriCalls, test } from "./fixture.ts";
import { device, LOCAL, MockError, NOW, TAILNET, type MockApi } from "./mock-api.ts";

declare global {
  interface Window {
    /** Rows slid by useSlide, counted in the reorder test. */
    slides?: number;
  }
}

const pages = [
  "Day and check-ins",
  "Basics",
  "Breaks",
  "Games",
  "Calendar",
  "This PC",
  "Devices",
  "Server",
];

const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const boxOf = async (field: Locator) => (await field.boundingBox())!;
const openPage = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await nav(page).getByRole("button", { name }).click();
};
/** The late-night reasons' own page. */
const openReasons = async (page: Page) => {
  await openPage(page, "Day and check-ins");
  await page.getByRole("button", { name: "Late-night reasons" }).click();
  return page.getByRole("region", { name: "Late-night reasons" });
};
/** For a picture: nothing hovered, everything there. */
const still = async (page: Page) => {
  await page.mouse.move(0, 0);
  await settle(page);
};

/** What's been sent to change the settings, in order. */
const sent = (api: MockApi) =>
  api.requests.filter((r) => r.name === "patchSettings").map((r) => r.body);

for (const [i, name] of pages.entries()) {
  test(`Settings: ${name}`, async ({ page, open }) => {
    await open("", ON_SERVERS_PC);
    await openPage(page, name);
    await still(page);
    const item = nav(page).getByRole("button", { name });
    await expect(item).toHaveAttribute("aria-current", "page");
    await expect(nav(page).locator("[aria-current]")).toHaveCount(1);
    await expect(page).toHaveScreenshot(`settings-${i + 1}.png`, { fullPage: true });
  });
}

test("Settings at full screen: the pages at the left, one of them beside them", async ({
  page,
  open,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open();
  await page.getByRole("button", { name: "Settings" }).click();
  await still(page);
  await expect(page.getByRole("button", { name: "Settings" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(nav(page).getByRole("button")).toHaveText(pages);
  // Day and check-ins opens first; the other pages' groups aren't shown.
  await expect(page.getByRole("heading", { name: "Check-ins" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Basics" })).toBeHidden();
  const at = (await nav(page).boundingBox())!;
  const first = (await page.getByRole("heading", { name: "Day", exact: true }).boundingBox())!;
  expect(first.x).toBeGreaterThan(at.x + at.width);
  await expect(page).toHaveScreenshot("settings-wide.png", { fullPage: true });
});

test("the page icons stay in one place from page to page", async ({ page, open }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await open();
  const settings = page.getByRole("button", { name: "Settings" });
  const at = async () => {
    const box = (await settings.boundingBox())!;
    return [Math.round(box.x), Math.round(box.y)];
  };
  const plan = await at();
  await settings.click();
  await settle(page);
  expect(await at()).toEqual(plan);
  await page.getByRole("button", { name: "History" }).click();
  await settle(page);
  expect(await at()).toEqual(plan);
  await expect(page.getByRole("button", { name: "History" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

test("a new day end waits for the next boundary", async ({ page, open, api }) => {
  await open();
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Day ends at" }).click();
  await page.getByRole("option", { name: "7:00 AM" }).click();
  await expect(page.getByText("Starts Tue 7:00 AM. Days so far keep their dates.")).toBeVisible();
  expect(api.settings.day_boundary_hour).toBe(5);
  expect(api.settings.day_boundary_next?.hour).toBe(7);

  // Changing something else keeps it waiting; picking 5:00 again cancels it.
  await page.getByRole("switch", { name: "Evening" }).click();
  await expect.poll(() => api.settings.checkins_on.evening).toBe(false);
  expect(api.settings.day_boundary_next?.hour).toBe(7);
  await page.getByRole("button", { name: "Day ends at" }).click();
  await page.getByRole("option", { name: "5:00 AM" }).click();
  await expect(page.getByText(/^Starts /)).toBeHidden();
  expect(api.settings.day_boundary_next).toBeNull();
});

test("each check-in has its own switch and time, and only what changed is sent", async ({
  page,
  open,
  api,
}) => {
  await open();
  await openPage(page, "Day and check-ins");
  const evening = page.getByRole("switch", { name: "Evening" });
  const time = page.getByRole("combobox", { name: "Evening time" });
  await evening.click();
  await expect(evening).not.toBeChecked();
  // Its time stays in view, out of reach.
  await expect(time).toBeDisabled();
  await expect(time).toHaveValue("9:00 PM");
  await expect(page.getByRole("combobox", { name: "Morning time" })).toBeEnabled();
  await still(page);
  await expect(page.getByRole("region", { name: "Check-ins" })).toHaveScreenshot("checkin-off.png");
  // Its name switches it too.
  await page.getByText("Evening", { exact: true }).click();
  await time.click();
  await page.getByRole("option", { name: "9:30 PM" }).click();
  await expect(time).toHaveValue("9:30 PM");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect
    .poll(() => sent(api))
    .toEqual([
      { checkins_on: { evening: false } },
      { checkins_on: { evening: true } },
      { checkin_times: { evening: "21:30" } },
    ]);
  expect(api.settings.checkin_times).toMatchObject({ morning: "11:00", evening: "21:30" });
});

test("a change that can't be saved goes back, and the others stay", async ({ page, open, api }) => {
  await open();
  await openPage(page, "Day and check-ins");
  const save = api.handler("patchSettings");
  api.on("patchSettings", (request) => {
    const { checkins_on } = request.body as { checkins_on: object };
    if ("morning" in checkins_on) throw new MockError(500, "internal");
    return save(request);
  });
  await page.getByRole("switch", { name: "Morning" }).click();
  await page.getByRole("switch", { name: "Late night" }).click();
  await expect(page.getByRole("switch", { name: "Late night" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Morning" })).toBeChecked();
  await expect.poll(() => sent(api)).toHaveLength(2);
  expect(api.settings.checkins_on).toMatchObject({ morning: true, late_night: false });
});

test("fields down a page line up, and a longer time zone gets more room, up to a limit", async ({
  page,
  open,
  api,
}) => {
  await open();
  await openPage(page, "Day and check-ins");
  const zone = page.getByRole("combobox", { name: "Time zone" });
  const day = await boxOf(page.getByRole("button", { name: "Day ends at" }));
  expect(day).toMatchObject({ width: 104, height: 36 });
  for (const field of [
    zone,
    page.getByRole("button", { name: "Later hides it for" }),
    page.getByRole("button", { name: "It comes back" }),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another is quick enough
    expect(await boxOf(field)).toMatchObject({ x: day.x, width: 104, height: 36 });
  }
  const morning = await boxOf(page.getByRole("combobox", { name: "Morning time" }));
  const evening = await boxOf(page.getByRole("combobox", { name: "Evening time" }));
  expect([evening.x, evening.width]).toEqual([morning.x, 104]);

  api.settings = { ...api.settings, timezone: "America/North_Dakota/New_Salem" };
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
  await expect(zone).toHaveValue(/^New Salem/);
  const wide = await boxOf(zone);
  expect(wide.width).toBeGreaterThan(104);
  expect(wide.width).toBeLessThanOrEqual(200);
  expect(wide.x + wide.width).toBe(day.x + day.width);
});

test("showing today on first use of the PC: what it does goes away with it", async ({
  page,
  open,
}) => {
  await open();
  await openPage(page, "Day and check-ins");
  await page.getByRole("button", { name: "Later hides it for" }).click();
  await page.getByRole("option", { name: "1 hour" }).click();
  await page.getByRole("button", { name: "It comes back" }).click();
  await page.getByRole("option", { name: "Once" }).click();
  await page.getByRole("switch", { name: "Show today on first use of the PC" }).click();
  await expect(page.getByText("Later hides it for")).toBeHidden();
  await expect(page.getByText("It comes back")).toBeHidden();
  const saved = (await tauriCalls(page)).filter((c) => c.cmd === "set_day_start_prefs");
  expect(saved.map((c) => c.args)).toEqual([
    { prefs: { enabled: true, later_minutes: 60, repeats: 2 } },
    { prefs: { enabled: true, later_minutes: 60, repeats: 1 } },
    { prefs: { enabled: false, later_minutes: 60, repeats: 1 } },
  ]);
});

test("break reminders: off, how long stays in view", async ({ page, open }) => {
  await open();
  await openPage(page, "Breaks");
  const after = page.getByRole("button", { name: "Time at the desk" });
  await after.click();
  await page.getByRole("option", { name: "75 min" }).click();
  await page.getByRole("switch", { name: "Remind me to stand up" }).click();
  await expect(after).toBeDisabled();
  await expect(after).toHaveText("75 min");
  const saved = (await tauriCalls(page)).filter((c) => c.cmd === "set_activity_prefs");
  expect(saved.map((c) => c.args)).toEqual([
    { prefs: { breaks: true, minutes: 75 } },
    { prefs: { breaks: false, minutes: 75 } },
  ]);
});

test("without the server, there's still what this PC keeps", async ({ page, open }) => {
  await open("", ON_SERVERS_PC);
  await page.route(`${LOCAL}/api/settings`, (route) => route.abort());
  await openPage(page, "Day and check-ins");
  await expect(page.getByText(/^Couldn't load: /)).toBeVisible();
  await expect(
    page.getByRole("switch", { name: "Show today on first use of the PC" }),
  ).toBeChecked();
  await expect(page.getByRole("region", { name: "Check-ins" })).toHaveCount(0);
});

test("settings follow a change made on another device", async ({ page, open, api }) => {
  await open();
  await openPage(page, "Day and check-ins");
  await expect(page.getByRole("switch", { name: "Morning" })).toBeChecked();
  api.settings = {
    ...api.settings,
    checkins_on: { ...api.settings.checkins_on, morning: false },
  };
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
  await expect(page.getByRole("switch", { name: "Morning" })).not.toBeChecked();
});

test("the time zone: found by its city or its name, and this PC's when it's another", async ({
  page,
  open,
  api,
}) => {
  await open();
  await openPage(page, "Day and check-ins");
  const zone = page.getByRole("combobox", { name: "Time zone" });
  const listed = page.getByRole("option");
  await expect(zone).toHaveValue("New York");
  await expect(page.getByText(/^This PC's time zone/)).toBeHidden();

  // Opened, it shows the current one among the rest.
  await zone.click();
  await expect(page.getByRole("option", { name: "New York" })).toBeInViewport();
  await zone.fill("central time");
  await expect(listed.first()).toHaveText("Beulah, North DakotaCentral Time");
  await expect(page.getByRole("option", { name: "Chicago" })).toBeInViewport();
  await settle(page);
  await expect(page).toHaveScreenshot("time-zone.png");
  await zone.fill("kolk");
  await expect(listed).toHaveText(["KolkataIndia Standard Time"]);
  await zone.fill("nowhere");
  await expect(page.getByText("No match")).toBeVisible();

  // Left as it was, nothing changes.
  await page.keyboard.press("Escape");
  await expect(zone).toHaveValue("New York");
  expect(sent(api)).toEqual([]);

  await zone.fill("los");
  await expect(listed).toHaveText(["Los AngelesPacific Time"]);
  await page.keyboard.press("Enter");
  await expect(zone).toHaveValue("Los Angeles");
  await expect(page.getByText("This PC's time zone is New York.")).toBeVisible();
  await still(page);
  await expect(page.getByRole("region", { name: "Day" })).toHaveScreenshot("time-zone-away.png");
  await page.getByRole("button", { name: "Use New York" }).click();
  await expect(zone).toHaveValue("New York");
  await expect(page.getByText(/^This PC's time zone/)).toBeHidden();
  await expect
    .poll(() => sent(api))
    .toEqual([{ timezone: "America/Los_Angeles" }, { timezone: "America/New_York" }]);
});

test("calendars: which show, and which Hide work hides", async ({ page, open, api }) => {
  await open();
  await openPage(page, "Calendar");
  const row = (name: string) => page.getByRole("listitem").filter({ hasText: name });
  await expect(row("Family").getByRole("button", { name: "Work" })).toBeHidden();
  await row("Family").getByRole("checkbox").click();
  await expect(row("Family").getByRole("button", { name: "Work" })).toBeVisible();
  await row("Personal").getByRole("button", { name: "Work" }).click();
  await expect(row("Personal").getByRole("button", { name: "Work" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect
    .poll(() => api.calendars.map((c) => [c.name, c.selected, c.work]))
    .toEqual([
      ["Personal", true, true],
      ["Family", true, false],
      ["Work", true, true],
    ]);

  await page.getByRole("button", { name: "Back" }).click();
  const calendar = page.getByRole("region", { name: "Calendar" });
  await expect(calendar.getByText("Standup").first()).toBeVisible();
  await calendar.getByRole("button", { name: "Hide work" }).click();
  await expect(calendar.getByText("Standup")).toHaveCount(0);
});

test("a game's details, and Remove", async ({ page, open, api }) => {
  await open();
  await openPage(page, "Games");
  const game = page.getByRole("listitem").filter({ hasText: "Valheim" });
  await game.getByRole("button", { name: "Edit" }).click();
  await page.mouse.move(0, 0);
  await expect(game).toHaveScreenshot("game-details.png");
  await game.getByRole("switch", { name: /^Ask “Worth it\?”/ }).click();
  await expect(game).not.toContainText("asks “Worth it?”");
  await expect(game).not.toContainText("break reminders wait");
  await game.getByRole("switch", { name: "Break reminders while playing" }).click();
  await expect(game).toContainText("break reminders wait");

  await game.getByRole("button", { name: "Remove" }).click();
  await expect(game).toHaveCount(0);
  expect(api.requests.filter((r) => r.name === "putGame").map((r) => r.body)).toMatchObject([
    { name: "Valheim", watched: false, breaks_during: true, active: true },
    { name: "Valheim", watched: false, breaks_during: false, active: true },
    { name: "Valheim", watched: false, breaks_during: false, active: false },
  ]);

  // Adding is the list's last row, and turns into the search.
  await page.getByRole("button", { name: "Add a game" }).click();
  await expect(page.getByRole("combobox", { name: "Add a game" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Add a game" })).toBeVisible();
});

test("late-night reasons: a page of their own, and back", async ({ page, open }) => {
  await open();
  await openPage(page, "Day and check-ins");
  const row = page.getByRole("button", { name: "Late-night reasons" });
  await expect(row).toHaveAccessibleDescription("Gaming, Scrolling, Work, Can't sleep, Other");
  await row.click();
  await still(page);
  await expect(page.getByRole("heading", { name: "Late-night reasons" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Check-ins" })).toBeHidden();
  // Still one of Day and check-ins' pages.
  const parent = nav(page).getByRole("button", { name: "Day and check-ins" });
  await expect(parent).toHaveAttribute("aria-current", "page");
  await expect(page).toHaveScreenshot("late-night-reasons.png", { fullPage: true });

  // From the keyboard: the way back has the focus, and then the row it came from.
  await expect(page.getByRole("button", { name: "Back to Day and check-ins" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(row).toBeFocused();
  await expect(page.getByRole("heading", { name: "Check-ins" })).toBeVisible();

  // The list at the left leads back too.
  await row.click();
  await expect(row).toBeHidden();
  await parent.click();
  await expect(row).toBeVisible();
});

test("late-night reasons: drag one to move it, or Alt+Up / Alt+Down", async ({
  page,
  open,
  api,
}) => {
  await open();
  const section = await openReasons(page);
  const row = (name: string) => section.getByRole("listitem").filter({ hasText: name });

  // "Can't sleep" dragged by its grip onto the first row: it goes first, the rest move down.
  await row("Can't sleep").locator(".reorder-grip").dragTo(row("Gaming"));
  await expect
    .poll(() => api.settings.late_night_reasons)
    .toEqual(["Can't sleep", "Gaming", "Scrolling", "Work", "Other"]);
  await expect(section.getByRole("listitem")).toHaveText([
    /^Can't sleep/,
    /^Gaming/,
    /^Scrolling/,
    /^Work/,
    /^Other/,
  ]);

  // From the keyboard, with focus in the row. The rows slide to their new places (motion is
  // reduced in these tests; turned back on here to see it).
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    // oxlint-disable-next-line typescript/unbound-method -- called with apply on the element below
    const animate = Element.prototype.animate;
    window.slides = 0;
    Element.prototype.animate = function (...args) {
      window.slides = (window.slides ?? 0) + 1;
      return animate.apply(this, args);
    };
  });
  await row("Scrolling").getByRole("button", { name: "Scrolling" }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect
    .poll(() => api.settings.late_night_reasons)
    .toEqual(["Can't sleep", "Scrolling", "Gaming", "Work", "Other"]);
  // The two rows that swapped places, and no others.
  await expect.poll(() => page.evaluate(() => window.slides)).toBe(2);
  // The first row can't go higher.
  await row("Can't sleep").getByRole("button", { name: "Can't sleep" }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowDown");
  await expect
    .poll(() => api.settings.late_night_reasons)
    .toEqual(["Scrolling", "Can't sleep", "Gaming", "Work", "Other"]);
});

test("basics: a switch for each, and one that's off keeps its place", async ({
  page,
  open,
  api,
}) => {
  await open();
  await openPage(page, "Basics");
  const rows = page.getByRole("list", { name: "Basics" }).getByRole("listitem");
  const meds = page.getByRole("switch", { name: "Take meds" });
  await expect(meds).toBeChecked();
  await meds.click();
  await expect(meds).not.toBeChecked();
  await expect(rows).toHaveText(["Brush teeth", "Take meds", "Go outside", "Drink water"]);
  await expect
    .poll(() => api.savedBasics.filter((b) => !b.active).map((b) => b.label))
    .toEqual(["Take meds"]);
  await still(page);
  await expect(page.getByRole("region", { name: "Basics" })).toHaveScreenshot("basic-off.png");
  await meds.click();
  await expect(meds).toBeChecked();

  // Added at the end, by Enter or Add, which is only there with something to add.
  const add = page.getByRole("textbox", { name: "New basic" });
  await expect(page.getByRole("button", { name: "Add", exact: true })).toBeHidden();
  await add.fill("Stretch");
  await add.press("Enter");
  await expect(add).toHaveValue("");
  await add.fill("Read");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(rows).toHaveText([
    "Brush teeth",
    "Take meds",
    "Go outside",
    "Drink water",
    "Stretch",
    "Read",
  ]);

  await page.getByRole("button", { name: "Rename: Read" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill("Read a book");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => api.savedBasics.map((b) => [b.label, b.active]))
    .toEqual([
      ["Brush teeth", true],
      ["Take meds", true],
      ["Go outside", true],
      ["Drink water", true],
      ["Stretch", true],
      ["Read a book", true],
    ]);
});

test("basics: drag one, on or off and from anywhere but its controls, to change their order", async ({
  page,
  open,
  api,
}) => {
  api.savedBasics = api.savedBasics.map((b) =>
    b.label === "Take meds" ? { ...b, active: false } : b,
  );
  await open();
  await openPage(page, "Basics");
  const basics = page.getByRole("list", { name: "Basics" });
  const row = (name: string) => basics.getByRole("listitem").filter({ hasText: name });
  const order = () => api.savedBasics.toSorted((a, b) => a.sort - b.sort).map((b) => b.label);

  // Grabbed in the empty space after its name.
  const water = row("Drink water");
  const box = (await water.locator(".inline-name").boundingBox())!;
  await water.dragTo(row("Brush teeth"), {
    sourcePosition: { x: box.x - (await water.boundingBox())!.x + box.width + 40, y: 10 },
  });
  await expect.poll(order).toEqual(["Drink water", "Brush teeth", "Take meds", "Go outside"]);

  await row("Take meds").getByRole("button", { name: "Take meds" }).focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect.poll(order).toEqual(["Drink water", "Take meds", "Brush teeth", "Go outside"]);
  await expect(basics.getByRole("listitem")).toHaveText([
    "Drink water",
    "Take meds",
    "Brush teeth",
    "Go outside",
  ]);
  await expect(page.getByRole("switch", { name: "Take meds" })).not.toBeChecked();
  // Every one, not only those that are on.
  const orders = api.requests.filter((r) => r.name === "orderBasics");
  expect(orders.at(-1)?.body).toEqual({
    ids: ["basic-water-001", "basic-meds-0001", "basic-teeth-am", "basic-outside01"],
  });
});

test("late-night reasons: add, and delete from a row's trash icon", async ({ page, open, api }) => {
  await open();
  const section = await openReasons(page);
  await section.getByRole("textbox", { name: "New reason" }).fill("Reading");
  await section.getByRole("button", { name: "Add" }).click();
  await expect.poll(() => api.settings.late_night_reasons.at(-1)).toBe("Reading");

  const other = section.getByRole("listitem").filter({ hasText: "Other" });
  await other.hover();
  await other.getByRole("button", { name: "Delete" }).click();
  await expect(other).toBeHidden();
  await expect
    .poll(() => api.settings.late_night_reasons)
    .toEqual(["Gaming", "Scrolling", "Work", "Can't sleep", "Reading"]);
});

test("devices: remove one, after asking", async ({ page, open, api }) => {
  await open();
  await openPage(page, "Devices");
  const list = page.getByRole("list", { name: "Devices" });
  const row = (name: string) => list.getByRole("listitem").filter({ hasText: name });
  // This PC first, with nothing to remove it by: that's Disconnect, under This PC.
  await expect(list.getByRole("listitem")).toHaveText([
    "PCThis PC",
    "PhoneSeen 12 min agoRemove",
    "LaptopSeen 3 days agoRemove",
  ]);

  await row("Phone").getByRole("button", { name: "Remove" }).click();
  await expect(row("Phone")).toContainText("Sign it out and remove it?");
  await still(page);
  await expect(page.getByRole("region", { name: "Devices" })).toHaveScreenshot("device-remove.png");
  await row("Phone").getByRole("button", { name: "No" }).click();
  await row("Phone").getByRole("button", { name: "Remove" }).click();
  await row("Phone").getByRole("button", { name: "Yes" }).click();
  await expect(row("Phone")).toBeHidden();
  await expect.poll(() => api.devices.map((d) => d.name)).toEqual(["PC", "Laptop"]);

  // One that can't be removed comes back.
  api.on("deleteDevice", () => {
    throw new MockError(500, "internal");
  });
  await row("Laptop").getByRole("button", { name: "Remove" }).click();
  await row("Laptop").getByRole("button", { name: "Yes" }).click();
  await expect(page.getByText(/^Couldn't remove it: /)).toBeVisible();
  await expect(row("Laptop")).toBeVisible();
});

test("add a device: a code to type there, until it's used", async ({ page, open, api }) => {
  await open("", pairedWith(TAILNET));
  await openPage(page, "Devices");
  await page.getByRole("button", { name: "Add a device" }).click();
  const add = page.getByRole("region", { name: "Add a device" });
  await expect(add).toContainText("pc-name.tailnet.ts.net");
  await expect(add).toContainText("K7QM-4XRT");
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot("add-device.png", { fullPage: true });
  // Not as a secret: they may go to the phone through the clipboard.
  await add.getByRole("button", { name: "Copy the server's address" }).click();
  await add.getByRole("button", { name: "Copy the pairing code" }).click();
  await expect(add.getByRole("button", { name: "Copied" })).toHaveCount(2);
  expect(await copied(page, "copy_text")).toEqual(["pc-name.tailnet.ts.net", "K7QM-4XRT"]);
  // Tailscale is set up on the server's own PC.
  await expect(page.getByRole("region", { name: "Away from home" })).toHaveCount(0);

  api.devices = [device("phone-0002", "New phone", "phone", 0), ...api.devices];
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
  await expect(add).toBeHidden();
  await expect(page.getByRole("listitem").filter({ hasText: "New phone" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Add a device" })).toBeVisible();
});

test("add a device on the server's own PC: a phone scans a code", async ({ page, open, api }) => {
  await open("", ON_SERVERS_PC);
  await openPage(page, "Devices");
  const asked = (name: string) => api.requests.filter((r) => r.name === name).length;
  expect(asked("createPhoneLink")).toBe(0);
  await page.getByRole("button", { name: "Add a device" }).click();
  const add = page.getByRole("region", { name: "Add a device" });
  await expect(add).toContainText("Waiting for the phone");
  await expect(add.getByRole("img")).toHaveAccessibleName("Code to scan with the phone's camera");
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot("add-phone.png", { fullPage: true });

  api.connectPhone("New phone");
  await expect(add).toContainText("ConnectedNew phone");
  // In the list as well.
  const list = page.getByRole("list", { name: "Devices" });
  await expect(list.getByRole("listitem").filter({ hasText: "New phone" })).toBeVisible();
  await expect(add.getByRole("img")).toHaveCount(0);
  await expect(add.getByRole("button")).toHaveText(["Done"]);
  await add.getByRole("button", { name: "Done" }).click();
  await expect(add).toBeHidden();
  await expect(page.getByRole("button", { name: "Add a device" })).toBeVisible();
  expect(asked("createPhoneLink")).toBe(1);
  expect(asked("createPairingCode")).toBe(0);
});

test("add a device to a server from before 1.6: a code to type instead, until its time is up", async ({
  page,
  open,
  api,
}) => {
  const works = api.handler("createPairingCode");
  api.on("createPairingCode", () => {
    throw new MockError(500, "internal");
  });
  await open("", ON_SERVERS_PC);
  await openPage(page, "Devices");
  await page.getByRole("button", { name: "Add a device" }).click();
  const add = page.getByRole("region", { name: "Add a device" });
  const type = add.getByRole("button", { name: "Type a code instead" });
  await type.click();
  await expect(add).toContainText("Couldn't make a code");
  await expect(add.getByRole("img")).toBeVisible();

  api.on("createPairingCode", (request) => ({
    ...(works(request) as object),
    expires_at: new Date(NOW.getTime() + 1500).toISOString(),
  }));
  await type.click();
  await expect(add).toContainText("K7QM-4XRT");
  // This PC's own address wouldn't work there.
  await expect(add).toContainText("Its Tailscale address");
  await expect(add.getByRole("img")).toHaveCount(0);
  await expect(add).toBeHidden();
  await expect(page.getByRole("button", { name: "Add a device" })).toBeVisible();
});

test("syncing away from home, set up after a phone was connected", async ({ page, open, api }) => {
  // Another server on this PC has the usual address already.
  await open("", {
    ...ON_SERVERS_PC,
    tailscale: { installed: true, address: null, https_port: 8443 },
  });
  await openPage(page, "Devices");
  const away = page.getByRole("region", { name: "Away from home" });
  await expect(away).toContainText("Without it, phones only sync at home.");
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot("away-off.png", { fullPage: true });
  await away.getByRole("button", { name: "Set up" }).click();
  await expect(away.locator("code")).toHaveText("tailscale serve --bg --https=8443 4181");
  await settle(page);
  await expect(page).toHaveScreenshot("away-steps.png", { fullPage: true });
  // The smallest window.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 760, height: 520 });
  const copy = away.getByRole("button", { name: "Copy" });
  await copy.scrollIntoViewIfNeeded();
  await expect(copy).toBeInViewport({ ratio: 1 });
  expect(await away.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.setViewportSize(size);

  await page.evaluate((address) => {
    window.cairnTauri!.overrides.tailscale = { installed: true, address, https_port: 8443 };
  }, TAILNET);
  await expect(away).toContainText("Phones also sync away from home");
  expect(api.tailscale).toBe(TAILNET);
  await settle(page);
  await expect(page).toHaveScreenshot("away-on.png", { fullPage: true });

  // Now there's an address to type, too.
  await page.getByRole("button", { name: "Add a device" }).click();
  await page.getByRole("button", { name: "Type a code instead" }).click();
  await expect(page.getByRole("region", { name: "Add a device" })).toContainText(
    "pc-name.tailnet.ts.net",
  );

  const works = api.handler("setTailscale");
  api.on("setTailscale", () => {
    throw new MockError(500, "internal");
  });
  await away.getByRole("button", { name: "Turn off" }).click();
  await expect(away).toContainText("Couldn't turn it off");
  api.on("setTailscale", works);
  await away.getByRole("button", { name: "Turn off" }).click();
  await expect(away.getByRole("button", { name: "Set up" })).toBeVisible();
  // Tailscale still has it, but it was turned off here.
  await page.waitForTimeout(2500);
  expect(api.tailscale).toBeNull();
});

test("the PC has another name in Tailscale", async ({ page, open, api }) => {
  api.tailscale = "https://old-name.tailnet.ts.net";
  await open("", {
    ...ON_SERVERS_PC,
    tailscale: { installed: true, address: TAILNET, https_port: 443 },
  });
  await openPage(page, "Devices");
  await expect.poll(() => api.tailscale).toBe(TAILNET);
});

test("add a device to a server from before 1.6: no code to type without Tailscale", async ({
  page,
  open,
  api,
}) => {
  api.status = { ...api.status, leaves: api.status.leaves.filter((l) => l.id !== "tailscale") };
  await open("", ON_SERVERS_PC);
  await openPage(page, "Devices");
  await page.getByRole("button", { name: "Add a device" }).click();
  const add = page.getByRole("region", { name: "Add a device" });
  await expect(add).toContainText("Waiting for the phone");
  await expect(add.getByRole("button")).toHaveCount(0);
});

test.describe("in the smallest window", () => {
  test.use({ viewport: { width: 760, height: 520 } });

  for (const [name, picture] of [
    ["Day and check-ins", "small-day.png"],
    ["Server", "small-server.png"],
  ] as const) {
    test(`Settings: ${name}`, async ({ page, open }) => {
      await open("", ON_SERVERS_PC);
      await openPage(page, name);
      await still(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
      await expect(page).toHaveScreenshot(picture, { fullPage: true });
    });
  }

  test("the steps for a phone go under its code", async ({ page, open }) => {
    await open("", ON_SERVERS_PC);
    await openPage(page, "Devices");
    await page.getByRole("button", { name: "Add a device" }).click();
    const add = page.getByRole("region", { name: "Add a device" });
    await expect(add).toContainText("Waiting for the phone");
    await page.mouse.move(0, 0);
    await expect(add).toHaveScreenshot("add-phone-small.png");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
  });
});
