// A newer Cairn for this PC (SPEC 4.16): the line over every main page, and Settings > This PC.
import type { Page } from "@playwright/test";
import {
  copied,
  expect,
  failWith,
  ON_ANOTHER_PC,
  ON_SERVERS_PC,
  pairedWith,
  settle,
  tauriCalls,
  test,
} from "./fixture.ts";
import { NOW, TAILNET } from "./mock-api.ts";

test.use({ viewport: { width: 1120, height: 760 } });

const HOUR = 60 * 60 * 1000;
const UP_TO_DATE = {
  version: "1.6.0",
  daily: true,
  checked_at: NOW.getTime() - 2 * HOUR,
  found: null,
  later: false,
  progress: null,
};
const NEWER = { ...UP_TO_DATE, found: "1.7.0" };

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const line = (page: Page) => page.locator(".update-line");
const group = (page: Page) => page.getByRole("region", { name: "Updates" });
const asked = async (page: Page, cmd: string) =>
  (await tauriCalls(page)).filter((c) => c.cmd === cmd).length;
/** What the shell has now, as it tells every window. */
const becomes = (page: Page, updates: object) =>
  page.evaluate((next) => {
    window.cairnTauri!.overrides.updates = next;
    window.dispatchEvent(new Event("tauri:updates-changed"));
  }, updates);
async function toPage(page: Page, name: string): Promise<void> {
  await button(page, "Settings").click();
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name, exact: true })
    .click();
}

test("a newer version is on every page, until Later", async ({ page, open }) => {
  await open("", { updates: UP_TO_DATE });
  await expect(line(page)).toHaveCount(0);
  await becomes(page, NEWER);
  await expect(line(page)).toContainText("Cairn 1.7.0 is available");
  await settle(page);
  await expect(page).toHaveScreenshot("available.png");
  for (const name of ["History", "Settings"]) {
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    await button(page, name).click();
    // oxlint-disable-next-line no-await-in-loop -- one page after another
    await expect(line(page)).toBeVisible();
  }
  await button(page, "Later").click();
  await expect(line(page)).toHaveCount(0);
  // Settings still says it.
  await toPage(page, "This PC");
  await expect(group(page)).toContainText("Cairn 1.7.0 is available");
});

test("updating says how far it is, then that Windows asks", async ({ page, open }) => {
  await open("", { updates: NEWER });
  await button(page, "Update").click();
  expect(await asked(page, "install_update")).toBe(1);
  await becomes(page, { ...NEWER, progress: 42 });
  await expect(line(page)).toHaveText("Downloading Cairn 1.7.0, 42%");
  await expect(button(page, "Later")).toHaveCount(0);
  await becomes(page, { ...NEWER, progress: 100 });
  await expect(line(page)).toHaveText("Choose Yes when Windows asks");
});

test("why it didn't update", async ({ page, open }) => {
  await open("", { updates: NEWER });
  const why = {
    writing: "Save or close what you're writing first",
    refused: "The update was cancelled",
    failed: "Couldn't update Cairn",
  };
  for (const [word, text] of Object.entries(why)) {
    /* oxlint-disable no-await-in-loop -- one after another */
    await failWith(page, "install_update", word);
    await button(page, "Update").click();
    await expect(line(page).locator(".error")).toHaveText(text);
    /* oxlint-enable no-await-in-loop */
  }
  await settle(page);
  await expect(line(page)).toHaveScreenshot("failed.png");
  await failWith(page, "install_update", null);
  await button(page, "Update").click();
  await expect(line(page).locator(".error")).toHaveCount(0);
});

test("the shell knows while something isn't saved", async ({ page, open }) => {
  await open("", {
    updates: NEWER,
    checkin_context: {
      slot: {
        slot: "afternoon",
        logical_date: "2026-12-14",
        at: "2026-12-14T15:00:00.000Z",
        expires_at: "2026-12-14T16:30:00.000Z",
      },
      answered: false,
      basics: [],
      late_night_reasons: null,
      today: { logical_date: "2026-12-14", done_basic_ids: [] },
      game: null,
    },
  });
  const told = async () => (await tauriCalls(page)).findLast((c) => c.cmd === "set_unsaved")?.args;
  const task = page.getByRole("textbox", { name: "New task" });
  await task.fill("Buy stamps");
  await expect.poll(told).toEqual({ unsaved: true });
  await task.fill("");
  await expect.poll(told).toEqual({ unsaved: false });

  const checkin = page.getByRole("region", { name: "Check-in" });
  await checkin.getByRole("button", { name: "Good" }).click();
  await checkin.getByRole("button", { name: "Add a note" }).click();
  await checkin.getByRole("textbox", { name: "Note" }).fill("Long day");
  await expect.poll(told).toEqual({ unsaved: true });
  // Answered, so none is waiting any more.
  await page.evaluate(() => {
    window.cairnTauri!.overrides.checkin_context = null;
  });
  await checkin.getByRole("button", { name: "Done", exact: true }).click();
  await expect(checkin).toHaveCount(0);
  await expect.poll(told).toEqual({ unsaved: false });
});

