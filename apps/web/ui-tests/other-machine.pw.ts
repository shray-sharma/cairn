// A server in a container on another machine (SPEC 6): its setup, and what Settings shows of it. The
// page that connects this PC is in pairing.pw.ts.
import type { Page } from "@playwright/test";
import {
  copied,
  expect,
  failWith,
  ON_ANOTHER_PC,
  sameKey,
  settle,
  tauriCalls,
  test,
} from "./fixture.ts";
import { device, MockError, NOW, type MockApi } from "./mock-api.ts";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const section = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const row = (page: Page, name: string) => page.locator(".settings-row", { hasText: name });
const title = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
const sent = (api: MockApi, name: string) =>
  api.requests.filter((r) => r.name === name).map((r) => r.body);

async function openPage(page: Page, name: string): Promise<void> {
  await button(page, "Settings").click();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name }).click();
  await still(page);
}

/** Through the questions as they start, and what comes `between` them and the shortcuts. */
async function toShortcuts(page: Page, between?: () => Promise<void>): Promise<void> {
  await button(page, "Next").click();
  await button(page, "Next").click();
  await button(page, "Skip").click();
  await button(page, "Next").click();
  await between?.();
  await expect(title(page, "Shortcuts")).toBeVisible();
}

async function still(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await settle(page);
}

test("the setup has every page, and says where things stay", async ({ page, open, api }) => {
  await sameKey(page);
  api.newServer({ google: true });
  api.container();
  await open("", ON_ANOTHER_PC);
  await expect(title(page, "Your usual day")).toBeVisible();
  await expect(
    page.getByText("What you write stays on your server and your devices."),
  ).toBeVisible();
  await toShortcuts(page, async () => {
    await expect(title(page, "Google Calendar")).toBeVisible();
    await expect(page.getByText("The sign-in stays between your server and Google.")).toBeVisible();
    await button(page, "Later").click();
  });
  await button(page, "Next").click();

  // There's one folder, chosen on the server.
  await expect(title(page, "Backups")).toBeVisible();
  await expect(page.getByText("./backups on the server")).toBeVisible();
  await expect(button(page, "Choose")).toHaveCount(0);
  await still(page);
  await expect(page).toHaveScreenshot("setup-backups.png", { fullPage: true });
  await page.getByRole("checkbox", { name: "I saved the key" }).check();
  api.on("setBackups", () => {
    throw new MockError(409, "folder_has_backups");
  });
  await button(page, "Next").click();
  await expect(page.getByRole("alert")).toHaveText(
    "That folder has backups with another key. Set another one as CAIRN_BACKUPS in .env on the server.",
  );
  api.on("setBackups", () => api.status.backups);
  await button(page, "Next").click();
  expect(sent(api, "setBackups").at(-1)).toEqual({
    folder: "/backups",
    key: expect.any(String) as unknown,
  });
  // Nothing was made on this PC, or looked for.
  const shell = (await tauriCalls(page)).map((c) => c.cmd);
  expect(shell).not.toContain("prepare_backup_folder");
  expect(shell).not.toContain("suggest_backup_folder");

  await expect(title(page, "Your phone")).toBeVisible();
  await expect(
    page.getByText("The phone works anywhere and syncs with your server on your home Wi-Fi."),
  ).toBeVisible();
  await expect(page.getByText("The phone has to be on your home Wi-Fi.")).toBeVisible();
  // Whether Windows trusts this PC's network says nothing about the server's.
  expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("phone_network");
  await button(page, "Set up").click();
  await still(page);
  await expect(page).toHaveScreenshot("setup-phone.png", { fullPage: true });
});

test("the setup without a folder for backups", async ({ page, open, api }) => {
  api.newServer();
  api.container();
  api.status.backups.only_folder = null;
  await open("", ON_ANOTHER_PC);
  await toShortcuts(page);
  await button(page, "Next").click();
  await expect(title(page, "Backups")).toBeVisible();
  await expect(page.getByText("The server has no folder for backups")).toBeVisible();
  await button(page, "Next").click();
  await expect(title(page, "Your phone")).toBeVisible();
});

