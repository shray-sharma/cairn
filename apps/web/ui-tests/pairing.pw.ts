// Connecting this PC to a server, Disconnect, and being removed on another device (SPEC 4.13).
import type { Page } from "@playwright/test";
import { copied, expect, failWith, settle, tauriCalls, test } from "./fixture.ts";
import { HOME, MockError, PHONE_URL, TAILNET } from "./mock-api.ts";

/** The shell says the pairing changed, after changing what it answers. */
const shellSays = (page: Page, overrides: Record<string, unknown>) =>
  page.evaluate((o) => {
    Object.assign(window.cairnTauri!.overrides, o);
    window.dispatchEvent(new Event("tauri:pairing-changed"));
  }, overrides);

const openThisPc = async (page: Page) => {
  await page.getByRole("button", { name: "Settings" }).click();
  await page.getByRole("navigation", { name: "Settings" }).getByText("This PC").click();
};

const connect = (page: Page) => page.getByRole("button", { name: "Connect" });
const address = (page: Page) => page.getByLabel("Address");
const code = (page: Page) => page.getByLabel("Code");
/** What the shell was asked to connect to. */
const asked = async (page: Page) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "connect_server").map((c) => c.args);

test("a new PC: connected with the address and the code, it opens on the plan", async ({
  page,
  open,
}) => {
  await open("", { load_pairing: null });
  await expect(page.getByText(/removed|on this PC/)).toHaveCount(0);
  await expect(address(page)).toBeFocused();
  await expect(connect(page)).toBeDisabled();
  await page.getByRole("button", { name: "Copy" }).click();
  expect(await copied(page, "copy_text")).toEqual(["docker exec cairn pair"]);

  await address(page).fill("192.168.1.50");
  await code(page).fill("K7QM-4XRT-9GHP");
  for (const [word, text] of [
    ["unreachable", "Can't reach 192.168.1.50"],
    ["wrong_certificate", "Check the code. It isn't from the server at 192.168.1.50."],
    ["short_code", "The code has three parts, like XXXX-XXXX-XXXX"],
    ["invalid_code", "Code not accepted. It may be used or expired."],
    ["too_many_attempts", "Too many attempts. Try again in 10 minutes."],
    ["internal", "Couldn't connect: internal"],
  ] as const) {
    await failWith(page, "connect_server", word);
    await connect(page).click();
    await expect(page.getByRole("alert").getByRole("paragraph")).toHaveText(text);
    await expect(page.getByRole("alert").getByRole("listitem")).toHaveCount(
      word === "unreachable" ? 3 : 0,
    );
    if (word === "unreachable") {
      await page.mouse.move(0, 0);
      await settle(page);
      await expect(page).toHaveScreenshot("connect.png", { fullPage: true });
    }
  }
  // Gone with the next change.
  await code(page).fill("K7QM-4XRT-9GH");
  await expect(page.getByRole("alert")).toHaveCount(0);

  await failWith(page, "connect_server", null);
  await code(page).fill("K7QM-4XRT-9GHP");
  await code(page).press("Enter");
  await expect(page.getByRole("region", { name: "Calendar" })).toBeVisible();
  expect((await asked(page)).at(-1)).toEqual({
    serverUrl: HOME,
    certificate: null,
    code: "K7QM-4XRT-9GHP",
  });
});

test("a pasted link fills in both, and brings the certificate", async ({ page, open }) => {
  await open("", { load_pairing: null });
  await failWith(page, "connect_server", "invalid_code");
  // Into either field.
  for (const field of [address(page), code(page)]) {
    await field.fill(` ${PHONE_URL}\n`);
    await expect(address(page)).toHaveValue("192.168.1.20");
    await expect(code(page)).toHaveValue("K7QM-4XRT");
    await connect(page).click();
    await expect(page.getByRole("alert")).toBeVisible();
    expect((await asked(page)).at(-1)).toEqual({
      serverUrl: "https://192.168.1.20:4182",
      certificate: expect.stringMatching(/^[0-9a-f]{64}$/) as unknown,
      code: "K7QM-4XRT",
    });
    await address(page).fill("");
  }
  // Changed by hand, it isn't the link's any more.
  await address(page).fill(PHONE_URL);
  await address(page).fill("192.168.1.21");
  await connect(page).click();
  expect((await asked(page)).at(-1)).toMatchObject({ certificate: null });
});

