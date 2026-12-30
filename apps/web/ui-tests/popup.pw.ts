// The check-in popup: after a mood with basics listed it waits for them, and only closes once it
// has been left alone.
import { expect, tauriCalls, test } from "./fixture.ts";
import { NOW } from "./mock-api.ts";

const context = {
  slot: {
    slot: "evening",
    logical_date: "2026-12-14",
    at: "2026-12-14T19:00:00.000Z",
    expires_at: "2026-12-14T20:30:00.000Z",
  },
  answered: false,
  basics: [{ id: "b1", label: "Stretch", active: true, sort: 0 }],
  late_night_reasons: null,
  today: { logical_date: "2026-12-14", done_basic_ids: [] },
  game: null,
};

const dismissed = async (page: Parameters<typeof tauriCalls>[0]) =>
  (await tauriCalls(page)).some((c) => c.cmd === "dismiss_popup");

const answers = async (page: Parameters<typeof tauriCalls>[0]) =>
  (await tauriCalls(page))
    .filter((c) => c.cmd === "answer_checkin")
    .map((c) => (c.args as { body: { mood?: number; answer_id: string } }).body);

/** A check-in with nothing to tick and no journal to offer: only the mood. */
const moodOnly = {
  ...context,
  slot: { ...context.slot, slot: "afternoon" },
  basics: [],
};

test("the popup stays while it's in use and closes once left alone", async ({ page, open }) => {
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 360, height: 260 });
  await open("popup", { checkin_context: context });

  await page.getByRole("button", { name: "Good" }).click();
  // The pointer stays over the card: it doesn't close, however long.
  await page.clock.runFor(180_000);
  expect(await dismissed(page)).toBe(false);

  // Left alone, there's still a minute to think, and a key press restarts it.
  await page.mouse.move(0, 0);
  await page.mouse.move(350, 250);
  await page.mouse.move(-1, -1);
  await page.clock.runFor(55_000);
  await page.keyboard.press("Shift");
  await page.clock.runFor(55_000);
  expect(await dismissed(page)).toBe(false);

  await page.clock.runFor(6_000);
  await expect.poll(() => dismissed(page)).toBe(true);
});

test("the faces are gray, and the picked one gets its mood's color", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 260 });
  await open("popup", { checkin_context: moodOnly });
  const faces = page.getByRole("group", { name: "Mood" });
  const circles = faces.locator(".face-circle");
  const gray = "rgb(51, 56, 62)";
  await expect(circles).toHaveCount(5);
  for (const circle of await circles.all()) await expect(circle).toHaveCSS("fill", gray);
  await expect(faces).toHaveScreenshot("faces.png");

  await page.getByRole("button", { name: "Bad", exact: true }).click();
  await page.mouse.move(0, 0);
  await expect(circles.nth(1)).toHaveCSS("fill", "rgb(236, 197, 109)");
  for (const other of [0, 2, 3, 4]) await expect(circles.nth(other)).toHaveCSS("fill", gray);
  await expect(faces).toHaveScreenshot("faces-picked.png");
});

test("a tapped mood is named and can be changed before the popup closes", async ({
  page,
  open,
}) => {
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 360, height: 260 });
  await open("popup", { checkin_context: moodOnly });

  await page.getByRole("button", { name: "Awful" }).click();
  await expect(page.getByText("2:00 PM check-in · Awful")).toBeVisible();
  await page.mouse.move(350, 250);
  await page.mouse.move(-1, -1);
  // It used to close 0.6 s after the tap.
  await page.clock.runFor(8_000);
  expect(await dismissed(page)).toBe(false);

  await page.getByRole("button", { name: "Bad", exact: true }).click();
  await expect(page.getByText("2:00 PM check-in · Bad")).toBeVisible();
  const sent = await answers(page);
  expect(sent.map((a) => a.mood)).toEqual([1, 2]);
  // One answer, changed: not a second one, which the server would ignore.
  expect(sent[1]?.answer_id).toBe(sent[0]?.answer_id);

  await page.mouse.move(350, 250);
  await page.mouse.move(-1, -1);
  await page.clock.runFor(11_000);
  await expect.poll(() => dismissed(page)).toBe(true);
});

