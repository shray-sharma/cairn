// The two global shortcuts: shown where their windows are reached, and changed in Settings.
import type { Page } from "@playwright/test";
import { expect, failWith, tauriCalls, test } from "./fixture.ts";

test.use({ viewport: { width: 1120, height: 760 } });

const group = (page: Page) => page.getByRole("region", { name: "Shortcuts" });
const capture = (page: Page) => page.getByRole("button", { name: /^Capture shortcut/ });
const glance = (page: Page) => page.getByRole("button", { name: /^Glance shortcut/ });
const waiting = (page: Page) =>
  page.getByRole("button", { name: "Capture shortcut, Press the keys" });
const problem = (page: Page) => group(page).getByRole("alert");
/** What was asked of the shell about changing a shortcut, in order. */
const asked = async (page: Page) =>
  (await tauriCalls(page))
    .filter((c) => c.cmd === "record_shortcut" || c.cmd === "set_shortcut")
    .map((c) => c.args);
const ON = { on: true };
const OFF = { on: false };

const taken = (which: "capture" | "glance") => ({
  shortcuts: {
    capture: { keys: "Ctrl+Alt+Space", taken: which === "capture" },
    glance: { keys: "Ctrl+Alt+G", taken: which === "glance" },
  },
});

async function thisPc(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("button", { name: "This PC" }).click();
  await expect(capture(page)).toBeEnabled();
}

test("Settings changes a shortcut to the keys pressed", async ({ page, open }) => {
  await open();
  await thisPc(page);
  await expect(capture(page)).toHaveAccessibleName("Capture shortcut, Ctrl+Alt+Space");
  await expect(glance(page)).toHaveAccessibleName("Glance shortcut, Ctrl+Alt+G");
  await page.mouse.move(0, 0);
  await expect(page).toHaveScreenshot("shortcuts-settings.png");

  const width = (await capture(page).boundingBox())!.width;
  await capture(page).click();
  await expect(waiting(page)).toBeVisible();
  expect((await waiting(page).boundingBox())!.width).toBe(width);
  await page.mouse.move(0, 0);
  await expect(group(page)).toHaveScreenshot("shortcuts-waiting.png");
  // Modifiers alone are waited past.
  await page.keyboard.press("Control+Shift+K");
  await expect(capture(page)).toHaveAccessibleName("Capture shortcut, Ctrl+Shift+K");
  await expect
    .poll(() => asked(page))
    .toEqual([ON, { which: "capture", keys: "Ctrl+Shift+K" }, OFF]);
});

test("says why keys can't be used, until the next try", async ({ page, open }) => {
  await open();
  await thisPc(page);
  await capture(page).click();
  await page.keyboard.press("Control+K");
  await expect(problem(page)).toHaveText("Use two of Ctrl, Alt and Shift with a key");
  // Still waiting.
  await expect(waiting(page)).toBeVisible();

  await failWith(page, "set_shortcut", "used");
  await page.keyboard.press("Control+Alt+G");
  await expect(problem(page)).toHaveText("Glance uses Ctrl+Alt+G");
  await expect(capture(page)).toHaveAccessibleName("Capture shortcut, Ctrl+Alt+Space");

  await failWith(page, "set_shortcut", "taken");
  await capture(page).click();
  await expect(problem(page)).toHaveCount(0);
  await page.keyboard.press("Control+Shift+K");
  await expect(problem(page)).toHaveText("Another app uses Ctrl+Shift+K");
  await expect(capture(page)).toHaveAccessibleName("Capture shortcut, Ctrl+Alt+Space");
  await page.mouse.move(0, 0);
  await expect(group(page)).toHaveScreenshot("shortcuts-taken.png");
});

test("says when another app has the keys now", async ({ page, open }) => {
  await open("", taken("glance"));
  await thisPc(page);
  await expect(problem(page)).toHaveText("Another app uses these keys. Choose others.");
  await glance(page).click();
  // Playwright has no key for it.
  await page.evaluate(
    () => void window.dispatchEvent(new KeyboardEvent("keydown", { code: "F13" })),
  );
  await expect(glance(page)).toHaveAccessibleName("Glance shortcut, F13");
  await expect(problem(page)).toHaveCount(0);
});