test("a server that isn't on the home network", async ({ page, open }) => {
  await open("", { load_pairing: null, server_on_this_pc: true });
  await expect(
    page.getByText("There's a server on this PC. Run the installer again to connect to it."),
  ).toBeVisible();
  await failWith(page, "connect_server", "unreachable");
  await address(page).fill("pc-name.tailnet.ts.net");
  await code(page).fill("K7QM-4XRT");
  await connect(page).click();
  await expect(page.getByRole("alert").getByRole("listitem")).toHaveText([
    "Tailscale has to be turned on, here and on the server.",
  ]);
  await address(page).fill("cairn.example.com");
  await connect(page).click();
  await expect(page.getByRole("alert")).toHaveText("Can't reach cairn.example.com");
  await address(page).fill("not an address");
  await connect(page).click();
  await expect(page.getByRole("alert")).toHaveText("Check the address");
  expect(((await asked(page)) as { serverUrl: string }[]).map((a) => a.serverUrl)).toEqual([
    TAILNET,
    "https://cairn.example.com",
  ]);
});

test("Disconnect asks first, and takes this PC off the server's list", async ({
  page,
  open,
  api,
}) => {
  await open();
  await page.evaluate(() => localStorage.setItem("cairn.glance.note.unsaved", "{}"));
  await openThisPc(page);
  await expect(page.getByText("Connected as PC")).toBeVisible();
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText("Disconnect this PC?")).toBeVisible();
  await expect(
    page.getByText("Connecting it again takes a new code. What it hasn't sent yet is deleted."),
  ).toBeVisible();
  await page.getByRole("button", { name: "No" }).click();
  expect((await tauriCalls(page)).map((c) => c.cmd)).not.toContain("clear_pairing");

  // With nothing left to send, it doesn't say so.
  await page.evaluate(() => localStorage.removeItem("cairn.glance.note.unsaved"));
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(
    page.getByText("Connecting it again takes a new code.", { exact: true }),
  ).toBeVisible();
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot("disconnect.png", { fullPage: true });
  await page.getByRole("button", { name: "Yes" }).click();
  await expect(code(page)).toBeVisible();
  await expect(page.getByText(/removed/)).toHaveCount(0);
  await expect(address(page)).toHaveValue("");
  await expect.poll(() => api.devices.map((d) => d.name)).toEqual(["Phone", "Laptop"]);
});

test("Disconnect works without the server, and says what's lost", async ({ page, open, api }) => {
  api.on("me", () => {
    throw new MockError(503, "unavailable");
  });
  api.on("deleteDevice", () => {
    throw new MockError(503, "unavailable");
  });
  await open();
  await openThisPc(page);
  await page.getByRole("button", { name: "Disconnect" }).click();
  await expect(page.getByText(/What it hasn't sent yet is deleted\.$/)).toBeVisible();
  await page.getByRole("button", { name: "Yes" }).click();
  await expect(code(page)).toBeVisible();
});

test("a removed PC says so, and is connected again to the same server", async ({ page, open }) => {
  await open();
  await expect(page.getByRole("region", { name: "Calendar" })).toBeVisible();
  await shellSays(page, { load_pairing: null, removal: { server_url: TAILNET, unsent: true } });
  await expect(
    page.getByText(
      "This PC was removed. Connect it again to use Cairn here. What it hasn't sent yet is kept until then.",
    ),
  ).toBeVisible();
  await expect(address(page)).toHaveValue("pc-name.tailnet.ts.net");
  await expect(code(page)).toBeFocused();
  await expect(page.getByRole("region", { name: "Calendar" })).toHaveCount(0);
  await page.mouse.move(0, 0);
  await settle(page);
  await expect(page).toHaveScreenshot("removed.png", { fullPage: true });

  await code(page).fill("K7QM-4XRT");
  await connect(page).click();
  await expect(page.getByRole("region", { name: "Calendar" })).toBeVisible();
});

test("Glance keeps nothing from the server once this PC isn't connected", async ({
  page,
  open,
}) => {
  await open("glance");
  await expect(page.getByRole("region", { name: "Note" })).toBeVisible();
  await shellSays(page, { load_pairing: null, removal: { server_url: TAILNET, unsent: false } });
  await expect(page.getByText("This PC isn't connected to a server")).toBeVisible();
  for (const part of ["Picks", "Backlog", "Basics", "Agenda", "Note"]) {
    await expect(page.getByRole("region", { name: part })).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Connect" }).click();
  expect(await tauriCalls(page)).toContainEqual({ cmd: "tray_action", args: { action: "open" } });
});
