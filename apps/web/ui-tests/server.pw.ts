// Settings' Server page (M18): the server, its backups, and what leaves it.
import type { Page } from "@playwright/test";
import {
  copied,
  expect,
  failWith,
  ON_SERVERS_PC,
  sameKey,
  settle,
  tauriCalls,
  test,
} from "./fixture.ts";
import { LOCAL, MockError, type MockApi } from "./mock-api.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
/** A row of the page, by its name. */
const row = (page: Page, name: string) => page.locator(".settings-row", { hasText: name });
const groups = (page: Page) => page.getByRole("navigation", { name: "Settings" });

async function openServer(page: Page): Promise<void> {
  await button(page, "Settings").click();
  await groups(page).getByRole("button", { name: "Server" }).click();
  await page.mouse.move(0, 0);
  await settle(page);
}

const picked = (page: Page, folder: { path: string; same_disk: boolean } | null) =>
  page.evaluate((f) => {
    window.cairnTauri!.overrides.pick_backup_folder = f;
  }, folder);

const sent = (api: MockApi, name: string) =>
  api.requests.filter((r) => r.name === name).map((r) => r.body);

test("a server with everything", async ({ page, open, api }) => {
  await open("", ON_SERVERS_PC);
  await openServer(page);
  const about = section(page, "Server");
  await expect(about.getByRole("heading", { name: "DESKTOP-7Q2K" })).toBeVisible();
  await expect(about).toContainText("Running on this PC");
  await expect(about).toContainText("Cairn 1.0.0");
  await expect(row(page, "Phones sync on")).toContainText("Home Wi-Fi and Tailscale");
  await expect(row(page, "Last backup")).toContainText("Yesterday, 8:00 PM");
  // Only what's on.
  await expect(section(page, "What leaves your server").locator(".settings-row")).toHaveText([
    /^Google Calendar/,
    /^Claude/,
    /^Tailscale/,
  ]);
  await expect(
    page.getByText(
      "Nothing else is sent. Check-ins, journal entries, tasks and history stay on this PC and your devices.",
    ),
  ).toBeVisible();
  await expect(page).toHaveScreenshot("server.png", { fullPage: true });
  // Not before it's asked for.
  expect(sent(api, "recoveryKey")).toEqual([]);
});

test("a friend's server: nothing leaves it, and backups are off", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 1120, height: 760 });
  api.newServer({ setUp: true });
  await open("", ON_SERVERS_PC);
  await openServer(page);
  await expect(page.getByText("Backups are off")).toBeVisible();
  await expect(section(page, "What leaves your server").locator(".settings-row")).toHaveText(
    "NothingCheck-ins, journal entries, tasks and history stay on this PC and your devices.",
  );
  await expect(row(page, "Phones sync on")).toHaveCount(0);
  await expect(page).toHaveScreenshot("server-new.png", { fullPage: true });

  await button(page, "Don't remind me").click();
  await expect(button(page, "Don't remind me")).toHaveCount(0);
  await expect(button(page, "Set up")).toBeVisible();
  await settle(page);
  expect(sent(api, "changeBackups")).toEqual([{ remind: false }]);
});

test("an off-site backup, and nothing else, leaves the server", async ({ page, open, api }) => {
  api.status = {
    ...api.status,
    leaves: [
      { id: "google_calendar", on: false },
      { id: "offsite_backup", on: true },
    ],
  };
  await open("", ON_SERVERS_PC);
  await openServer(page);
  const leaves = section(page, "What leaves your server");
  await expect(leaves.locator(".settings-row")).toHaveText([/^Off-site backup/]);
  await expect(leaves).toContainText("Nothing else is sent.");
});

test("a server on another PC: connected, or out of reach", async ({ page, open }) => {
  await open();
  await openServer(page);
  const about = section(page, "Server");
  await expect(about).toContainText("Connected");
  await expect(about).not.toContainText("this PC");
  await expect(section(page, "What leaves your server")).toContainText(
    "stay on the server and your devices.",
  );
  await page.route("http://mock/api/**", (route) => route.abort());
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(about).toContainText("Can't be reached");
  // What it last said is still there.
  await expect(row(page, "Last backup")).toContainText("Yesterday, 8:00 PM");
  await expect(about).toHaveScreenshot("server-away.png");
});

test("where phones sync, and what Windows doesn't say", async ({ page, open, api }) => {
  api.status = { ...api.status, home_network: true, disk_encrypted: null, leaves: [] };
  await open("", ON_SERVERS_PC);
  await openServer(page);
  await expect(row(page, "Phones sync on")).toContainText(/Home Wi-Fi$/);
  await expect(row(page, "Disk encryption")).toHaveCount(0);
  api.status = {
    ...api.status,
    home_network: false,
    disk_encrypted: false,
    leaves: [{ id: "tailscale", on: true }],
  };
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row(page, "Phones sync on")).toContainText(/Tailscale$/);
  await expect(row(page, "Disk encryption")).toContainText("Off");
});

