// A new server's first questions (M18), in the main window until they're answered.
import type { Locator, Page } from "@playwright/test";
import { encode } from "uqr";
import {
  copied,
  expect,
  failWith,
  ON_SERVERS_PC,
  sameKey,
  settle,
  tauriCalls,
  test as base,
} from "./fixture.ts";
import { device, LOCAL, MockError, NOW, PHONE_URL, TAILNET, type MockApi } from "./mock-api.ts";

/** On the server's own PC, where the installer opens it. */
const test = base.extend({
  open: async ({ open }, use) => {
    await use((hash, overrides) => open(hash, { ...ON_SERVERS_PC, ...overrides }));
  },
});

test.use({ viewport: { width: 1120, height: 760 } });

const next = (page: Page) => page.getByRole("button", { name: "Next" }).click();
const title = (page: Page, name: string) => page.getByRole("heading", { name, level: 1 });
const field = (page: Page, name: string) => page.getByRole("combobox", { name });
const basic = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const plan = (page: Page) => page.getByRole("region", { name: "Calendar" });
const sent = (api: MockApi) => api.requests.filter((r) => r.name === "setUp").map((r) => r.body);
const backupsSent = (api: MockApi) =>
  api.requests.filter((r) => r.name === "setBackups").map((r) => r.body);
const recoveryKey = (page: Page) => page.locator(".recovery-key");
/** The one for the phone's camera. */
const phoneCode = (page: Page) =>
  page.getByRole("img", { name: "Code to scan with the phone's camera" });
const linksAsked = (api: MockApi) =>
  api.requests.filter((r) => r.name === "createPhoneLink").length;
/** Backups' Next. */
const save = (page: Page) => page.getByRole("button", { name: "Next" });

/** What Windows says about the network from now on. */
const networkIs = (page: Page, state: "private" | "public" | "none") =>
  page.evaluate((s) => {
    window.cairnTauri!.overrides.phone_network = { state: s };
  }, state);
const networkAsked = async (page: Page) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "phone_network").length;