test("Google sends the browser back to this PC", async ({ page, open, api }) => {
  api.newServer({ setUp: true, google: true });
  api.container();
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Calendar");
  await button(page, "Connect").click();
  await expect(page.getByText("Finish signing in in your browser.")).toBeVisible();
  expect(api.requests.filter((r) => r.name === "connectCalendar").map((r) => r.query)).toEqual([
    "?port=50123",
  ]);
});

test("Settings: the server, its backups and its key", async ({ page, open, api }) => {
  api.container();
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Server");
  await expect(section(page, "Server")).toContainText("Connected over your home network");
  await expect(row(page, "Folder")).toContainText("./backups on the server");
  await expect(button(page, "Change")).toHaveCount(0);
  // Never shown here again: only on the server itself.
  await expect(button(page, "Show")).toHaveCount(0);
  await row(page, "Recovery key").getByRole("button", { name: "Copy" }).click();
  expect(await copied(page, "copy_text")).toEqual(["docker exec cairn key"]);
  await still(page);
  await expect(page).toHaveScreenshot("server.png", { fullPage: true });
  expect(sent(api, "recoveryKey")).toEqual([]);
});

test("Settings: away from home, and with backups off", async ({ page, open, api }) => {
  api.newServer({ setUp: true });
  api.container();
  await open("", { ...ON_ANOTHER_PC, server_is_away: true });
  await openPage(page, "Server");
  await expect(section(page, "Server")).toContainText("Connected away from home");
  await button(page, "Set up").click();
  await expect(page.getByText("./backups on the server")).toBeVisible();
  await page.getByRole("checkbox", { name: "I saved the key" }).check();
  await button(page, "Set up").click();
  await expect(row(page, "Last backup")).toBeVisible();
  expect(sent(api, "setBackups")).toHaveLength(1);
});

test("Settings: backups are off, and there's no folder for them", async ({ page, open, api }) => {
  api.newServer({ setUp: true });
  api.container();
  api.status.backups.only_folder = null;
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Server");
  await expect(row(page, "Backups are off")).toContainText("The server has no folder for them");
  await expect(button(page, "Set up")).toHaveCount(0);
});

test("add a PC: the address and the code that the camera's link has", async ({
  page,
  open,
  api,
}) => {
  api.container();
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Devices");
  await button(page, "Add a device").click();
  const add = section(page, "Add a device");
  await expect(add.getByRole("img")).toBeVisible();
  await expect(add).toContainText("The phone has to be on your home Wi-Fi.");
  await button(page, "Connect a PC instead").click();
  const pc = section(page, "Add a PC");
  await expect(pc).toContainText("My server is on another machine");
  await pc.getByRole("button", { name: "Copy the server's address" }).click();
  await pc.getByRole("button", { name: "Copy the pairing code" }).click();
  expect(await copied(page, "copy_text")).toEqual(["192.168.1.50", "K7QM-4XRT-9GHP"]);
  await expect(add).toHaveCount(0);
  await still(page);
  await expect(page).toHaveScreenshot("add-pc.png", { fullPage: true });
  // The one code is for both ways.
  expect(sent(api, "createPairingCode")).toEqual([]);

  api.devices = [device("laptop-0002", "NEW-LAPTOP", "desktop", 0), ...api.devices];
  await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
  await expect(pc).toBeHidden();
});

test("a PC that may not manage the server gets a code to type", async ({ page, open, api }) => {
  // One on Windows up to 1.7.0.
  api.server = { ...api.server, can_manage: false };
  api.on("createPairingCode", () => ({
    code: "K7QM-4XRT-9GHP",
    expires_at: new Date(NOW.getTime() + 60_000).toISOString(),
  }));
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Devices");
  await expect(section(page, "Away from home")).toHaveCount(0);
  await button(page, "Add a device").click();
  await expect(section(page, "Add a PC")).toContainText("192.168.1.50");
  await expect(section(page, "Add a PC")).toContainText("K7QM-4XRT-9GHP");
});