test("a note can be added with nothing else to fill in, and holds the popup open", async ({
  page,
  open,
}) => {
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 360, height: 420 });
  await open("popup", { checkin_context: moodOnly });
  await page.getByRole("button", { name: "Meh" }).click();
  await page.getByRole("button", { name: "Add a note" }).click();
  await page.getByRole("textbox", { name: "Note" }).fill("Thinking about it.");
  await page.mouse.move(350, 410);
  await page.mouse.move(-1, -1);
  await page.clock.runFor(30 * 60_000);
  expect(await dismissed(page)).toBe(false);
  await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Thinking about it.");
});

test("a check-in past its window asks about then", async ({ page, open }) => {
  await open("popup", {
    checkin_context: {
      ...moodOnly,
      slot: {
        slot: "morning",
        logical_date: "2026-12-14",
        at: "2026-12-14T16:00:00.000Z",
        expires_at: "2026-12-14T17:30:00.000Z",
      },
    },
  });
  await expect(page.getByRole("heading", { name: "How was the morning?" })).toBeVisible();
});

test("the late-night check-in says its own time, and Yes asks what you're up to", async ({
  page,
  open,
}) => {
  await page.setViewportSize({ width: 360, height: 260 });
  await open("popup", {
    checkin_context: {
      ...moodOnly,
      // Moved to 1:00 in Settings.
      slot: {
        slot: "late_night",
        logical_date: "2026-12-13",
        at: "2026-12-14T06:00:00.000Z",
        expires_at: "2026-12-14T07:30:00.000Z",
      },
      late_night_reasons: ["Gaming", "Reading"],
    },
  });
  await expect(page.getByText("1:00 AM", { exact: true })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Do you actually want to be up?", exact: true }),
  ).toBeVisible();
  await expect(page).toHaveScreenshot("late-night.png");

  await page.getByRole("button", { name: "Yes" }).click();
  await expect(page.getByRole("heading", { name: "What are you up to?" })).toBeVisible();
  await page.getByRole("button", { name: "Reading" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect
    .poll(async () =>
      (await tauriCalls(page))
        .filter((c) => c.cmd === "answer_checkin")
        .map((c) => (c.args as { body: object }).body),
    )
    .toMatchObject([{ late_night: "intentional" }, { tags: ["Reading"] }]);
});

test("the evening check-in waits for the journal, then closes once it's left alone", async ({
  page,
  open,
}) => {
  await page.clock.install({ time: NOW });
  await page.setViewportSize({ width: 360, height: 260 });
  await open("popup", { checkin_context: context });
  const journal = (event: "opened" | "closed") =>
    page.evaluate((e) => window.dispatchEvent(new Event(`tauri:journal-${e}`)), event);

  await page.getByRole("button", { name: "Good" }).click();
  await page.getByRole("button", { name: "Talk about it" }).click();
  await journal("opened");
  await page.mouse.move(350, 250);
  await page.mouse.move(-1, -1);
  await page.clock.runFor(10 * 60_000);
  expect(await dismissed(page)).toBe(false);

  // The entry is saved, or not: the last basics can still be ticked.
  await journal("closed");
  await page.clock.runFor(55_000);
  expect(await dismissed(page)).toBe(false);
  await page.clock.runFor(10_000);
  await expect.poll(() => dismissed(page)).toBe(true);
});

const asked = async (page: Parameters<typeof tauriCalls>[0]) =>
  (await tauriCalls(page)).filter((c) => c.cmd === "answer_ask").map((c) => c.args);

test("the offer to add a game asks about break reminders too", async ({ page, open }) => {
  await page.setViewportSize({ width: 360, height: 180 });
  await open("popup", { activity_popup: { kind: "add_game", exe: "valheim.exe", breaks: true } });
  const breaks = page.getByRole("switch", { name: "Break reminders while playing" });
  await expect(breaks).toBeChecked();
  await expect(page).toHaveScreenshot("add-game.png");
  await breaks.click();
  await expect(breaks).not.toBeChecked();
  await page.getByRole("button", { name: "Yes" }).click();
  expect(await asked(page)).toEqual([{ answer: "yes", breaksDuring: false }]);
});

test("for an online match it starts off", async ({ page, open }) => {
  await open("popup", { activity_popup: { kind: "add_game", exe: "cs2.exe", breaks: true } });
  await expect(page.getByRole("switch")).not.toBeChecked();
});

test("with breaks off, the offer only asks about the game", async ({ page, open }) => {
  await open("popup", { activity_popup: { kind: "add_game", exe: "valheim.exe", breaks: false } });
  await expect(page.getByRole("button", { name: "Yes" })).toBeVisible();
  await expect(page.getByRole("switch")).toHaveCount(0);
});
