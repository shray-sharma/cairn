// Connecting Google Calendar (SPEC 4.10): the card in Settings and in setup, for every way a
// sign-in can end, and that every window hears of it.
import type { Page } from "@playwright/test";
import {
  expect,
  failWith,
  ON_SERVERS_PC,
  pairedWith,
  settle,
  tauriCalls,
  test,
} from "./fixture.ts";
import { TAILNET, type MockApi } from "./mock-api.ts";

test.use({ viewport: { width: 1120, height: 760 } });

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nav = (page: Page) => page.getByRole("navigation", { name: "Settings" });
const card = (page: Page) => page.getByRole("region", { name: "Google Calendar" });
const pictures = (page: Page) => card(page).locator(".google-page");
/** The links that were opened in the browser. */
const opened = async (page: Page) =>
  (await tauriCalls(page))
    .filter((c) => c.cmd === "open_sign_in")
    .map((c) => (c.args as { url: string }).url);
const told = async (page: Page) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "emit:data-changed").length;
/** What the shell tells every window when another one or another device changed something. */
const hears = (page: Page) =>
  page.evaluate(() => void window.dispatchEvent(new Event("tauri:data-changed")));

/** A server that could have a calendar, with everything else as it is. */
const without = (api: MockApi) => api.connectGoogle(false);

async function toCalendar(page: Page): Promise<void> {
  await button(page, "Settings").click();
  await nav(page).getByRole("button", { name: "Calendar" }).click();
  await expect(card(page)).toBeVisible();
}
const still = async (page: Page) => {
  await page.mouse.move(0, 0);
  await settle(page);
};

test("connecting: what Google will show, the browser, and events without a restart", async ({
  page,
  open,
  api,
}) => {
  without(api);
  await open("", ON_SERVERS_PC);
  await expect(page.getByText("Dentist")).toHaveCount(0);
  await toCalendar(page);
  await expect(card(page)).toContainText("Not connected");
  await expect(card(page).getByRole("listitem")).toHaveText([
    /Choose Advanced\.$/,
    /Go on to Cairn\.$/,
    /Tick all boxes shown\.$/,
  ]);
  // Only to look at.
  await expect(pictures(page)).toHaveCount(3);
  for (const picture of await pictures(page).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one after another is quick enough
    await expect(picture).toHaveAttribute("aria-hidden", "true");
  }
  await still(page);
  await expect(page).toHaveScreenshot("not-connected.png");

  await button(page, "Connect").click();
  await expect(card(page)).toContainText("Finish signing in in your browser.");
  await still(page);
  await expect(page).toHaveScreenshot("waiting.png");
  // The tab was closed: another link, not the old one.
  await button(page, "Open again").click();
  await expect.poll(async () => new Set(await opened(page)).size).toBe(2);

  const before = await told(page);
  api.signInEnds();
  await expect(card(page)).toContainText("Connected as Personal");
  await expect(pictures(page)).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Show events from" })).toBeVisible();
  await expect.poll(() => told(page)).toBeGreaterThan(before);

  await button(page, "Back").click();
  await expect(page.getByText("Dentist").first()).toBeVisible();
});

test("a sign-in that didn't work says why, and can be tried again", async ({ page, open, api }) => {
  without(api);
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  for (const [problem, says] of [
    ["cancelled", "The sign-in was cancelled"],
    ["missing_permission", "Google needs both boxes ticked. Connect again."],
    ["failed", "Google sign-in failed. Try again."],
  ] as const) {
    /* oxlint-disable no-await-in-loop -- one sign-in after another */
    await button(page, "Connect").click();
    await expect(card(page)).toContainText("Finish signing in in your browser.");
    // How the last one ended is over with.
    await expect(card(page).locator(".error")).toHaveCount(0);
    api.signInEnds(problem);
    await expect(card(page).locator(".error")).toHaveText(says);
    await expect(card(page)).toContainText("Not connected");
    await expect(button(page, "Connect")).toBeVisible();
    await still(page);
    await expect(card(page)).toHaveScreenshot(`${problem.replace("_", "-")}.png`);
    /* oxlint-enable no-await-in-loop */
  }
  expect(await told(page)).toBe(3);
  await button(page, "Back").click();
  await expect(page.getByText("0 of 2 picks done", { exact: true })).toBeVisible();
  await expect(page.getByText("Dentist")).toHaveCount(0);
});

