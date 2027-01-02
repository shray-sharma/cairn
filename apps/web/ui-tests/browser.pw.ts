// Cairn in a browser, from the server itself, without the desktop app (SPEC 4.18).
import type { ScheduleSlot } from "@cairn/shared";
import type { FrameLocator, Page } from "@playwright/test";
import { expect, quiet, showServersPort, test } from "./fixture.ts";
import { BROWSER_CODE, NOW, TODAY } from "./mock-api.ts";

test.use({
  inBrowser: true,
  viewport: { width: 1120, height: 700 },
  permissions: ["microphone"],
  userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

/** The same pages at another name, which Chromium takes for this PC too. */
const AWAY = `http://nas.localhost:${process.env.CAIRN_UI_PORT ?? "5198"}`;
const HASH = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const AFTERNOON: ScheduleSlot = {
  slot: "afternoon",
  logical_date: TODAY,
  at: NOW.toISOString(),
  expires_at: "2026-12-14T21:30:00.000Z",
};

/** Not due for hours. */
const EVENING: ScheduleSlot = {
  slot: "evening",
  logical_date: TODAY,
  at: "2026-12-15T02:00:00.000Z",
  expires_at: "2026-12-15T03:30:00.000Z",
};

/** The notifications that the page has sent, with what a click on each does. */
type Sent = { title: string; body: string; closed: boolean; click: () => void };
declare global {
  interface Window {
    sent: Sent[];
  }
}

/** Chromium without a screen shows none, so they're written down. */
const noteNotifications = (page: Page, answer: "granted" | "denied" | "default") =>
  page.context().addInitScript((given) => {
    window.sent = [];
    class Noted extends EventTarget {
      static permission = localStorage.getItem("test.permission") ?? "default";
      static async requestPermission() {
        localStorage.setItem("test.permission", given);
        Noted.permission = given;
        return given;
      }
      private readonly own: Sent;
      constructor(title: string, { body = "" }: NotificationOptions = {}) {
        super();
        const click = () => void this.dispatchEvent(new Event("click"));
        this.own = { title, body, closed: false, click };
        window.sent.push(this.own);
      }
      close() {
        this.own.closed = true;
      }
    }
    Object.assign(window, { Notification: Noted });
  }, answer);

const sent = (page: Page) =>
  page.evaluate(() => window.sent.map(({ title, body, closed }) => ({ title, body, closed })));

const nav = (page: Page, name: string) =>
  page.getByRole("navigation", { name: "Pages" }).getByRole("button", { name, exact: true });
/** With Done, or it stays for a while. */
const answer = async (page: Page) => {
  await page.getByRole("button", { name: "Good", exact: true }).click();
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await expect(page.getByText("How's the afternoon?")).toBeHidden();
};
const settings = async (page: Page, name: string) => {
  await nav(page, "Settings").click();
  await page.getByRole("navigation", { name: "Settings" }).getByText(name).click();
};

const capture = (page: Page) => page.frameLocator('iframe[title="Capture"]');
const journal = (page: Page) => page.frameLocator('iframe[title="Journal"]');
const add = async (frame: FrameLocator, text: string) => {
  const field = frame.getByRole("textbox", { name: "Add item" });
  await field.fill(text);
  await field.press("Enter");
};

/** Connect, at Settings > Calendar. */
const openGoogle = async (page: Page) => {
  await settings(page, "Calendar");
  const [google] = await Promise.all([
    page.waitForEvent("popup"),
    page.getByRole("button", { name: "Connect" }).click(),
  ]);
  expect(await google.evaluate(() => window.opener === null)).toBe(true);
  await expect(page.getByText("Finish signing in in the other tab.")).toBeVisible();
};

test.describe("connecting", () => {
  test("with the code from the server", async ({ page, api, open }) => {
    await open();
    await expect(page.getByRole("heading", { name: "Connect this browser" })).toBeVisible();
    await expect(page).toHaveScreenshot("connect.png");

    await page.getByLabel("Code").fill("WRONG");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "Code not accepted. It may be used or expired.",
    );
    await expect(page).toHaveScreenshot("connect-wrong-code.png");

    await page.getByLabel("Code").fill(` ${BROWSER_CODE} `);
    await page.getByRole("button", { name: "Connect" }).click();
    await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
    expect(api.requests.findLast((r) => r.name === "connectBrowser")?.body).toEqual({
      code: BROWSER_CODE,
      name: "Firefox on Linux",
    });
  });

  for (const [what, hash] of [
    ["the server's link", BROWSER_CODE],
    ["a phone's link", `K7QM4XRT.${HASH}`],
  ] as const) {
    test(`with ${what}, at once`, async ({ page, api, open }) => {
      await open(hash);
      await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
      // It can't be used twice, and the address stays in the history.
      expect(new URL(page.url()).hash).toBe("");
      expect(api.requests.filter((r) => r.name === "connectBrowser")).toHaveLength(1);
    });
  }

  test("a used link says so, with its code to change", async ({ page, open }) => {
    await open("AAAA-BBBB-CCCC");
    await expect(page.getByRole("alert")).toHaveText(
      "Code not accepted. It may be used or expired.",
    );
    await expect(page.getByLabel("Code")).toHaveValue("AAAA-BBBB-CCCC");
  });

  test("a link in a tab that has Cairn already", async ({ page, api, open }) => {
    await open();
    await page.evaluate((code) => location.assign(`#${code}`), BROWSER_CODE);
    await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
    // Connected, another link changes nothing.
    await page.evaluate(() => location.assign("#AAAA-BBBB-CCCC"));
    await expect.poll(() => new URL(page.url()).hash).toBe("");
    await quiet(page, api);
    await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
    expect(api.requests.filter((r) => r.name === "connectBrowser")).toHaveLength(1);
  });

  test("removed on another device", async ({ page, api, open }) => {
    api.browserConnected();
    await open();
    await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
    api.browser = { device: null };
    api.change();
    await expect(
      page.getByText("This browser was removed. Connect it again to use Cairn here."),
    ).toBeVisible();
    await expect(page).toHaveScreenshot("connect-removed.png");
  });

  test("an address that isn't encrypted", async ({ page }) => {
    await page.route("http://192.168.1.50:4180/**", async (route) => {
      const url = new URL(route.request().url());
      await route.fulfill({
        response: await route.fetch({
          url: `http://localhost:${process.env.CAIRN_UI_PORT ?? "5198"}${url.pathname}${url.search}`,
        }),
      });
    });
    await page.goto(`http://192.168.1.50:4180/#${BROWSER_CODE}`);
    await expect(page.getByRole("heading", { name: "This address isn't encrypted" })).toBeVisible();
    await expect(page).toHaveScreenshot("not-encrypted.png");
    const asked = page.waitForRequest("https://192.168.1.50:4182/**");
    await page.route("https://192.168.1.50:4182/**", (route) => route.fulfill({ body: "" }));
    await page.getByRole("button", { name: "Open it" }).click();
    await asked;
    expect(new URL(page.url()).hash).toBe(`#${BROWSER_CODE}`);
  });
});

test.describe("connected", () => {
  test.beforeEach(({ api }) => {
    api.container();
    api.browserConnected();
  });

  test("the day, and other devices' changes", async ({ page, api, open }) => {
    await open();
    await expect(page).toHaveScreenshot("day.png");
    api.tasks[0]!.title = "Changed on the phone";
    api.change();
    await expect(page.getByText("Changed on the phone").first()).toBeVisible();
    // A browser signs in with its cookie.
    expect(await page.evaluate(() => localStorage.getItem("cairn.browser.device"))).toBe(
      "browser-0001",
    );
  });

  test("a request that says it isn't connected", async ({ page, api, open }) => {
    await open();
    api.browser = { device: null };
    // Whatever it asks for next.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Connect this browser" })).toBeVisible();
  });

  test.describe("check-ins", () => {
    test.beforeEach(({ api }) => {
      api.slots = [AFTERNOON];
    });

    test("is asked at the top of the page, and answered", async ({ page, api, open }) => {
      await noteNotifications(page, "granted");
      await open();
      // Opening Cairn is enough.
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      await expect(page.getByText("Get a notification when a check-in is due?")).toBeVisible();
      await page.getByRole("button", { name: "Yes", exact: true }).click();
      await expect(page.getByText("Get a notification when a check-in is due?")).toBeHidden();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("checkin.png");
      // It's being looked at.
      expect(await sent(page)).toEqual([]);

      const basic = page.locator(".inline-checkin").getByRole("button", { name: "Go outside" });
      await basic.click();
      await answer(page);
      const answers = api.requests.filter((r) => r.name === "answerCheckin");
      expect(answers.length).toBeGreaterThan(0);
      // The same answer, however often it's sent.
      const ids = answers.map((r) => (r.body as { answer_id: string }).answer_id);
      expect(new Set(ids).size).toBe(1);
      expect(answers[0]?.body).toMatchObject({ slot: "afternoon", logical_date: TODAY, mood: 4 });
      expect(api.requests.some((r) => r.name === "logBasic")).toBe(true);
    });

    test("a tab that nobody looks at, and that may not notify, leaves it to the phone", async ({
      page,
      api,
      open,
    }) => {
      await page.context().addInitScript(() => {
        document.hasFocus = () => false;
      });
      await open();
      api.change();
      await quiet(page, api);
      expect(api.requests.some((r) => r.name === "claimCheckin")).toBe(false);
      await page.mouse.move(300, 300);
      api.change();
      await expect.poll(() => api.requests.some((r) => r.name === "claimCheckin")).toBe(true);
    });

    test("the line about notifications", async ({ page, api, open }) => {
      api.slots = [EVENING];
      await noteNotifications(page, "granted");
      await open();
      await expect(page.getByText("Get a notification when a check-in is due?")).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("ask-to-notify.png");
      await page.getByRole("button", { name: "No", exact: true }).click();
      await expect(page.getByText("Get a notification when a check-in is due?")).toBeHidden();
      await page.reload();
      await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
      await expect(page.getByText("Get a notification when a check-in is due?")).toBeHidden();
    });

    test("an answer that doesn't arrive", async ({ page, api, open }) => {
      await open();
      await page.mouse.move(300, 300);
      api.change();
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      await page.context().setOffline(true);
      await page.route("**/api/checkins/answer", (route) => route.abort());
      await page.getByRole("button", { name: "Good", exact: true }).click();
      await expect(page.locator(".inline-checkin .error")).toHaveText(/Couldn't save/);
      await expect(page.getByText("How's the afternoon?")).toBeVisible();

      await page.context().setOffline(false);
      await page.unroute("**/api/checkins/answer");
      await answer(page);
    });

    test("an answer that didn't arrive stays on the screen", async ({ page, open }) => {
      await page.clock.install({ time: NOW });
      await open();
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      await page.route("**/api/checkins/answer", (route) => route.abort());
      await page.getByRole("button", { name: "Good", exact: true }).click();
      const error = page.locator(".inline-checkin .error");
      await expect(error).toHaveText(/Couldn't save/);
      // A basic that is saved doesn't take the message away.
      const saved = page.waitForResponse((r) => r.request().method() !== "GET" && r.ok());
      await page.locator(".inline-checkin").getByRole("button", { name: "Go outside" }).click();
      await saved;
      await page.mouse.move(0, 700);
      await page.clock.fastForward("01:30");
      await expect(error).toBeVisible();
      await page.unroute("**/api/checkins/answer");
      await page.getByRole("button", { name: "Good", exact: true }).click();
      await expect(error).toBeHidden();
      await page.mouse.move(0, 700);
      await page.clock.fastForward("01:30");
      await expect(page.getByText("How's the afternoon?")).toBeHidden();
    });

    test("another device has it", async ({ page, api, open }) => {
      api.claimedElsewhere = true;
      await open();
      await page.mouse.move(300, 300);
      api.change();
      await expect.poll(() => api.requests.some((r) => r.name === "claimCheckin")).toBe(true);
      await quiet(page, api);
      await expect(page.getByText("How's the afternoon?")).toBeHidden();
    });

    test("nobody is there: the phone asks after 10 minutes", async ({ page, api, open }) => {
      await page.clock.install({ time: NOW });
      await open();
      await page.mouse.move(300, 300);
      api.change();
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      await page.clock.fastForward("09:30");
      await quiet(page, api);
      expect(api.requests.some((r) => r.name === "releaseCheckin")).toBe(false);
      await page.clock.fastForward("00:45");
      await expect.poll(() => api.requests.some((r) => r.name === "releaseCheckin")).toBe(true);
      await expect(page.getByText("How's the afternoon?")).toBeHidden();
    });

    test("a notification while another window has the keyboard", async ({ page, api, open }) => {
      await page.context().addInitScript(() => {
        localStorage.setItem("test.permission", "granted");
        localStorage.setItem("cairn.browser.notifications", "on");
        document.hasFocus = () => false;
      });
      await noteNotifications(page, "granted");
      await open();
      await expect
        .poll(() => sent(page))
        .toEqual([{ title: "How's the afternoon?", body: "3:00 PM check-in", closed: false }]);
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      await page.getByRole("button", { name: "Good", exact: true }).click();
      await expect.poll(async () => (await sent(page))[0]?.closed).toBe(true);
      expect(api.requests.filter((r) => r.name === "claimCheckin")).toHaveLength(1);
    });

    test("closing the tab gives it back", async ({ page, api, open }) => {
      await open();
      await page.mouse.move(300, 300);
      api.change();
      await expect(page.getByText("How's the afternoon?")).toBeVisible();
      // What's sent as a page closes doesn't come by here, so it isn't really closed.
      await page.evaluate(() => void window.dispatchEvent(new Event("pagehide")));
      await expect.poll(() => api.requests.some((r) => r.name === "releaseCheckin")).toBe(true);
    });
  });

  test.describe("panels", () => {
    test("capture stays while other pages are looked at", async ({ page, api, open }) => {
      await open();
      await nav(page, "Add").click();
      await add(capture(page), "Water the plants");
      await add(capture(page), "Call the bank");
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("capture.png");
      await nav(page, "History").click();
      const titles = capture(page).getByRole("textbox", { name: "Title" });
      await expect(titles).toHaveCount(2);
      // Asked for again, it only takes the keyboard.
      await nav(page, "Add").click();
      await expect(titles.last()).toHaveValue("Call the bank");
      await expect(page.locator("iframe")).toHaveCount(1);

      await page.getByRole("button", { name: "Back" }).click();
      await capture(page).getByRole("button", { name: "Add 2 items" }).click();
      await expect(page.locator("iframe")).toHaveCount(0);
      const saved = api.requests.findIndex((r) => r.name === "confirmCapture");
      expect(api.requests[saved]?.body).toMatchObject({
        items: [{ title: "Water the plants" }, { title: "Call the bank" }],
      });
      // The page under it hears of them.
      await expect.poll(() => api.requests.slice(saved).some((r) => r.name === "today")).toBe(true);
    });

    test("the journal, recorded", async ({ page, api, open }) => {
      await open();
      await nav(page, "New journal entry").click();
      await expect(journal(page).getByRole("button", { name: "Stop" })).toBeEnabled();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("journal-recording.png");
      await journal(page).getByRole("button", { name: "Stop" }).click();
      await expect.poll(() => api.requests.some((r) => r.name === "uploadJournal")).toBe(true);
      await expect(page.locator("iframe")).toHaveCount(0);
    });

    test("the journal, typed, over capture", async ({ page, open }) => {
      await open();
      await nav(page, "Add").click();
      await expect(capture(page).getByRole("textbox", { name: "Add item" })).toBeVisible();
      await nav(page, "New journal entry").click();
      await journal(page).getByRole("button", { name: "Type instead" }).click();
      const text = journal(page).getByRole("textbox");
      await text.fill("A long walk");
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("journal-and-capture.png");
      await text.press("Escape");
      await expect(journal(page).getByText("Discard the entry?")).toBeVisible();
    });

    test("opened by a shortcut of the system", async ({ page, open }) => {
      await open("capture");
      await expect(capture(page).getByRole("textbox", { name: "Add item" })).toBeFocused();
      await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
      expect(new URL(page.url()).hash).toBe("");
    });
  });

  test.describe("Glance", () => {
    test("in a window of its own", async ({ page, open }) => {
      await open();
      const [glance] = await Promise.all([page.waitForEvent("popup"), nav(page, "Glance").click()]);
      await expect(glance.getByRole("button", { name: "Open Cairn" })).toBeVisible();
      expect(glance.url()).toMatch(/\/#glance$/);
      expect(glance.viewportSize()).toMatchObject({ width: 360 });
    });

    test("what a browser can know", async ({ page, api, open }) => {
      await page.setViewportSize({ width: 360, height: 760 });
      await open("glance");
      await expect(page).toHaveScreenshot("glance.png");
      await expect(page.getByRole("button", { name: "Hide" })).toHaveCount(0);
      api.tasks[0]!.title = "Changed on the phone";
      api.change();
      await expect(page.getByText("Changed on the phone").first()).toBeVisible();
      await page.getByRole("button", { name: "Journal" }).click();
      await expect(
        page.frameLocator('iframe[title="Journal"]').getByRole("button", { name: "Type instead" }),
      ).toBeVisible();
    });
  });

  test.describe("Settings", () => {
    test("This browser", async ({ page, open }) => {
      await noteNotifications(page, "granted");
      await page.context().grantPermissions(["clipboard-read", "clipboard-write", "microphone"]);
      await open();
      await settings(page, "This browser");
      await expect(page.getByText("Connected as Firefox on Linux")).toBeVisible();
      await page.mouse.move(0, 0);
      await showServersPort(page);
      await expect(page).toHaveScreenshot("settings-browser.png");
      const pages = page.getByRole("navigation", { name: "Settings" });
      await expect(pages.getByText("Breaks")).toHaveCount(0);
      await expect(pages.getByText("Games")).toHaveCount(0);

      await page.getByRole("switch", { name: "Check-ins" }).click();
      await expect(page.getByRole("switch", { name: "Check-ins" })).toBeChecked();
      await page.getByRole("button", { name: "Copy Glance's address" }).click();
      await expect(page.getByText("Copied")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
        `${new URL(page.url()).origin}/#glance`,
      );
    });

    test("notifications that the browser blocks", async ({ page, open }) => {
      await noteNotifications(page, "denied");
      await open();
      await settings(page, "This browser");
      await page.getByRole("switch", { name: "Check-ins" }).click();
      await expect(page.getByRole("switch", { name: "Check-ins" })).toBeDisabled();
      await expect(page.getByText(/^Your browser blocks them/)).toBeVisible();
    });

    test("Disconnect", async ({ page, api, open }) => {
      await open();
      await settings(page, "This browser");
      await page.getByRole("button", { name: "Disconnect", exact: true }).click();
      await expect(page.getByText("Disconnect this browser?")).toBeVisible();
      await page.getByRole("button", { name: "Yes" }).click();
      await expect(page.getByRole("heading", { name: "Connect this browser" })).toBeVisible();
      await expect(page.getByText("This browser was removed")).toHaveCount(0);
      expect(api.requests.some((r) => r.name === "disconnectBrowser")).toBe(true);
    });

    test("Day and check-ins has nothing of the PC's", async ({ page, open }) => {
      await open();
      await settings(page, "Day and check-ins");
      await expect(page.getByText("Day ends at")).toBeVisible();
      await expect(page.getByText("Show today on first use of the PC")).toHaveCount(0);
    });
  });

  test.describe("a newer version for the server", () => {
    test.beforeEach(async ({ page }) => {
      await page.context().route("https://api.github.com/**", (route) =>
        route.fulfill({
          json: { tag_name: "v1.1.0" },
          headers: { "access-control-allow-origin": "*" },
        }),
      );
    });

    test("the line and Settings say so", async ({ page, api, open }) => {
      await open();
      await expect(page.getByText("Cairn 1.1.0 is available for your server")).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("update.png");
      await page.getByRole("button", { name: "Update", exact: true }).click();
      await expect(page.getByText("docker compose up -d --pull always")).toBeVisible();
      await expect(
        page.getByText("It asks GitHub, which sees this computer's IP address."),
      ).toBeVisible();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot("settings-server.png", { fullPage: true });
      await quiet(page, api);
    });

    test("not for a server that the app updates", async ({ page, api, open }) => {
      api.server = { ...api.server, in_container: false };
      await open();
      await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
      await quiet(page, api);
      await expect(page.getByText(/is available/)).toHaveCount(0);
      await settings(page, "Server");
      await expect(page.getByText("Check for updates every day")).toHaveCount(0);
    });
  });

  test("the first setup", async ({ page, api, open }) => {
    api.newServer({ google: true });
    api.container();
    api.browserConnected();
    await open();
    const title = (name: string) =>
      expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await title("Your usual day");
    await expect(page.getByText("From this browser")).toBeVisible();
    await click("Next");
    await title("Check-ins");
    await expect(page.getByText("Start Cairn with Windows")).toHaveCount(0);
    await expect(page).toHaveScreenshot("setup-checkins.png");
    await click("Next");
    // Breaks and shortcuts are the app's.
    await title("Basics");
    await click("Next");
    await title("Google Calendar");
    await click("Later");
    await title("Backups");
    await page.getByRole("checkbox", { name: "I saved the key" }).check();
    await click("Next");
    await title("Your phone");
    await click("Later");
    await expect(page.getByRole("heading", { name: "Monday" })).toBeVisible();
    expect(api.requests.some((r) => r.name === "setUp")).toBe(true);
  });

  test.describe("Google Calendar", () => {
    test.beforeEach(async ({ page, api }) => {
      api.connectGoogle(false);
      await page
        .context()
        .route("https://accounts.google.com/**", (route) => route.fulfill({ body: "Google" }));
      api.on("connectCalendar", () => ({ auth_url: "https://accounts.google.com/sign-in" }));
    });
    test("on the server's own machine it comes back by itself", async ({ page, api, open }) => {
      await open();
      await openGoogle(page);
      expect(api.requests.find((r) => r.name === "connectCalendar")?.query).toBe(
        `?port=${new URL(page.url()).port}`,
      );
      await expect(page.getByText("At the end, a page opens that can't load.")).toHaveCount(0);
      api.connectGoogle(true);
      await expect(page.getByText(/^Connected as/)).toBeVisible();
    });

    test("on another machine the address is pasted", async ({ page, api }) => {
      // As if it weren't the server's: Chromium itself answers for every name under localhost.
      await api.installBrowser(page, AWAY);
      api.browserConnected();
      await page.goto(AWAY);
      await quiet(page, api);
      await openGoogle(page);
      await expect(page.getByText("At the end, a page opens that can't load.")).toBeVisible();
      const address = page.getByLabel("Address");
      await address.fill("https://accounts.google.com/sign-in");
      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText(/^Its address starts with http:/)).toBeVisible();
      await page.mouse.move(0, 0);
      await showServersPort(page);
      await expect(page).toHaveScreenshot("google-address.png", { fullPage: true });
      await address.fill("http://127.0.0.1:4180/oauth/google?state=abc&code=4%2F0");
      await page.getByRole("button", { name: "Finish" }).click();
      await expect(page.getByText(/^Connected as/)).toBeVisible();
      expect(api.googleAnswers).toEqual(["?state=abc&code=4%2F0"]);
    });
  });
});