/** Whether the window can be seen, as the browser says it. */
const seen = (page: Page, visible: boolean) =>
  page.evaluate((v) => {
    Object.defineProperty(document, "hidden", { value: !v, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);

/** Can be scrolled to, and then shows whole. */
async function inView(what: Locator): Promise<void> {
  await what.scrollIntoViewIfNeeded();
  await expect(what).toBeInViewport({ ratio: 1 });
}

/** Past the page that only shows the shortcuts. */
async function pastShortcuts(page: Page): Promise<void> {
  await expect(title(page, "Shortcuts")).toBeFocused();
  await next(page);
}

/** On to Backups, and past them and the phone to the plan. */
async function finish(page: Page): Promise<void> {
  await next(page);
  await pastShortcuts(page);
  await expect(title(page, "Backups")).toBeFocused();
  await page.getByRole("button", { name: "Set up later" }).click();
  await leavePhone(page);
}

async function leavePhone(page: Page): Promise<void> {
  await expect(title(page, "Your phone")).toBeFocused();
  await page.getByRole("button", { name: "Later" }).click();
  await expect(plan(page)).toBeVisible();
}

/** Leaves the page about breaks without them. */
const skip = (page: Page) => page.getByRole("button", { name: "Skip" }).click();
const breaksSaved = async (page: Page) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "set_activity_prefs").map((c) => c.args);

/** To the page about breaks. */
async function toBreaks(page: Page): Promise<void> {
  await next(page);
  await next(page);
  await expect(title(page, "Breaks")).toBeFocused();
}

/** To Basics with everything as it starts. */
async function toBasics(page: Page): Promise<void> {
  await toBreaks(page);
  await skip(page);
  await expect(title(page, "Basics")).toBeVisible();
}

async function toGoogle(page: Page): Promise<void> {
  await toBasics(page);
  await next(page);
  await expect(title(page, "Google Calendar")).toBeFocused();
  await settle(page);
}

/** To the page about voice, without a calendar. */
async function toJournal(page: Page): Promise<void> {
  await toGoogle(page);
  await page.getByRole("button", { name: "Later" }).click();
  await expect(title(page, "Journal")).toBeFocused();
  await settle(page);
}

test("the first questions are saved once, then backups are set up", async ({ page, open, api }) => {
  api.newServer();
  await sameKey(page);
  await open();
  await expect(title(page, "Your usual day")).toBeFocused();
  await expect(page.getByRole("img", { name: "Page 1 of 7" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
  await expect(page).toHaveScreenshot("setup-day.png");

  await next(page);
  await expect(title(page, "Check-ins")).toBeFocused();
  await expect(page).toHaveScreenshot("setup-checkins.png");

  await next(page);
  await expect(title(page, "Breaks")).toBeFocused();
  await expect(page).toHaveScreenshot("setup-breaks.png");

  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(title(page, "Basics")).toBeFocused();
  await basic(page, "Go outside").click();
  await basic(page, "Brush teeth").click();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-basics.png");
  expect(sent(api)).toEqual([]);

  await next(page);
  await expect(title(page, "Shortcuts")).toBeFocused();
  // In the list's order, not the order they were clicked in.
  expect(sent(api)).toEqual([
    {
      timezone: "America/New_York",
      day_boundary_hour: 3,
      checkin_times: {
        morning: "09:00",
        afternoon: "15:30",
        evening: "22:30",
        late_night: "02:00",
      },
      checkins_on: { morning: true, afternoon: true, evening: true, late_night: false },
      basics: [
        { id: expect.stringMatching(/^[\w-]{36}$/), label: "Brush teeth" },
        { id: expect.stringMatching(/^[\w-]{36}$/), label: "Go outside" },
      ],
    },
  ]);
  const calls = (await tauriCalls(page)).map((c) => c.cmd);
  expect(calls).toContain("schedule_changed");
  expect(calls).toContain("emit:data-changed");
  // The server is set up now, but the pages aren't over.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await settle(page);

  await expect(
    page.getByRole("button", { name: "Capture shortcut, Ctrl+Alt+Space" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Skip" })).toHaveCount(0);
  // Without scrolling.
  expect(
    await page.locator(".setup-scroll").evaluate((el) => el.scrollHeight - el.clientHeight),
  ).toBe(0);
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-shortcuts.png");
  // The README's pictures.
  await expect(page.locator(".setup-window.is-capture")).toHaveScreenshot("shortcut-capture.png");
  await expect(page.locator(".setup-window.is-glance")).toHaveScreenshot("shortcut-glance.png");
  await next(page);

  await expect(page.getByText("D:\\Cairn backup")).toBeVisible();
  await expect(save(page)).toBeDisabled();
  await page.getByRole("checkbox", { name: "I saved the key" }).click();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-backups.png");
  const shown = await recoveryKey(page).textContent();
  expect(linksAsked(api)).toBe(0);
  await save(page).click();

  await expect(title(page, "Your phone")).toBeFocused();
  await expect(page.getByRole("img", { name: "Page 7 of 7" })).toBeVisible();
  await expect(page.getByText("Waiting for the phone")).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-phone.png");
  api.connectPhone("Pixel 9");
  await expect(page.getByText("Connected")).toBeVisible();
  await expect(page.getByText("Pixel 9")).toBeVisible();
  await expect(phoneCode(page)).toHaveCount(0);
  await expect(page).toHaveScreenshot("setup-phone-connected.png");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(plan(page)).toBeVisible();
  expect(linksAsked(api)).toBe(1);
  expect(sent(api)).toHaveLength(1);
  expect(backupsSent(api)).toEqual([{ folder: "D:\\Cairn backup", key: shown }]);
  const prepared = (await tauriCalls(page)).filter((c) => c.cmd === "prepare_backup_folder");
  expect(prepared.map((c) => c.args)).toEqual([{ path: "D:\\Cairn backup" }]);
});

test("the times follow the usual day, and each can be changed", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await expect(page.getByText("Your day ends at 3:00 AM.")).toBeVisible();

  // Anywhere on the row opens it.
  await page.getByText("Wake up").click();
  await page.getByRole("option", { name: "7:00 AM", exact: true }).click();
  await field(page, "Go to bed").fill("2:15 am");
  await page.keyboard.press("Enter");
  await expect(field(page, "Go to bed")).toHaveValue("2:15 AM");
  await expect(page.getByText("Your day ends at 5:00 AM.")).toBeVisible();

  await expect(page.getByText("From this PC")).toBeVisible();
  await page.getByText("Time zone").click();
  await field(page, "Time zone").fill("chicago");
  await expect(page.getByRole("option")).toHaveText(["ChicagoCentral Time"]);
  await page.keyboard.press("Enter");
  await expect(field(page, "Time zone")).toHaveValue("Chicago");
  await expect(page.getByText("From this PC")).toBeHidden();

  await next(page);
  await expect(field(page, "Morning time")).toHaveValue("8:00 AM");
  await expect(field(page, "Afternoon time")).toHaveValue("4:00 PM");
  await expect(field(page, "Evening time")).toHaveValue("12:15 AM");
  await expect(field(page, "Late night time")).toHaveCount(0);

  await page.getByRole("switch", { name: "Late night" }).click();
  await expect(field(page, "Late night time")).toHaveValue("3:45 AM");
  await field(page, "Evening time").fill("23:00");
  await page.keyboard.press("Enter");
  await page.getByRole("switch", { name: "Afternoon" }).click();
  await expect(field(page, "Afternoon time")).toHaveCount(0);

  await next(page);
  await skip(page);
  await finish(page);
  expect(sent(api)).toEqual([
    {
      timezone: "America/Chicago",
      day_boundary_hour: 5,
      checkin_times: {
        morning: "08:00",
        afternoon: "16:00",
        evening: "23:00",
        late_night: "03:45",
      },
      checkins_on: { morning: true, afternoon: false, evening: true, late_night: true },
      basics: [],
    },
  ]);
});

test("the picture is the first check-in that's on, only to look at", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open();
  await next(page);
  const picture = page.locator(".setup-popup");
  await expect(picture).toContainText("9:00 AM check-in");
  await expect(picture).toContainText("How's the morning?");
  // Hidden from screen readers, and not to be clicked.
  await expect(page.getByRole("group", { name: "Mood" })).toHaveCount(0);
  await picture.getByText("Skip").click({ force: true });
  await picture.locator(".face").first().click({ force: true });
  expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("answer_checkin");

  await field(page, "Morning time").fill("10");
  await page.keyboard.press("Enter");
  await expect(picture).toContainText("10:00 AM check-in");

  await page.getByRole("switch", { name: "Morning" }).click();
  await expect(picture).toContainText("3:30 PM check-in");
  await expect(picture).toContainText("How's the afternoon?");

  await page.getByRole("switch", { name: "Afternoon" }).click();
  await page.getByRole("switch", { name: "Evening" }).click();
  await page.getByRole("switch", { name: "Late night" }).click();
  await expect(picture).toContainText("Do you actually want to be up?");
  // It asks Yes or No, so there's no face to click.
  await expect(page.getByText("Click a face to answer.")).toBeHidden();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-late-night.png");
});

test("Start Cairn with Windows is saved as it's switched", async ({ page, open, api }) => {
  api.newServer();
  await open("", { get_autostart: false });
  await next(page);
  const start = page.getByRole("switch", { name: "Start Cairn with Windows" });
  await expect(start).not.toBeChecked();
  await start.click();
  await expect(start).toBeChecked();
  // The words beside it are part of it.
  await page.getByText("Check-ins on this PC need it running.").click();
  await expect(start).not.toBeChecked();
  const saved = (await tauriCalls(page)).filter((c) => c.cmd === "set_autostart");
  expect(saved.map((c) => c.args)).toEqual([{ enabled: true }, { enabled: false }]);
});

test("breaks: the reminder as it will be, turned on with the rest", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await toBreaks(page);
  const picture = page.locator(".setup-popup");
  await expect(picture).toContainText("50 min at the desk.");
  // Hidden from screen readers, and not to be clicked.
  await expect(page.getByRole("button", { name: "Done" })).toHaveCount(0);
  await picture.getByText("Done").click({ force: true });
  await picture.getByText("Snooze 10m").click({ force: true });
  expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("answer_break");
  expect(await picture.evaluate((el) => el.contains(document.activeElement))).toBe(false);

  await page.getByRole("button", { name: "Time at the desk" }).click();
  await page.getByRole("option", { name: "75 min" }).click();
  await expect(picture).toContainText("75 min at the desk.");
  await page.getByRole("button", { name: "Turn on" }).click();
  await expect(title(page, "Basics")).toBeFocused();
  expect(await breaksSaved(page)).toEqual([]);
  await finish(page);
  expect(await breaksSaved(page)).toEqual([{ prefs: { breaks: true, minutes: 75 } }]);
});

test("Skip leaves break reminders off, whatever was chosen", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await toBreaks(page);
  await page.getByRole("button", { name: "Time at the desk" }).click();
  await page.getByRole("option", { name: "30 min" }).click();
  await skip(page);
  await finish(page);
  expect(await breaksSaved(page)).toEqual([{ prefs: { breaks: false, minutes: 30 } }]);
});

test("breaks that can't be saved hold the rest back until they are", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open();
  await toBasics(page);
  await failWith(page, "set_activity_prefs", "failed");
  await next(page);
  await expect(page.getByRole("alert")).toHaveText("Couldn't save: failed");
  expect(sent(api)).toEqual([]);
  await failWith(page, "set_activity_prefs", null);
  await finish(page);
  expect(sent(api)).toHaveLength(1);
});

test("Skip saves the rest without any basics", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await toBasics(page);
  await basic(page, "Read").click();
  await page.getByRole("button", { name: "Skip" }).click();
  await pastShortcuts(page);
  await expect(title(page, "Backups")).toBeFocused();
  expect(sent(api)).toMatchObject([{ day_boundary_hour: 3, basics: [] }]);
});

test("your own basics join the list, chosen", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await toBasics(page);
  const own = page.getByRole("textbox", { name: "Add your own" });
  const add = page.getByRole("button", { name: "Add", exact: true });
  await expect(add).toBeDisabled();
  await own.fill("  Water the plants ");
  await add.click();
  await expect(own).toHaveValue("");
  await expect(basic(page, "Water the plants")).toHaveAttribute("aria-pressed", "true");

  // One that's there already is only chosen.
  await own.fill("stretch");
  await own.press("Enter");
  await expect(page.getByRole("button", { name: /stretch/i })).toHaveCount(1);
  await expect(basic(page, "Stretch")).toHaveAttribute("aria-pressed", "true");

  await basic(page, "Water the plants").click();
  await expect(basic(page, "Water the plants")).toHaveAttribute("aria-pressed", "false");

  // Typed but not added yet counts too.
  await own.fill("Call home");
  await finish(page);
  expect(sent(api)).toMatchObject([{ basics: [{ label: "Stretch" }, { label: "Call home" }] }]);
});

test("with the server away it says so, keeps the answers and can be tried again", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open();
  await toBasics(page);
  await basic(page, "Tidy up").click();
  await page.route(`${LOCAL}/api/setup`, (route) => route.abort());
  await next(page);
  await expect(page.getByRole("alert")).toHaveText("Can't reach the server");
  await expect(basic(page, "Tidy up")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("setup-away.png");

  await page.unroute(`${LOCAL}/api/setup`);
  await finish(page);
  expect(sent(api)).toMatchObject([{ basics: [{ label: "Tidy up" }] }]);
});

test("answered on another device meanwhile, it goes on all the same", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open();
  await toBasics(page);
  // As the server: the first answers stay.
  api.server = { ...api.server, set_up: true };
  await finish(page);
  // This PC's own are its own.
  expect(await breaksSaved(page)).toEqual([{ prefs: { breaks: false, minutes: 50 } }]);
  await settle(page);
  await expect(plan(page)).toBeVisible();
});