test.describe("a server on another Windows PC", () => {
  test("is set up from here, but for its backups", async ({ page, open, api }) => {
    api.newServer();
    api.miniPc();
    await open("", ON_ANOTHER_PC);
    await toShortcuts(page);
    await button(page, "Next").click();
    await expect(title(page, "Your phone")).toBeVisible();
  });

  test("Settings: everything but the backups' folder and key", async ({ page, open, api }) => {
    api.newServer({ setUp: true, google: true });
    api.miniPc();
    await open("", ON_ANOTHER_PC);
    await openPage(page, "Server");
    await expect(row(page, "Backups are off")).toContainText(
      "Set them up in Cairn on the server's PC",
    );
    await expect(button(page, "Set up")).toHaveCount(0);
    const pages = page.getByRole("navigation", { name: "Settings" });
    await pages.getByRole("button", { name: "Calendar" }).click();
    await expect(button(page, "Connect")).toBeVisible();
    await pages.getByRole("button", { name: "Devices" }).click();
    const away = section(page, "Away from home");
    await expect(away.getByRole("button", { name: "Set up" })).toBeVisible();
    await button(page, "Add a device").click();
    await expect.poll(() => sent(api, "createPhoneLink")).toHaveLength(1);
  });
});

test("syncing away from home: its address is typed, and checked", async ({ page, open, api }) => {
  api.container();
  api.tailscale = null;
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Devices");
  const away = section(page, "Away from home");
  await expect(away).toContainText("Without it, your devices only sync at home.");
  await away.getByRole("button", { name: "Set up" }).click();
  await expect(away.locator("code")).toHaveText("tailscale serve --bg 4180");
  await expect(away.getByRole("button", { name: "Get Tailscale" })).toBeVisible();
  await still(page);
  await expect(page).toHaveScreenshot("away-steps.png", { fullPage: true });

  const address = away.getByLabel("Address");
  const save = away.getByRole("button", { name: "Save" });
  await expect(save).toBeDisabled();
  await address.fill("http://home-server.tailnet.ts.net");
  await save.click();
  await expect(away.getByRole("alert")).toHaveText("Check the address");
  await page.evaluate(() => (window.cairnTauri!.overrides.server_answers_at = false));
  await address.fill("home-server.tailnet.ts.net");
  await save.click();
  await expect(away.getByRole("alert")).toHaveText("Your server doesn't answer at that address");
  await failWith(page, "server_answers_at", "no way to the server");
  await save.click();
  await expect(away.getByRole("alert")).toHaveText("Can't reach the server");
  expect(sent(api, "setTailscale")).toEqual([]);

  await failWith(page, "server_answers_at", null);
  await page.evaluate(() => (window.cairnTauri!.overrides.server_answers_at = true));
  await address.press("Enter");
  await expect(away).toContainText("Your devices also sync away from home");
  await expect(away).toContainText("It needs Tailscale turned on.");
  expect(sent(api, "setTailscale")).toEqual([{ url: "https://home-server.tailnet.ts.net" }]);
  await away.getByRole("button", { name: "Turn off" }).click();
  await expect(away.getByRole("button", { name: "Set up" })).toBeVisible();

  // Someone's own domain needs no Tailscale.
  await away.getByRole("button", { name: "Set up" }).click();
  await away.getByLabel("Address").fill("cairn.example.com");
  await away.getByRole("button", { name: "Save" }).click();
  await expect(away).toContainText("Each one finds out at its next sync at home.");
  await expect(away).not.toContainText("Tailscale");
});

test("the narrowest window fits the steps", async ({ page, open, api }) => {
  await page.setViewportSize({ width: 760, height: 520 });
  api.container();
  await open("", ON_ANOTHER_PC);
  await openPage(page, "Devices");
  const away = section(page, "Away from home");
  await away.getByRole("button", { name: "Set up" }).click();
  expect(await away.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
});

test("without the server, its page says so in plain words", async ({ page, open, api }) => {
  api.container();
  await open("", ON_ANOTHER_PC);
  await expect(section(page, "Calendar")).toBeVisible();
  await failWith(page, "server_request", "no way to the server");
  await openPage(page, "Server");
  await expect(page.getByText("Couldn't load: the server can't be reached")).toBeVisible();
});