test("a browser that doesn't open", async ({ page, open, api }) => {
  without(api);
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  await failWith(page, "open_sign_in", "Couldn't open the browser");
  await button(page, "Connect").click();
  await expect(card(page).locator(".error")).toHaveText("Couldn't open Google's sign-in");
  await failWith(page, "open_sign_in", null);
  await button(page, "Connect").click();
  await expect(card(page)).toContainText("Finish signing in in your browser.");
});

test("connected: Disconnect asks first, and takes the events along", async ({
  page,
  open,
  api,
}) => {
  await open("", ON_SERVERS_PC);
  await expect(page.getByText("Dentist").first()).toBeVisible();
  await toCalendar(page);
  await button(page, "Disconnect").click();
  await expect(card(page)).toContainText("Disconnect Google Calendar?");
  await still(page);
  await expect(card(page)).toHaveScreenshot("disconnect.png");
  await button(page, "No").click();
  await expect(card(page)).toContainText("Connected as Personal");
  expect(api.requests.some((r) => r.name === "disconnectCalendar")).toBe(false);

  await button(page, "Disconnect").click();
  await button(page, "Yes").click();
  await expect(card(page)).toContainText("Not connected");
  await expect(button(page, "Connect")).toBeVisible();
  await expect(page.getByRole("region", { name: "Show events from" })).toHaveCount(0);
  await expect.poll(() => told(page)).toBeGreaterThan(0);
  // It stays possible, and nothing goes there any more.
  await nav(page).getByRole("button", { name: "Server" }).click();
  const leaves = page.getByRole("region", { name: "What leaves your server" });
  await expect(leaves).toContainText("Claude");
  await expect(leaves).not.toContainText("Google Calendar");
  await button(page, "Back").click();
  await expect(page.getByText("0 of 2 picks done", { exact: true })).toBeVisible();
  await expect(page.getByText("Dentist")).toHaveCount(0);
});