test("the questions go away by themselves once they're answered elsewhere", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open();
  await expect(title(page, "Your usual day")).toBeVisible();
  api.server = { ...api.server, set_up: true };
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
  await expect(plan(page)).toBeVisible();
});

test("a PC connected to a new server starts with the questions", async ({ page, open, api }) => {
  api.newServer();
  await open("", { load_pairing: null });
  await page.getByLabel("Address").fill("pc-name.tailnet.ts.net");
  await page.getByLabel("Code").fill("K7QM-4XRT");
  await page.getByRole("button", { name: "Connect" }).click();
  await expect(title(page, "Your usual day")).toBeVisible();
});

test("a server from before setup opens on the plan", async ({ page, open, api }) => {
  api.on("serverInfo", () => {
    throw new MockError(404, "not_found");
  });
  await open();
  await expect(plan(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "New journal entry" })).toBeVisible();
});

test("a server that isn't up yet is asked again", async ({ page, open, api }) => {
  api.newServer();
  await page.route(`${LOCAL}/api/**`, (route) => route.abort());
  await open();
  await expect(page.getByRole("alert")).toHaveText("Can't reach Cairn");
  await page.unroute(`${LOCAL}/api/**`);
  await expect(title(page, "Your usual day")).toBeVisible({ timeout: 8000 });
});

