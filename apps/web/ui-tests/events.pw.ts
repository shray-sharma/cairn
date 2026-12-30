import type { Page } from "@playwright/test";
import { expect, settingsOpened, tauriCalls, test } from "./fixture.ts";
import { daysAgo, event, MockError, task } from "./mock-api.ts";

// Tomorrow (Tue Dec 15), so the now line stays out of the way: Gym 9–10 and Lunch 12–1.
const TOMORROW = daysAgo(-1);
const tuesday = (page: Page) => page.getByRole("region", { name: "Tue Dec 15" });

test.beforeEach(({ api }) => {
  api.events.push(
    event("event-gym00001", "Gym", TOMORROW, 9, 10),
    event("event-lunch001", "Lunch", TOMORROW, 12, 13),
  );
});

test("free time between events: a divider, and clicking it makes an event there", async ({
  page,
  open,
  api,
}) => {
  await open();
  const column = tuesday(page);
  const gap = column.getByRole("button", { name: "New event at 10:00 AM" });
  await gap.hover();
  await expect(gap).toContainText("+ 10:00 AM");
  await gap.click();

  const editor = page.getByRole("dialog", { name: "New event" });
  await expect(editor.getByRole("textbox", { name: "Title" })).toBeFocused();
  // An hour, ending by the next event (Lunch at noon is further off).
  await expect(editor.getByRole("button", { name: "10:00 – 11:00 AM" })).toBeVisible();
  await expect(column.locator(".is-draft")).toHaveText("10:00 AMNew event");
  await expect(page).toHaveScreenshot("event-new.png");

  await page.keyboard.type("Call the bank");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  await expect(column.getByText("Call the bank")).toBeVisible();
  const sent = api.requests.find((r) => r.name === "createEvent")?.body;
  expect(sent).toEqual({
    id: expect.any(String),
    calendar_id: "primary",
    title: "Call the bank",
    all_day: false,
    start: "2026-12-15T10:00:00-05:00",
    end: "2026-12-15T11:00:00-05:00",
  });
});

test("Save again after a lost answer makes one event", async ({ page, open, api }) => {
  // Google has the event, but Cairn never heard back.
  const create = api.handler("createEvent");
  api.on("createEvent", (request) => {
    create(request);
    throw new MockError(502, "calendar_failed");
  });
  await open();
  await tuesday(page).getByRole("button", { name: "New event at 10:00 AM" }).click();
  const editor = page.getByRole("dialog", { name: "New event" });
  await expect(editor.getByRole("textbox", { name: "Title" })).toBeFocused();
  await page.keyboard.type("Call the bank");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByText("Couldn't save")).toBeVisible();

  api.on("createEvent", create);
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  await expect(tuesday(page).getByText("Call the bank")).toHaveCount(1);
  expect(api.requests.filter((r) => r.name === "createEvent")).toHaveLength(2);
  expect(api.events.filter((e) => e.title === "Call the bank")).toHaveLength(1);
});

test("back-to-back events have no divider", async ({ page, open, api }) => {
  api.events.push(event("event-call0001", "Call", TOMORROW, 13, 14));
  await open();
  const gaps = tuesday(page).getByRole("button", { name: /^New event at/ });
  // After Gym, and after the last event; none between Lunch and Call.
  await expect(gaps).toHaveText(["+ 10:00 AM", "+ 2:00 PM"], { useInnerText: false });
});

test("an empty day leaves the time empty, and Save asks for one", async ({ page, open, api }) => {
  await open();
  await page
    .getByRole("region", { name: "Thu Dec 17" })
    .getByRole("button", { name: "New event" })
    .click();
  const editor = page.getByRole("dialog", { name: "New event" });
  await expect(editor.getByRole("button", { name: /^Day, Thu, Dec 17/ })).toBeVisible();
  await page.keyboard.type("Haircut");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByText("Pick a time")).toBeVisible();
  expect(api.requests.some((r) => r.name === "createEvent")).toBe(false);

  await editor.getByRole("button", { name: "Add time" }).click();
  await editor.getByRole("combobox", { name: "Start" }).fill("2pm");
  await editor.getByRole("combobox", { name: "Start" }).press("Enter");
  await expect(editor.getByRole("button", { name: "2:00 PM" })).toBeVisible();
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  expect(api.requests.find((r) => r.name === "createEvent")?.body).toMatchObject({
    start: "2026-12-17T14:00:00-05:00",
    end: "2026-12-17T15:00:00-05:00",
  });
});