test("backups are set up in place, and the first one is followed", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 1120, height: 760 });
  api.newServer({ setUp: true });
  await sameKey(page);
  await open("", ON_SERVERS_PC);
  await openServer(page);
  await button(page, "Set up").click();
  await expect(page.getByText("D:\\Cairn backup")).toBeVisible();
  await expect(button(page, "Set up")).toBeDisabled();
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("backups-set-up.png", {
    fullPage: true,
  });

  await button(page, "Cancel").click();
  await expect(page.getByText("Backups are off")).toBeVisible();
  await button(page, "Set up").click();
  const key = await page.locator(".recovery-key").textContent();
  await page.getByRole("checkbox", { name: "I saved the key" }).click();

  await page.route(`${LOCAL}/api/backups`, (route) => route.abort());
  await button(page, "Set up").click();
  await expect(page.getByRole("alert")).toHaveText("Can't reach the server");
  await page.unroute(`${LOCAL}/api/backups`);
  await button(page, "Set up").click();
  await expect(row(page, "Last backup")).toContainText("Running…");
  await expect(row(page, "Folder")).toContainText("D:\\Cairn backup");
  expect(sent(api, "setBackups")).toEqual([{ folder: "D:\\Cairn backup", key }]);
  await expect(page.locator(".recovery-key")).toHaveCount(0);

  // Without waiting for the minute's refresh.
  api.setBackups({ running: false, last_at: "2026-12-14T19:59:00.000Z" });
  await expect(row(page, "Last backup")).toContainText("Today, 2:59 PM");
});

test("another folder is used as soon as it's picked", async ({ page, open, api }) => {
  await open("", ON_SERVERS_PC);
  await openServer(page);
  const folder = row(page, "Folder");
  // Cancelled.
  await folder.getByRole("button", { name: "Change" }).click();
  await expect(folder.getByRole("button", { name: "Change" })).toBeEnabled();
  expect(sent(api, "setBackups")).toEqual([]);

  await picked(page, { path: "E:\\Stuff\\Cairn backup", same_disk: false });
  await failWith(page, "prepare_backup_folder", "not_allowed");
  await folder.getByRole("button", { name: "Change" }).click();
  await expect(folder.getByRole("alert")).toHaveText(
    "Cairn can't write to that folder. Choose another.",
  );
  await expect(folder).toContainText("D:\\Cairn backup");
  await failWith(page, "prepare_backup_folder", null);

  const works = api.handler("setBackups");
  api.on("setBackups", () => {
    throw new MockError(409, "folder_has_backups");
  });
  await folder.getByRole("button", { name: "Change" }).click();
  await expect(folder.getByRole("alert")).toHaveText(
    "That folder has backups with another key. Choose another.",
  );
  api.on("setBackups", works);

  await folder.getByRole("button", { name: "Change" }).click();
  await expect(folder).toContainText("E:\\Stuff\\Cairn backup");
  await expect(folder.getByRole("alert")).toHaveCount(0);
  await expect(row(page, "Last backup")).toContainText("Running…");
  // A move leaves the key out.
  expect(sent(api, "setBackups").at(-1)).toEqual({ folder: "E:\\Stuff\\Cairn backup" });

  await picked(page, { path: "C:\\Cairn backup", same_disk: true });
  await folder.getByRole("button", { name: "Change" }).click();
  await expect(folder).toContainText("C:\\Cairn backup");
  await expect(folder).toContainText("This is the same drive as Cairn");
  const prepared = (await tauriCalls(page)).filter((c) => c.cmd === "prepare_backup_folder");
  expect(prepared.at(-1)?.args).toEqual({ path: "C:\\Cairn backup" });
});

test("the key is shown, copied and hidden", async ({ page, open, api }) => {
  await open("", ON_SERVERS_PC);
  await openServer(page);
  const key = row(page, "Recovery key");
  const works = api.handler("recoveryKey");
  api.on("recoveryKey", () => {
    throw new MockError(500, "internal");
  });
  await key.getByRole("button", { name: "Show" }).click();
  await expect(key).toContainText("Couldn't load the key");
  api.on("recoveryKey", works);
  await key.getByRole("button", { name: "Show" }).click();
  await expect(key).toContainText(api.recoveryKey!);
  await expect(key).not.toContainText("Couldn't load the key");
  await page.mouse.move(0, 0);
  await expect(section(page, "Backups")).toHaveScreenshot("backups-key.png");
  await key.getByRole("button", { name: "Copy" }).click();
  await expect(key.getByRole("button", { name: "Copied" })).toBeVisible();
  // By the shell, which keeps it out of the clipboard's history.
  expect(await copied(page)).toEqual([api.recoveryKey]);
  await key.getByRole("button", { name: "Hide" }).click();
  await expect(key).not.toContainText(api.recoveryKey!);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(api.recoveryKey!);
});

test("backups that are set up on the server itself are only shown", async ({ page, open, api }) => {
  api.setBackups({ state: "fixed", folder: "D:\\Backup" });
  await open("", ON_SERVERS_PC);
  await openServer(page);
  await expect(section(page, "Backups").locator(".settings-row")).toHaveCount(2);
  await expect(row(page, "Folder")).toContainText("D:\\Backup");
  await expect(section(page, "Backups").getByRole("button")).toHaveCount(0);

  // Somewhere that isn't a folder.
  api.setBackups({ folder: null });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(section(page, "Backups").locator(".settings-row")).toHaveCount(1);
});

test("on another PC the folder and the key stay out of reach", async ({ page, open, api }) => {
  await open();
  await openServer(page);
  await expect(row(page, "Folder")).toContainText("D:\\Cairn backup");
  await expect(row(page, "Recovery key")).toHaveCount(0);
  await expect(section(page, "Backups").getByRole("button")).toHaveCount(0);

  api.setBackups({ state: "off", folder: null, last_at: null });
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("Backups are off")).toBeVisible();
  await expect(section(page, "Backups").getByRole("button")).toHaveText(["Don't remind me"]);
});

test("a server from before it could be asked has no Server page", async ({ page, open, api }) => {
  api.on("serverStatus", () => {
    throw new MockError(404, "not_found");
  });
  await open("", ON_SERVERS_PC);
  await button(page, "Settings").click();
  await settle(page);
  await expect(groups(page).getByRole("button")).toHaveText([
    "Day and check-ins",
    "Basics",
    "Breaks",
    "Games",
    "Calendar",
    "This PC",
    "Devices",
  ]);
});