test("Settings: checking now, and not every day", async ({ page, open }) => {
  await open("", { ...ON_SERVERS_PC, updates: UP_TO_DATE });
  await toPage(page, "Server");
  const leaves = page.getByRole("region", { name: "What leaves your server" });
  await expect(leaves).toContainText("GitHub");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("button", { name: "This PC" })
    .click();
  await expect(group(page)).toContainText("Cairn 1.6.0Up to date, checked 2h ago");
  await settle(page);
  await expect(page).toHaveScreenshot("settings.png");

  await failWith(page, "check_updates", "failed");
  await button(page, "Check now").click();
  await expect(group(page).locator(".error")).toHaveText("Couldn't reach GitHub");
  await failWith(page, "check_updates", null);
  await button(page, "Check now").click();
  await expect(group(page).locator(".error")).toHaveCount(0);
  await becomes(page, { ...NEWER, checked_at: NOW.getTime() });
  await expect(button(page, "Check now")).toHaveCount(0);
  await expect(group(page).getByRole("button", { name: "Update", exact: true })).toBeVisible();

  await group(page).getByRole("switch").click();
  expect((await tauriCalls(page)).findLast((c) => c.cmd === "set_update_checks")?.args).toEqual({
    daily: false,
  });
  await toPage(page, "Server");
  await expect(leaves).toBeVisible();
  await expect(leaves).not.toContainText("GitHub");
});

test("nothing of it without an installer, or on another PC's list", async ({ page, open }) => {
  await open("", { ...pairedWith(TAILNET), updates: UP_TO_DATE });
  await toPage(page, "Server");
  await expect(page.getByRole("region", { name: "What leaves your server" })).not.toContainText(
    "GitHub",
  );
  await becomes(page, null as unknown as object);
  await toPage(page, "This PC");
  await expect(page.getByRole("region", { name: "Startup" })).toBeVisible();
  await expect(group(page)).toHaveCount(0);
});

test.describe("a server on another machine", () => {
  const APP = { ...UP_TO_DATE, version: "1.7.0" };
  const NEWS = "Cairn 1.7.0 is available for your server";
  const DAY = 24 * HOUR;

  test("is behind this app: how to update it", async ({ page, open, api }) => {
    api.container();
    api.server = { ...api.server, version: "1.6.0" };
    await open("", { ...ON_ANOTHER_PC, updates: APP });
    await expect(line(page)).toContainText(NEWS);
    await settle(page);
    await expect(line(page)).toHaveScreenshot("server.png");
    await button(page, "History").click();
    await expect(line(page)).toContainText(NEWS);

    await button(page, "Update").click();
    const about = page.getByRole("region", { name: "Server", exact: true });
    await expect(about).toContainText("Update to Cairn 1.7.0");
    await expect(line(page)).toHaveCount(0);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(about).toHaveScreenshot("server-how.png");
    await about.getByRole("button", { name: "Copy" }).click();
    await expect(about.getByRole("button", { name: "Copied" })).toBeVisible();
    expect(await copied(page, "copy_text")).toEqual(["docker compose up -d --pull always"]);

    // The shell lost the server for a moment, and has it again.
    api.server = { ...api.server, version: "1.7.0" };
    await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
    await expect(about).not.toContainText("Update to");
    await expect(about).toContainText("Cairn 1.7.0");
    await button(page, "Back").click();
    await expect(line(page)).toHaveCount(0);
  });

  test("can wait for a week", async ({ page, open, api }) => {
    api.container();
    api.server = { ...api.server, version: "1.6.0" };
    await open("", { ...ON_ANOTHER_PC, updates: APP });
    await button(page, "Later").click();
    await expect(line(page)).toHaveCount(0);
    await toPage(page, "Server");
    await expect(page.getByText("Update to Cairn 1.7.0")).toBeVisible();
    const after = async (ms: number) => {
      await page.clock.setFixedTime(new Date(NOW.getTime() + ms));
      await page.reload();
      await expect(button(page, "Settings")).toBeVisible();
    };
    await after(6 * DAY);
    await expect(line(page)).toHaveCount(0);
    await after(8 * DAY);
    await expect(line(page)).toContainText(NEWS);
  });

  test("waits for this PC's own update", async ({ page, open, api }) => {
    api.container();
    api.server = { ...api.server, version: "1.6.0" };
    await open("", { ...ON_ANOTHER_PC, updates: { ...APP, found: "1.8.0" } });
    await expect(line(page)).toHaveCount(1);
    await expect(line(page)).toContainText("Cairn 1.8.0 is available");
    await button(page, "Later").click();
    await expect(line(page)).toContainText(NEWS);
  });

  test("is no news for one on a Windows PC, which is updated there", async ({
    page,
    open,
    api,
  }) => {
    api.miniPc();
    api.server = { ...api.server, version: "1.6.0" };
    await open("", { ...ON_ANOTHER_PC, updates: APP });
    await toPage(page, "Server");
    await expect(page.getByText("Cairn 1.6.0")).toBeVisible();
    await expect(page.getByText("Update to")).toHaveCount(0);
    await button(page, "Back").click();
    await expect(line(page)).toHaveCount(0);
  });

  test("is no news where someone else looks after it", async ({ page, open, api }) => {
    api.server = { ...api.server, version: "1.6.0", can_manage: false };
    await open("", { ...ON_ANOTHER_PC, updates: APP });
    await expect(button(page, "Settings")).toBeVisible();
    await toPage(page, "Server");
    await expect(page.getByText("Cairn 1.6.0")).toBeVisible();
    await expect(page.getByText("Update to")).toHaveCount(0);
    await button(page, "Back").click();
    await expect(line(page)).toHaveCount(0);
  });
});