test.describe("in the smallest window", () => {
  test.use({ viewport: { width: 760, height: 520 } });

  test("everything is in reach, and the buttons stay in view", async ({ page, open, api }) => {
    api.newServer();
    await open();
    await inView(page.getByText("Anything earlier counts as the day before."));
    await expect(page.getByRole("button", { name: "Next" })).toBeInViewport({ ratio: 1 });
    await next(page);
    await expect(page).toHaveScreenshot("setup-checkins-small.png");
    await inView(page.getByRole("switch", { name: "Late night" }));
    await expect(page.getByRole("button", { name: "Next" })).toBeInViewport({ ratio: 1 });
    await next(page);
    await inView(page.getByRole("button", { name: "Time at the desk" }));
    await expect(page.getByRole("button", { name: "Skip" })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "Turn on" })).toBeInViewport({ ratio: 1 });
    await skip(page);
    await inView(page.getByRole("textbox", { name: "Add your own" }));
    await expect(page.getByRole("button", { name: "Next" })).toBeInViewport({ ratio: 1 });
    await next(page);
    await expect(title(page, "Shortcuts")).toBeFocused();
    await expect(page).toHaveScreenshot("setup-shortcuts-small.png");
    await inView(page.getByRole("button", { name: /^Glance shortcut/ }));
    await expect(page.getByRole("button", { name: "Next" })).toBeInViewport({ ratio: 1 });
    await next(page);
    await expect(title(page, "Backups")).toBeVisible();
    await inView(page.getByRole("checkbox", { name: "I saved the key" }));
    await expect(save(page)).toBeInViewport({ ratio: 1 });
    await later(page).click();
    await inView(phoneCode(page));
    await inView(page.getByText("The phone has to be on the same Wi-Fi as this PC."));
    await expect(page.getByRole("button", { name: "Later" })).toBeInViewport({ ratio: 1 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(wide).toBe(760);
  });
});

test("an arrow key counts before the list of times is open", async ({ page, open, api }) => {
  api.newServer();
  await open();
  await field(page, "Wake up").evaluate((input) => {
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  await expect(page.getByRole("option", { name: "8:15 AM" })).toHaveClass(/active/);
  await page.keyboard.press("Enter");
  await expect(field(page, "Wake up")).toHaveValue("8:15 AM");
});

test("all of it works from the keyboard", async ({ page, open, api }) => {
  api.newServer();
  await open();
  const { keyboard } = page;
  await expect(title(page, "Your usual day")).toBeFocused();
  await keyboard.press("Tab");
  await expect(field(page, "Wake up")).toBeFocused();
  await keyboard.press("ArrowDown");
  await keyboard.press("Enter");
  await expect(field(page, "Wake up")).toHaveValue("8:15 AM");
  await keyboard.press("Tab");
  await keyboard.press("Tab");
  await expect(field(page, "Time zone")).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
  await keyboard.press("Enter");

  await expect(title(page, "Check-ins")).toBeFocused();
  await keyboard.press("Tab");
  // Past the picture.
  await expect(field(page, "Morning time")).toBeFocused();
  await keyboard.press("Tab");
  await keyboard.press("Space");
  await expect(page.getByRole("switch", { name: "Morning" })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "Morning" })).toBeFocused();
  await page.getByRole("button", { name: "Next" }).focus();
  await keyboard.press("Enter");

  await expect(title(page, "Breaks")).toBeFocused();
  await keyboard.press("Tab");
  // Past the picture here too.
  await expect(page.getByRole("button", { name: "Time at the desk" })).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Skip" })).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Turn on" })).toBeFocused();
  await keyboard.press("Enter");

  await expect(title(page, "Basics")).toBeFocused();
  await keyboard.press("Tab");
  await keyboard.press("Space");
  await expect(basic(page, "Brush teeth")).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("textbox", { name: "Add your own" }).focus();
  await keyboard.type("Call home");
  await keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Add your own" })).toBeFocused();
  await page.getByRole("button", { name: "Next" }).focus();
  await keyboard.press("Enter");

  await expect(title(page, "Shortcuts")).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Capture shortcut/ })).toBeFocused();
  await keyboard.press("Tab");
  // Past the pictures.
  await expect(page.getByRole("button", { name: /^Glance shortcut/ })).toBeFocused();
  await keyboard.press("Tab");
  await keyboard.press("Enter");

  await expect(title(page, "Backups")).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Change" })).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Copy" })).toBeFocused();
  await keyboard.press("Tab");
  await keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "I saved the key" })).toBeChecked();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Set up later" })).toBeFocused();
  await keyboard.press("Tab");
  await keyboard.press("Enter");

  await expect(title(page, "Your phone")).toBeFocused();
  await expect(page.getByRole("button", { name: "Set up" })).toBeVisible();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Set up" })).toBeFocused();
  await keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Get Tailscale" })).toBeVisible();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Get Tailscale" })).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Copy" })).toBeFocused();
  await keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Later" })).toBeFocused();
  // It stays there as it becomes Done.
  api.connectPhone("Pixel 9");
  await expect(page.getByRole("button", { name: "Done" })).toBeFocused();
  await keyboard.press("Enter");
  await expect(plan(page)).toBeVisible();
  expect(sent(api)).toMatchObject([
    {
      checkins_on: { morning: false },
      basics: [{ label: "Brush teeth" }, { label: "Call home" }],
    },
  ]);
});

const saved = (page: Page) => page.getByRole("checkbox", { name: "I saved the key" });
const later = (page: Page) => page.getByRole("button", { name: "Set up later" });

/** The three questions as they start, and on. */
async function toBackups(page: Page): Promise<void> {
  await toBasics(page);
  await next(page);
  await pastShortcuts(page);
  await expect(title(page, "Backups")).toBeVisible();
  await settle(page);
}