test("Esc leaves a new event unmade", async ({ page, open, api }) => {
  await open();
  await tuesday(page).getByRole("button", { name: "New event at 10:00 AM" }).click();
  // The editor focuses its title a frame after opening; typing before that goes nowhere.
  await expect(
    page.getByRole("dialog", { name: "New event" }).getByRole("textbox", { name: "Title" }),
  ).toBeFocused();
  await page.keyboard.type("Never mind");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "New event" })).toBeHidden();
  // The draft's block is gone (the gap's "+ New event" hint can still show under the pointer).
  await expect(tuesday(page).locator(".is-draft")).toHaveCount(0);
  expect(api.requests.some((r) => r.name === "createEvent")).toBe(false);
});

test("× closes the editor without saving", async ({ page, open, api }) => {
  await open();
  await tuesday(page).getByRole("button", { name: /Gym/ }).click();
  const editor = page.getByRole("dialog", { name: "Gym" });
  await editor.getByRole("textbox", { name: "Title" }).fill("Gym, legs");
  await editor.getByRole("button", { name: "Close" }).click();
  await expect(editor).toBeHidden();
  await expect(tuesday(page).getByText("Gym, legs")).toBeHidden();
  expect(api.requests.some((r) => r.name === "updateEvent")).toBe(false);
});

test("an event moves to a new time, keeping its length", async ({ page, open, api }) => {
  await open();
  await tuesday(page).getByRole("button", { name: /Lunch/ }).click();
  const editor = page.getByRole("dialog", { name: "Lunch" });
  await expect(editor.getByRole("textbox", { name: "Title" })).toBeFocused();
  await expect(page).toHaveScreenshot("event-edit.png");
  await editor.getByRole("button", { name: "12:00 – 1:00 PM" }).click();
  await editor.getByRole("combobox", { name: "Start" }).fill("2pm");
  await editor.getByRole("combobox", { name: "Start" }).press("Tab");
  await expect(editor.getByRole("combobox", { name: "End" })).toHaveValue("3:00 PM");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  await expect(tuesday(page).getByRole("button", { name: /2:00 PM Lunch/ })).toBeVisible();
  const call = api.requests.find((r) => r.name === "updateEvent");
  expect(call?.body).toMatchObject({ start: "2026-12-15T14:00:00-05:00" });
});

test("an event over 24 hours keeps its length", async ({ page, open, api }) => {
  // Tuesday 6 PM to Thursday 4 PM.
  api.events.push({
    ...event("event-cabin001", "Cabin", TOMORROW, 18, 19),
    end: event("", "", daysAgo(-3), 15, 16).end,
  });
  const sent = () => api.requests.filter((r) => r.name === "updateEvent").at(-1)?.body;
  const editor = page.getByRole("dialog", { name: "Cabin" });
  await open();
  await tuesday(page).getByRole("button", { name: /Cabin/ }).click();
  await editor.getByRole("button", { name: "Day, Tue, Dec 15" }).click();
  await editor.getByRole("button", { name: "Wednesday, December 16" }).click();
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  expect(sent()).toMatchObject({
    start: "2026-12-16T18:00:00-05:00",
    end: "2026-12-18T16:00:00-05:00",
  });

  // 46 hours from 1 AM end a day earlier; a new end stays on that day.
  await page
    .getByRole("region", { name: "Wed Dec 16" })
    .getByRole("button", { name: /Cabin/ })
    .click();
  await editor.getByRole("button", { name: "6:00 – 4:00 PM" }).click();
  await editor.getByRole("combobox", { name: "Start" }).fill("1am");
  await editor.getByRole("combobox", { name: "Start" }).press("Tab");
  await expect(editor.getByRole("combobox", { name: "End" })).toHaveValue("11:00 PM");
  await editor.getByRole("combobox", { name: "End" }).fill("9pm");
  await editor.getByRole("combobox", { name: "End" }).press("Enter");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor).toBeHidden();
  expect(sent()).toMatchObject({
    start: "2026-12-16T01:00:00-05:00",
    end: "2026-12-17T21:00:00-05:00",
  });
});

test("an event that goes on into the next day says there when it ends", async ({
  page,
  open,
  api,
}) => {
  api.events = [
    {
      ...event("event-train001", "Night train", TOMORROW, 22, 23),
      end: "2026-12-16T16:00:00.000Z",
    },
  ];
  await open();
  await expect(tuesday(page).getByText("10:00 PM")).toBeVisible();
  const wednesday = page.getByRole("region", { name: "Wed Dec 16" });
  await expect(wednesday.getByRole("button", { name: "to 11:00 AM Night train" })).toBeVisible();
  await expect(page).toHaveScreenshot("event-overnight.png");
});