test("a Disconnect that doesn't get there leaves it connected", async ({ page, open }) => {
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  await page.route("**/api/calendar/disconnect", (route) => route.abort());
  await button(page, "Disconnect").click();
  await button(page, "Yes").click();
  await expect(page.getByText(/^Couldn't disconnect: /)).toBeVisible();
  await expect(card(page)).toContainText("Connected as Personal");
});

test("an expired sign-in: Reconnect, with its own reason if that doesn't work", async ({
  page,
  open,
  api,
}) => {
  api.google = { needs_reauth: true };
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  await expect(card(page).locator(".error")).toHaveText("Google sign-in expired");
  await still(page);
  await expect(page).toHaveScreenshot("expired.png");
  await button(page, "Reconnect").click();
  await expect(button(page, "Open again")).toBeVisible();
  api.signInEnds("missing_permission");
  await expect(card(page).locator(".error")).toHaveText([
    "Google sign-in expired",
    "Google needs both boxes ticked. Connect again.",
  ]);
  await button(page, "Reconnect").click();
  await expect(button(page, "Open again")).toBeVisible();
  api.signInEnds();
  await expect(card(page)).toContainText("Connected as Personal");
});

test("a server without a Google client takes one here", async ({ page, open, api }) => {
  without(api);
  api.server = { ...api.server, calendar_available: false };
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  await expect(card(page)).toContainText("Not set up");
  await expect(button(page, "Connect")).toHaveCount(0);
  await expect(button(page, "Save")).toBeDisabled();
  await button(page, "How to get one").click();
  expect((await tauriCalls(page)).some((c) => c.cmd === "open_google_client_help")).toBe(true);

  await page.getByLabel("Client ID").fill("made-up");
  await page.getByLabel("Client secret").fill(" made-up-secret ");
  await button(page, "Save").click();
  await expect(card(page).locator(".error")).toHaveText(
    "A client ID ends in .apps.googleusercontent.com",
  );
  await still(page);
  await expect(page).toHaveScreenshot("client.png");
  await page.getByLabel("Client ID").fill("made-up.apps.googleusercontent.com");
  await button(page, "Save").click();
  expect(api.requests.findLast((r) => r.name === "putCalendarClient")?.body).toEqual({
    client_id: "made-up.apps.googleusercontent.com",
    client_secret: "made-up-secret",
  });
  await expect(card(page)).toContainText("Not connected");
  await expect(button(page, "Connect")).toBeVisible();
  await expect(pictures(page)).toHaveCount(3);

  // It had a typo: another one, or not after all.
  await button(page, "Change").click();
  await expect(pictures(page)).toHaveCount(0);
  await button(page, "Cancel").click();
  await expect(button(page, "Change")).toBeVisible();
  await still(page);
  await expect(card(page)).toHaveScreenshot("client-entered.png");
});

test("on another PC a missing Google client isn't asked for", async ({ page, open, api }) => {
  without(api);
  api.server = { ...api.server, calendar_available: false };
  await open("", pairedWith(TAILNET));
  await button(page, "Settings").click();
  await expect(nav(page).getByRole("button", { name: "Basics" })).toBeVisible();
  await expect(nav(page).getByRole("button", { name: "Calendar" })).toHaveCount(0);
});

test("on another PC it says where to connect, and has no button", async ({ page, open, api }) => {
  without(api);
  // What became of it is for the PC it was tried on.
  api.signInEnds("cancelled");
  await open("", pairedWith(TAILNET));
  await toCalendar(page);
  await expect(card(page)).toContainText("Not connected");
  await expect(card(page)).toContainText("Connect it in Cairn on DESKTOP-7Q2K.");
  await expect(card(page).locator(".error")).toHaveCount(0);
  await expect(card(page).getByRole("button")).toHaveCount(0);
  await expect(pictures(page)).toHaveCount(0);
  await still(page);
  await expect(card(page)).toHaveScreenshot("other-pc.png");

  api.connectGoogle(true);
  api.google = { needs_reauth: true };
  await hears(page);
  await expect(card(page).locator(".error")).toHaveText("Google sign-in expired");
  await expect(card(page)).toContainText("Connect it in Cairn on DESKTOP-7Q2K.");
  await expect(card(page).getByRole("button")).toHaveCount(0);
  await still(page);
  await expect(card(page)).toHaveScreenshot("other-pc-expired.png");

  // What shows can be chosen anywhere, and so can ending it.
  api.connectGoogle(true);
  await hears(page);
  await expect(card(page)).toContainText("Connected as Personal");
  await expect(button(page, "Disconnect")).toBeVisible();
  await expect(page.getByRole("region", { name: "Show events from" })).toBeVisible();
});

test("other windows hear of it: Glance has events once one is connected", async ({
  page,
  open,
  api,
}) => {
  // Agenda shows only the days that fit whole.
  await page.setViewportSize({ width: 360, height: 1200 });
  without(api);
  await open("glance");
  const agenda = page.getByRole("region", { name: "Agenda" });
  await expect(page.getByRole("region", { name: "Note" })).toBeVisible();
  await expect(agenda).toHaveCount(0);
  api.connectGoogle(true);
  await hears(page);
  await expect(agenda).toBeVisible();
  api.connectGoogle(false);
  await hears(page);
  await expect(agenda).toHaveCount(0);
});

test("a plan that's open on another PC gets the events too", async ({ page, open, api }) => {
  without(api);
  await open("", pairedWith(TAILNET));
  await expect(page.getByText("0 of 2 picks done", { exact: true })).toBeVisible();
  await expect(page.getByText("Dentist")).toHaveCount(0);
  api.connectGoogle(true);
  await hears(page);
  await expect(page.getByText("Dentist").first()).toBeVisible();
});

test("a server from before that was told apart: its one answer is for both", async ({
  page,
  open,
  api,
}) => {
  const { calendar_available: _was, ...older } = api.server;
  api.server = older;
  await open("", ON_SERVERS_PC);
  await expect(page.getByText("Dentist").first()).toBeVisible();
  await toCalendar(page);
  api.server = { ...older, extras: { ...older.extras, calendar: false } };
  await hears(page);
  await expect(nav(page).getByRole("button", { name: "Calendar" })).toHaveCount(0);
});

test("in the smallest window the pictures wrap, and all of it can be read", async ({
  page,
  open,
  api,
}) => {
  await page.setViewportSize({ width: 760, height: 520 });
  without(api);
  await open("", ON_SERVERS_PC);
  await toCalendar(page);
  await still(page);
  await expect(card(page)).toHaveScreenshot("small.png");
  for (const picture of await pictures(page).all()) {
    // oxlint-disable-next-line no-await-in-loop -- one after another is quick enough
    expect(await picture.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(760);
});