test.describe("the Backups page", () => {
  test.beforeEach(({ api }) => api.newServer());

  test("can be left for later, and then it's over for good", async ({ page, open, api }) => {
    await open();
    await toBackups(page);
    await later(page).click();
    await leavePhone(page);
    expect(backupsSent(api)).toEqual([]);
    expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("prepare_backup_folder");
    await page.reload();
    await expect(plan(page)).toBeVisible();
  });

  test("closed halfway, Cairn opens on the plan next time", async ({ page, open }) => {
    await open();
    await toBackups(page);
    await page.reload();
    await expect(plan(page)).toBeVisible();
  });

  test("with nothing to suggest, a folder has to be chosen", async ({ page, open, api }) => {
    await sameKey(page);
    await open("", { suggest_backup_folder: null, pick_backup_folder: null });
    await toBackups(page);
    await expect(page.getByText("Not chosen")).toBeVisible();
    await expect(page).toHaveScreenshot("setup-backups-empty.png");
    await saved(page).click();
    await expect(save(page)).toBeDisabled();

    // Cancelled: nothing changes.
    await page.getByRole("button", { name: "Choose" }).click();
    await expect(page.getByText("Not chosen")).toBeVisible();
    await page.evaluate(() => {
      window.cairnTauri!.overrides.pick_backup_folder = {
        path: "C:\\Users\\me\\Documents\\Cairn backup",
        same_disk: true,
      };
    });
    await page.getByRole("button", { name: "Choose" }).click();
    await expect(page.getByText("C:\\Users\\me\\Documents\\Cairn backup")).toBeVisible();
    await expect(page.getByText(/^This is the same drive as Cairn/)).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-backups-same-drive.png");
    await save(page).click();
    await expect(title(page, "Your phone")).toBeVisible();
    expect(backupsSent(api)).toMatchObject([{ folder: "C:\\Users\\me\\Documents\\Cairn backup" }]);
  });

  test("says what's wrong with the folder, and keeps everything", async ({ page, open, api }) => {
    await sameKey(page);
    await open();
    await toBackups(page);
    await saved(page).click();
    const key = await recoveryKey(page).textContent();
    const says = async (text: string) => {
      await save(page).click();
      await expect(page.getByRole("alert")).toHaveText(text);
      await expect(saved(page)).toBeChecked();
      await expect(recoveryKey(page)).toHaveText(key!);
      await expect(save(page)).toBeEnabled();
    };
    const cannotWrite = "Cairn can't write to that folder. Choose another.";
    const notThere = "That folder isn't there. Choose another.";
    for (const [word, text] of [
      ["not_allowed", cannotWrite],
      ["failed", cannotWrite],
      ["missing", notThere],
    ] as const) {
      /* oxlint-disable no-await-in-loop -- one after another, as a person would */
      await failWith(page, "prepare_backup_folder", word);
      await says(text);
    }
    expect(backupsSent(api)).toEqual([]);
    await failWith(page, "prepare_backup_folder", null);

    const works = api.handler("setBackups");
    for (const [status, code, text] of [
      [400, "folder_not_writable", cannotWrite],
      [400, "folder_missing", notThere],
      [400, "folder_in_cairn", "That's Cairn's own folder. Choose another."],
      [409, "other_key", "Backups already have another key. It's in Settings."],
      [409, "fixed", "Backups are already set up"],
      [409, "folder_has_backups", "That folder has backups with another key. Choose another."],
    ] as const) {
      api.on("setBackups", () => {
        throw new MockError(status, code);
      });
      await says(text);
    }
    /* oxlint-enable no-await-in-loop */
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-backups-error.png");

    await page.route(`${LOCAL}/api/backups`, (route) => route.abort());
    await says("Can't reach the server");
    await page.unroute(`${LOCAL}/api/backups`);
    api.on("setBackups", works);
    await save(page).click();
    await expect(title(page, "Your phone")).toBeVisible();
    // The same key each time.
    expect(new Set(backupsSent(api).map((b) => (b as { key: string }).key))).toEqual(
      new Set([key]),
    );
  });

  test("waits while the server makes them", async ({ page, open, api }) => {
    await open();
    await toBackups(page);
    await saved(page).click();
    const { promise: held, resolve: answer } = Promise.withResolvers<void>();
    await page.route(`${LOCAL}/api/backups`, async (route) => {
      await held;
      await route.fallback();
    });
    await save(page).click();
    await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
    await expect(later(page)).toBeDisabled();
    await expect(page.getByRole("button", { name: "Change" })).toBeDisabled();
    answer();
    await expect(title(page, "Your phone")).toBeVisible();
    expect(backupsSent(api)).toHaveLength(1);
  });

  test("the key is new each time, copied whole, and kept nowhere", async ({ page, open, api }) => {
    const logged: string[] = [];
    page.on("console", (m) => logged.push(m.text()));
    await open();
    await toBackups(page);
    const first = (await recoveryKey(page).textContent())!;
    expect(first).toMatch(/^[2-9A-HJKMNP-TV-Z]{4}(-[2-9A-HJKMNP-TV-Z]{4}){5}$/);
    await page.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
    // By the shell, which keeps it out of the clipboard's history.
    expect(await copied(page)).toEqual([first]);
    await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    // Selected by hand, too.
    await recoveryKey(page).click();
    await page.keyboard.press("ControlOrMeta+c");
    expect(await copied(page)).toEqual([first, first]);
    await failWith(page, "copy_secret", "failed");
    await page.getByRole("button", { name: "Copy" }).click();
    await expect(page.getByRole("button", { name: "Couldn't copy" })).toBeVisible();
    const kept = () => page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(await kept()).not.toContain(first);

    // A server that isn't set up again: another visit to the page.
    api.newServer();
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await toBackups(page);
    const second = (await recoveryKey(page).textContent())!;
    expect(second).not.toBe(first);
    await saved(page).click();
    await save(page).click();
    await expect(title(page, "Your phone")).toBeVisible();
    expect(await kept()).not.toContain(second);
    expect(logged.filter((l) => l.includes(first) || l.includes(second))).toEqual([]);
  });
});

/** To the page for the phone, with Backups left for later. */
async function toPhone(page: Page): Promise<void> {
  await toBackups(page);
  await later(page).click();
  await expect(title(page, "Your phone")).toBeVisible();
}