test("a title change keeps the times exactly", async ({ page, open, api }) => {
  await open();
  await tuesday(page).getByRole("button", { name: /Gym/ }).click();
  const editor = page.getByRole("dialog", { name: "Gym" });
  await editor.getByRole("textbox", { name: "Title" }).fill("Gym, legs");
  await editor.getByRole("textbox", { name: "Title" }).press("Enter");
  await expect(editor).toBeHidden();
  expect(api.requests.find((r) => r.name === "updateEvent")?.body).toEqual({
    calendar_id: "primary",
    title: "Gym, legs",
    all_day: false,
    start: "2026-12-15T14:00:00.000Z",
    end: "2026-12-15T15:00:00.000Z",
  });
});

test("Delete asks once", async ({ page, open, api }) => {
  await open();
  await tuesday(page).getByRole("button", { name: /Gym/ }).click();
  const editor = page.getByRole("dialog", { name: "Gym" });
  await editor.getByRole("button", { name: "Delete" }).click();
  await expect(editor.getByText("Delete the event?")).toBeVisible();
  await editor.getByRole("button", { name: "Yes" }).click();
  await expect(editor).toBeHidden();
  await expect(tuesday(page).getByText("Gym")).toBeHidden();
  expect(api.requests.some((r) => r.name === "deleteEvent")).toBe(true);
});

test("when Google can't be reached, the edit stays", async ({ page, open, api }) => {
  api.on("updateEvent", () => {
    throw new MockError(502, "calendar_failed");
  });
  await open();
  await tuesday(page).getByRole("button", { name: /Gym/ }).click();
  const editor = page.getByRole("dialog", { name: "Gym" });
  await editor.getByRole("textbox", { name: "Title" }).fill("Gym, legs");
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByText("Couldn't save")).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "Title" })).toHaveValue("Gym, legs");
});

test("when the Google sign-in has expired, Reconnect opens Settings on Calendar", async ({
  page,
  open,
  api,
}) => {
  api.on("updateEvent", () => {
    throw new MockError(409, "calendar_reauth");
  });
  await open();
  await tuesday(page).getByRole("button", { name: /Gym/ }).click();
  const editor = page.getByRole("dialog", { name: "Gym" });
  await editor.getByRole("button", { name: "Save" }).click();
  await expect(editor.getByText("Google sign-in expired")).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(editor).toHaveScreenshot("event-reconnect.png");
  await editor.getByRole("button", { name: "Reconnect" }).click();
  await expect(page.getByRole("region", { name: "Google Calendar" })).toBeVisible();
  // The main window goes there itself.
  expect(await settingsOpened(page)).toEqual([]);
});

test("a meeting with guests is shown, and opens in Google Calendar", async ({
  page,
  open,
  api,
}) => {
  api.events.push({
    ...event("event-meet0001", "Planning", TOMORROW, 15, 16),
    editable: false,
  });
  await open();
  await tuesday(page)
    .getByRole("button", { name: /Planning/ })
    .click();
  const details = page.getByRole("dialog", { name: "Planning" });
  await expect(details.getByText("Tue, Dec 15 · 3:00 – 4:00 PM · Personal")).toBeVisible();
  await expect(details.getByRole("textbox")).toHaveCount(0);
  await details.getByRole("button", { name: "Open in Google Calendar" }).click();
  expect(await tauriCalls(page)).toContainEqual({
    cmd: "open_calendar_link",
    args: { url: "https://calendar.google.com/calendar/event?eid=event-meet0001" },
  });
});

test("a repeating event: only this occurrence changes", async ({ page, open, api }) => {
  api.events.push({ ...event("event-weekly01", "Review", TOMORROW, 15, 16), recurring: true });
  await open();
  await tuesday(page)
    .getByRole("button", { name: /Review/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "Review" }).getByText("Changes this event only."),
  ).toBeVisible();
  await expect(page.getByRole("dialog", { name: "Review" }).getByText("Personal")).toBeVisible();
});

test("all-day events and the day's tasks sit on top, above the rule", async ({
  page,
  open,
  api,
}) => {
  api.events.push({
    ...event("event-holiday1", "Office closed", TOMORROW, 0, 0),
    all_day: true,
    start: TOMORROW,
    end: daysAgo(-2),
  });
  api.tasks.push(task("task-rent0001", "Pay rent", { scheduled_date: TOMORROW }));
  await open();
  await expect(tuesday(page)).toHaveScreenshot("event-column-top.png");
});