test("Esc, leaving, a second click and 30s cancel it", async ({ page, open }) => {
  await page.clock.install();
  await open();
  await thisPc(page);
  const cancels = [
    () => page.keyboard.press("Escape"),
    () => page.keyboard.press("Tab"),
    () => page.evaluate(() => void window.dispatchEvent(new Event("blur"))),
    () => capture(page).or(waiting(page)).click(),
    () => page.clock.fastForward(30_000),
    () => page.getByRole("button", { name: "Devices" }).click(),
  ];
  let done = 0;
  for (const cancel of cancels) {
    await capture(page).click();
    await expect(waiting(page)).toBeVisible();
    await cancel();
    await expect(waiting(page)).toHaveCount(0);
    done++;
    await expect
      .poll(() => asked(page))
      .toEqual(Array.from({ length: done }, () => [ON, OFF]).flat());
  }
});

test("works from the keyboard alone", async ({ page, open }) => {
  await open();
  await thisPc(page);
  for (const start of ["Enter", "Space"]) {
    await capture(page).focus();
    await page.keyboard.press(start);
    await expect(waiting(page)).toBeVisible();
    await page.keyboard.press("Control+Alt+Space");
    await expect(capture(page)).toHaveAccessibleName("Capture shortcut, Ctrl+Alt+Space");
    await expect(waiting(page)).toHaveCount(0);
  }
  const once = [ON, { which: "capture", keys: "Ctrl+Alt+Space" }, OFF];
  expect(await asked(page)).toEqual([...once, ...once]);
});

test("the header's Add opens capture, and names its keys", async ({ page, open }) => {
  await open();
  await page.getByRole("button", { name: "Add (Ctrl+Alt+Space)" }).click();
  await expect
    .poll(async () => (await tauriCalls(page)).filter((c) => c.cmd === "tray_action"))
    .toEqual([{ cmd: "tray_action", args: { action: "capture" } }]);
});

test("no keys are named while another app has them", async ({ page, open }) => {
  await open("", taken("capture"));
  const header = page.getByRole("navigation", { name: "Pages" });
  await expect(header.getByRole("button", { name: "Add", exact: true })).toBeVisible();
});

test("nor at Glance's Hide", async ({ page, open }) => {
  await open("glance", taken("glance"));
  await expect(page.getByRole("button", { name: "Hide", exact: true })).toBeVisible();
});

test("Glance's Hide names its keys", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open("glance");
  await expect(page.getByRole("button", { name: "Hide (Ctrl+Alt+G)" })).toBeVisible();
});

test("the tray's menu shows both", async ({ page, open }) => {
  await page.setViewportSize({ width: 232, height: 196 });
  await open("tray", { glance_in_view: false });
  await expect(page.getByRole("button", { name: "Capture", exact: true })).toContainText(
    "Ctrl+Alt+Space",
  );
  await expect(page.getByRole("button", { name: "Show Glance", exact: true })).toContainText(
    "Ctrl+Alt+G",
  );
  await expect(page).toHaveScreenshot("shortcuts-tray.png");
});

test("the tray panel shows a Glance that's covered, and hides one that's seen", async ({
  page,
  open,
}) => {
  await open("tray", { glance_in_view: false });
  await expect(page.getByRole("button", { name: "Show Glance" })).toBeVisible();
  // It comes to the front, and the panel is opened again.
  await page.evaluate(() => {
    Object.assign(window.cairnTauri?.overrides ?? {}, { glance_in_view: true });
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("button", { name: "Hide Glance" })).toBeVisible();
});

test("Hide in Glance always hides it", async ({ page, open }) => {
  await open("glance");
  await page.getByRole("button", { name: "Hide (Ctrl+Alt+G)" }).click();
  await expect
    .poll(async () => (await tauriCalls(page)).filter((c) => c.cmd.includes("glance")).at(-1)?.cmd)
    .toBe("hide_glance");
});