test.describe("the page for the phone", () => {
  test.beforeEach(({ api }) => api.newServer());

  test("can be left for later", async ({ page, open, api }) => {
    await open();
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
    await leavePhone(page);
    // Nothing goes on asking.
    const asked = api.requests.filter((r) => r.name === "listDevices").length;
    await page.waitForTimeout(2500);
    expect(api.requests.filter((r) => r.name === "listDevices")).toHaveLength(asked);
    expect(linksAsked(api)).toBe(1);
  });

  test("syncing away from home is set up here too, and Cairn notices", async ({
    page,
    open,
    api,
  }) => {
    await open();
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
    await expect(page.getByText("Sync away from home too")).toBeVisible();
    // Nothing looks at Tailscale until it's wanted.
    const asked = async () => (await tauriCalls(page)).filter((c) => c.cmd === "tailscale");
    expect(await asked()).toEqual([]);
    await page.getByRole("button", { name: "Set up" }).click();
    await page.getByRole("button", { name: "Get Tailscale" }).click();
    expect((await tauriCalls(page)).filter((c) => c.cmd === "get_tailscale")).toHaveLength(1);
    expect((await asked())[0]?.args).toEqual({ port: 4181 });
    await page.getByRole("button", { name: "Copy" }).click();
    expect(await copied(page, "copy_text")).toEqual(["tailscale serve --bg 4181"]);
    await expect(page.getByRole("button", { name: "Copy", exact: true })).toBeVisible();
    await page.mouse.move(0, 0);
    await settle(page);
    await inView(page.getByText("Waiting for Tailscale"));
    await expect(page).toHaveScreenshot("setup-phone-away.png");

    const now = (tailscale: object) =>
      page.evaluate((t) => {
        window.cairnTauri!.overrides.tailscale = t;
      }, tailscale);
    await now({ installed: true, address: null, https_port: 443 });
    await expect(page.getByRole("button", { name: "Get Tailscale" })).toHaveCount(0);
    // At first nothing answers there yet.
    await page.route(`${TAILNET}/api/**`, (route) => route.abort());
    await now({ installed: true, address: TAILNET, https_port: 443 });
    await page.waitForTimeout(2500);
    await expect(page.getByText("Waiting for Tailscale")).toBeVisible();
    expect(api.tailscale).toBeNull();
    await page.unroute(`${TAILNET}/api/**`);
    await expect(page.getByText("Phones also sync away from home")).toBeVisible();
    expect(api.tailscale).toBe(TAILNET);
    // The phone can still be connected with the code.
    await expect(phoneCode(page)).toBeVisible();
    expect(linksAsked(api)).toBe(1);
    await settle(page);
    await expect(page).toHaveScreenshot("setup-phone-away-on.png");
  });

  test("another computer that connects isn't the phone", async ({ page, open, api }) => {
    await open();
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
    api.devices = [device("laptop-0002", "Laptop", "desktop", 0), ...api.devices];
    await page.waitForTimeout(2500);
    await expect(page.getByText("Waiting for the phone")).toBeVisible();
    api.connectPhone("Pixel 9");
    await expect(page.getByText("Pixel 9")).toBeVisible();
  });

  test("on a public network nothing is opened until it's private", async ({ page, open, api }) => {
    await open("", { phone_network: { state: "public" } });
    await toPhone(page);
    await expect(page.getByText("Phones can't reach this PC")).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-phone-public.png");
    await failWith(page, "open_network_settings", "failed");
    await page.getByRole("button", { name: "Open settings" }).click();
    await expect(page.getByText("Couldn't open Windows' settings")).toBeVisible();
    await failWith(page, "open_network_settings", null);
    await page.getByRole("button", { name: "Open settings" }).click();
    await expect(page.getByText("Couldn't open Windows' settings")).toBeHidden();
    await page.waitForTimeout(2500);
    expect(linksAsked(api)).toBe(0);

    await networkIs(page, "private");
    await expect(phoneCode(page)).toBeVisible();
    expect(linksAsked(api)).toBe(1);
  });

  test("isn't asked about while the window is out of sight", async ({ page, open }) => {
    await open("", { phone_network: { state: "public" } });
    await toPhone(page);
    await expect(page.getByText("Phones can't reach this PC")).toBeVisible();
    await seen(page, false);
    // One may be on its way already.
    await page.waitForTimeout(2200);
    const asked = await networkAsked(page);
    await page.waitForTimeout(2500);
    expect(await networkAsked(page)).toBe(asked);
    await networkIs(page, "private");
    await seen(page, true);
    await expect(phoneCode(page)).toBeVisible();
  });

  test("without a network it waits for one", async ({ page, open, api }) => {
    await open("", { phone_network: { state: "none" } });
    await toPhone(page);
    const none = page.getByText("This PC isn't on a network");
    await expect(none).toBeVisible();
    await expect(page.getByText("Connect it to your home Wi-Fi or router.")).toBeVisible();
    expect(linksAsked(api)).toBe(0);

    // Windows sees one, and the server doesn't yet.
    const works = api.handler("createPhoneLink");
    api.on("createPhoneLink", () => {
      throw new MockError(409, "no_network");
    });
    await networkIs(page, "private");
    await expect.poll(() => linksAsked(api)).toBeGreaterThan(0);
    await expect(none).toBeVisible();
    api.on("createPhoneLink", works);
    await expect(phoneCode(page)).toBeVisible();
  });

  test("goes on if Windows doesn't say what network it is", async ({ page, open }) => {
    await open();
    await failWith(page, "phone_network", "failed");
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
  });

  test("says why there's no code, and tries again when asked", async ({ page, open, api }) => {
    const works = api.handler("createPhoneLink");
    api.on("createPhoneLink", () => {
      throw new MockError(409, "port_taken");
    });
    await open();
    await toPhone(page);
    await expect(page.getByText("Another program is using Cairn's port")).toBeVisible();
    await page.waitForTimeout(2500);
    expect(linksAsked(api)).toBe(1);

    const again = page.getByRole("button", { name: "Try again" });
    await page.route(`${LOCAL}/api/phone-link`, (route) => route.abort());
    await again.click();
    await expect(page.getByText("Can't reach the server")).toBeVisible();
    await page.unroute(`${LOCAL}/api/phone-link`);
    api.on("createPhoneLink", () => {
      throw new MockError(500, "internal");
    });
    await again.click();
    await expect(page.getByText("Couldn't make a code")).toBeVisible();
    api.on("createPhoneLink", works);
    await again.click();
    await expect(phoneCode(page)).toBeVisible();
  });

  test("the code goes after 10 minutes, and another is only made when asked", async ({
    page,
    open,
    api,
  }) => {
    await open();
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
    await page.clock.setFixedTime(new Date(NOW.getTime() + 10 * 60_000 - 1000));
    await page.waitForTimeout(2500);
    await expect(phoneCode(page)).toBeVisible();

    await page.clock.setFixedTime(new Date(NOW.getTime() + 10 * 60_000));
    await expect(page.getByText("This code has expired")).toBeVisible();
    await expect(phoneCode(page)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-phone-expired.png");
    await page.waitForTimeout(2500);
    expect(linksAsked(api)).toBe(1);

    api.on("createPhoneLink", () => ({
      url: PHONE_URL,
      expires_at: new Date(NOW.getTime() + 20 * 60_000).toISOString(),
    }));
    await page.getByRole("button", { name: "New code" }).click();
    await expect(phoneCode(page)).toBeVisible();
    expect(linksAsked(api)).toBe(2);
    api.connectPhone("Pixel 9");
    await expect(page.getByText("Pixel 9")).toBeVisible();
  });

  test("the address is only in the code", async ({ page, open }) => {
    const logged: string[] = [];
    page.on("console", (m) => logged.push(m.text()));
    await open();
    await toPhone(page);
    await expect(phoneCode(page)).toBeVisible();
    expect(await page.content()).not.toMatch(/192\.168|K7QM4XRT/);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toMatch(
      /192\.168|K7QM4XRT/,
    );
    expect(logged.filter((l) => /192\.168|K7QM4XRT/.test(l))).toEqual([]);
  });
});

for (const scale of [1, 1.25, 1.5]) {
  test.describe(`the phone's code at ${scale * 100}%`, () => {
    test.use({ deviceScaleFactor: scale });

    test("is every module as uqr has it, with sharp edges", async ({
      page,
      open,
      api,
      context,
    }) => {
      api.newServer();
      await open();
      await toPhone(page);
      await expect(phoneCode(page)).toBeVisible();
      const modules = encode(PHONE_URL, { ecc: "M", border: 4 }).data;
      const picture = await page.screenshot();
      const box = (await phoneCode(page).boundingBox())!;
      // Read on an empty page: the app's own rules keep it from loading pictures like this.
      const reader = await context.newPage();
      const wrong = await reader.evaluate(
        async ({ png, x, y, pixels, expected }) => {
          const image = new Image();
          image.src = `data:image/png;base64,${png}`;
          await image.decode();
          const canvas = new OffscreenCanvas(image.width, image.height);
          const ctx = canvas.getContext("2d")!;
          ctx.drawImage(image, 0, 0);
          const side = expected.length * pixels;
          const { data } = ctx.getImageData(x, y, side, side);
          let off = 0;
          for (let i = 0; i < side * side; i++) {
            const dark = expected[Math.floor(i / side / pixels)]![Math.floor((i % side) / pixels)]!;
            const rgb = [...data.subarray(i * 4, i * 4 + 3)].join();
            // --bg on --text, and nothing in between.
            if (rgb !== (dark ? "21,23,26" : "232,234,237")) off++;
          }
          return off;
        },
        {
          png: picture.toString("base64"),
          // Inside the 4px edge.
          x: Math.round((box.x + 4) * scale),
          y: Math.round((box.y + 4) * scale),
          pixels: 4 * scale,
          expected: modules,
        },
      );
      expect(wrong).toBe(0);
    });
  });
}

test.describe("the page for Google Calendar", () => {
  const CALENDARS = [
    ["jordan@example.com", { primary: true, writable: true, selected: true }],
    ["Office", { busy_only: true, selected: true, work: true }],
    ["Birthdays", {}],
  ] as const;

  test.beforeEach(({ api }) => {
    api.newServer({ google: true });
    api.calendars = CALENDARS.map(([name, more]) => ({
      id: name,
      name,
      primary: false,
      busy_only: false,
      writable: false,
      selected: false,
      work: false,
      ...more,
    }));
  });

  test("comes after Basics, and connects it", async ({ page, open, api }) => {
    await open();
    await expect(page.getByRole("img", { name: "Page 1 of 8" })).toBeVisible();
    await toGoogle(page);
    await expect(page.getByRole("img", { name: "Page 5 of 8" })).toBeVisible();
    // The answers are saved already.
    expect(sent(api)).toHaveLength(1);
    await expect(page.getByRole("button", { name: "Next" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Later" })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-google.png");

    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByText("Finish signing in in your browser.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Later" })).toBeVisible();
    api.signInEnds();
    await expect(page.getByText("Connected as jordan@example.com")).toBeVisible();
    await expect(page.getByRole("button", { name: "Later" })).toHaveCount(0);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("setup-google-connected.png");
    await next(page);
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    await expect(page.getByRole("img", { name: "Page 7 of 8" })).toBeVisible();
  });

  test("Later goes on without, and Settings still has it", async ({ page, open, api }) => {
    await open();
    await toGoogle(page);
    await page.getByRole("button", { name: "Later" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    await page.getByRole("button", { name: "Set up later" }).click();
    await expect(page.getByRole("img", { name: "Page 8 of 8" })).toBeVisible();
    await leavePhone(page);
    expect(api.requests.some((r) => r.name === "connectCalendar")).toBe(false);
    await page.getByRole("button", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Calendar" }).click();
    await expect(page.getByText("Not connected")).toBeVisible();
  });

  test("works from the keyboard", async ({ page, open, api }) => {
    await open();
    await toGoogle(page);
    const { keyboard } = page;
    // Its card is there once the server has answered.
    await expect(page.getByRole("button", { name: "Connect" })).toBeVisible();
    await keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Connect" })).toBeFocused();
    await keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Open again" })).toBeFocused();
    await keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Later" })).toBeFocused();
    // It stays there as it becomes Next.
    api.signInEnds();
    await expect(page.getByRole("button", { name: "Next" })).toBeFocused();
    await page.getByRole("button", { name: "Disconnect" }).focus();
    await keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "No" })).toBeFocused();
    await keyboard.press("Shift+Tab");
    await keyboard.press("Enter");
    await expect(page.getByText("Not connected")).toBeVisible();
    await expect(page.getByRole("button", { name: "Later" })).toBeVisible();
  });

  test("is in reach in the smallest window", async ({ page, open }) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await open();
    await toGoogle(page);
    await inView(page.getByText("The sign-in stays between this PC and Google."));
    await expect(page.getByRole("button", { name: "Later" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
  });

  test("isn't there on another PC", async ({ page, open }) => {
    await open("", { load_pairing: { ...ON_SERVERS_PC.load_pairing, server_url: "http://mock" } });
    await expect(page.getByRole("img", { name: "Page 1 of 5" })).toBeVisible();
    await toBasics(page);
    await next(page);
    await expect(title(page, "Shortcuts")).toBeFocused();
    await page.getByRole("button", { name: "Done" }).click();
    await expect(plan(page)).toBeVisible();
  });
});

test.describe("Journal", () => {
  test.beforeEach(({ api }) => {
    api.newServer({ google: true });
    api.voiceIs({ state: "off" });
  });

  test("comes after the calendar; Download starts it and goes on", async ({ page, open, api }) => {
    await open();
    await expect(page.getByRole("img", { name: "Page 1 of 9" })).toBeVisible();
    await toJournal(page);
    await expect(page.getByRole("img", { name: "Page 6 of 9" })).toBeVisible();
    await expect(
      page.getByText("No graphics card needed. 750 MB, once. 1.5 GB of RAM while it works."),
    ).toBeVisible();
    // The picture is only to look at.
    await expect(page.locator(".setup-entry")).toHaveAttribute("aria-hidden", "true");
    await expect(page.getByRole("button", { name: "Play" })).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-journal.png");

    await page.getByRole("button", { name: "Download" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    expect(api.voice.state).toBe("downloading");
    expect(api.requests.filter((r) => r.name === "downloadExtra")).toHaveLength(1);
  });

  test("Later goes on without, and Settings still has it", async ({ page, open, api }) => {
    await open();
    await toJournal(page);
    await page.getByRole("button", { name: "Later" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    await page.getByRole("button", { name: "Set up later" }).click();
    await leavePhone(page);
    expect(api.requests.some((r) => r.name === "downloadExtra")).toBe(false);
    await page.getByRole("button", { name: "Settings" }).click();
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("button", { name: "Journal" })
      .click();
    await expect(page.getByRole("region", { name: "Voice" })).toContainText("Off");
  });

  test("a server that can't be reached: it says so and stays", async ({ page, open, api }) => {
    await open();
    await toJournal(page);
    await page.route("**/api/extras/voice/download", (route) => route.abort());
    await page.getByRole("button", { name: "Download" }).click();
    await expect(page.getByRole("alert")).toHaveText("Can't reach the server");
    await expect(title(page, "Journal")).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-journal-error.png");
    await page.unroute("**/api/extras/voice/download");
    await page.getByRole("button", { name: "Download" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    expect(api.voice.state).toBe("downloading");
  });

  test("on its way already: how far it is, and Next", async ({ page, open, api }) => {
    api.voiceIs({ state: "downloading", done: 312_000_000 });
    await open();
    await toJournal(page);
    await expect(page.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "310 of 750 MB");
    await expect(page.getByRole("button", { name: "Later" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Download" })).toHaveCount(0);
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-journal-downloading.png");
    api.voiceIs({ state: "on" });
    await expect(page.getByRole("region", { name: "Voice" })).toContainText("On");
    await next(page);
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
  });

  test("is in reach in the smallest window", async ({ page, open }) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await open();
    await toJournal(page);
    await inView(page.getByText("No graphics card needed. 750 MB, once."));
    await expect(page.getByRole("button", { name: "Download" })).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
  });

  test("isn't there on another PC", async ({ page, open }) => {
    await open("", { load_pairing: { ...ON_SERVERS_PC.load_pairing, server_url: "http://mock" } });
    await expect(page.getByRole("img", { name: "Page 1 of 5" })).toBeVisible();
  });
});

test.describe("Key points", () => {
  test.beforeEach(({ api }) => {
    api.newServer({ google: true });
    api.voiceIs({ state: "off" });
    api.pointsAre({ state: "off" });
  });

  test("have a page of their own after voice, with or without it", async ({ page, open, api }) => {
    await open();
    await expect(page.getByRole("img", { name: "Page 1 of 10" })).toBeVisible();
    await toJournal(page);
    await page.getByRole("button", { name: "Later" }).click();
    await expect(title(page, "Key points")).toBeFocused();
    await settle(page);
    await expect(page.getByText("No graphics card needed. 4.2 GB, once.")).toBeVisible();
    await expect(page.locator(".setup-entry .journal-points li")).toHaveCount(4);
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot("setup-key-points.png");
    await page.getByRole("button", { name: "Download" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    expect(api.points.state).toBe("downloading");
    expect(api.voice.state).toBe("off");
  });

  test("Later goes on without; the smallest window has it all", async ({ page, open, api }) => {
    await page.setViewportSize({ width: 760, height: 520 });
    await open();
    await toJournal(page);
    await page.getByRole("button", { name: "Download" }).click();
    await expect(title(page, "Key points")).toBeFocused();
    await inView(page.getByText("No graphics card needed. 4.2 GB, once."));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
    await page.getByRole("button", { name: "Later" }).click();
    await pastShortcuts(page);
    await expect(title(page, "Backups")).toBeFocused();
    expect(api.voice.state).toBe("downloading");
    expect(api.points.state).toBe("off");
  });
});

test("on another PC there's no Backups page and none for the phone: only the server's own has them", async ({
  page,
  open,
  api,
}) => {
  api.newServer();
  await open("", { load_pairing: { ...ON_SERVERS_PC.load_pairing, server_url: "http://mock" } });
  await expect(page.getByRole("img", { name: "Page 1 of 5" })).toBeVisible();
  await toBasics(page);
  await next(page);
  await expect(title(page, "Shortcuts")).toBeFocused();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(plan(page)).toBeVisible();
  expect(sent(api)).toHaveLength(1);
  expect(linksAsked(api)).toBe(0);
});
