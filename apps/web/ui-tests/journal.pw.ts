// The journal (SPEC 4.9e): the journal window records as it opens and saves on Stop, or takes a typed
// entry; History lists entries, with their text, on their own and under each day.
import type { JournalTyped, JournalUpload } from "@cairn/shared";
import type { Page } from "@playwright/test";
import { expect, microphoneSounds, settle, silentMicrophone, tauriCalls, test } from "./fixture.ts";
import { MockError, NOW, TODAY, typedEntry, type MockApi } from "./mock-api.ts";

// Chromium's fake microphone (a beep), allowed without a prompt.
test.use({
  permissions: ["microphone"],
  launchOptions: {
    args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"],
  },
});

const called = async (page: Parameters<typeof tauriCalls>[0], cmd: string) =>
  (await tauriCalls(page)).some((c) => c.cmd === cmd);

test.describe("the journal window", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 150 });
  });

  test("records as it opens; Stop saves the entry and closes", async ({ page, api, open }) => {
    await open("journal");
    const stop = page.getByRole("button", { name: "Stop" });
    await expect(stop).toBeEnabled();
    expect(await called(page, "show_journal")).toBe(true);
    await expect(page).toHaveScreenshot("journal-recording.png");

    await stop.click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    const upload = api.requests.find((r) => r.name === "uploadJournal");
    expect(upload?.body).toMatchObject({ media_type: "audio/webm" });
    await expect.poll(() => called(page, "close_journal")).toBe(true);
  });

  test("a failed upload keeps the recording to try again", async ({ page, api, open }) => {
    api.on("uploadJournal", () => {
      throw new MockError(502, "bad_gateway");
    });
    await open("journal");
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByText("Couldn't save it")).toBeVisible();
    await expect(page).toHaveScreenshot("journal-failed.png");

    api.on("uploadJournal", ({ body }) => ({
      ...(body as { id: string; recorded_at: string; duration_s: number }),
      logical_date: "2026-12-14",
      text: "",
      status: "transcribing",
      edited: false,
      key_points: null,
    }));
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    const ids = api.requests.filter((r) => r.name === "uploadJournal").map((r) => r.body);
    // The same entry both times, so the server can't save it twice.
    expect(new Set(ids.map((b) => (b as { id: string }).id)).size).toBe(1);
  });

  test("closing with an unsaved recording asks first", async ({ page, api, open }) => {
    api.on("uploadJournal", () => {
      throw new MockError(502, "bad_gateway");
    });
    await open("journal");
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByText("Discard the recording?")).toBeVisible();
    await page.getByRole("button", { name: "No" }).click();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    expect(await called(page, "close_journal")).toBe(false);

    await page.getByRole("button", { name: "Discard" }).click();
    await page.getByRole("button", { name: "Yes" }).click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
  });

  test("a microphone without sound shows while recording, until there's sound", async ({
    page,
    api,
    open,
  }) => {
    await silentMicrophone(page, "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)");
    await open("journal");
    const warning = page.getByRole("alert");
    await expect(warning).toHaveText(
      "No sound from Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)",
      { timeout: 10_000 },
    );
    await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect(page).toHaveScreenshot("journal-silent.png");
    await microphoneSounds(page, true);
    await expect(warning).toHaveCount(0);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(uploads(api)).toHaveLength(1);
  });

  test("Stop doesn't save a recording without any sound by itself", async ({ page, api, open }) => {
    await silentMicrophone(page, "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)");
    await open("journal");
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Stop" }).click();
    const again = page.getByRole("button", { name: "Record again" });
    await expect(again).toBeFocused();
    await expect(page.getByRole("button", { name: "Type instead" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Save", exact: true })).toBeVisible();
    await expect(page).toHaveScreenshot("journal-empty.png");
    expect(uploads(api)).toHaveLength(0);

    await again.click();
    await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
    await expect.poll(() => onDisk(page), { timeout: 10_000 }).toBeGreaterThan(0);
    await microphoneSounds(page, true);
    await expect.poll(() => onDisk(page), { timeout: 10_000 }).toBeGreaterThan(2);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    // Only the second one, and nothing of the first is left to be sent later.
    expect(uploads(api)).toHaveLength(1);
    await expect.poll(() => onDisk(page)).toBe(0);
  });

  test("a recording without sound can be saved anyway", async ({ page, api, open }) => {
    await silentMicrophone(page, "Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)");
    await open("journal");
    await expect(page.getByRole("alert")).toBeVisible({ timeout: 10_000 });
    await page.getByRole("button", { name: "Stop" }).click();
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(uploads(api)).toHaveLength(1);
  });

  test("a microphone that sends nothing at all: Stop says so", async ({ page, api, open }) => {
    await page.addInitScript(() => {
      // A stream whose sound never starts.
      navigator.mediaDevices.getUserMedia = async () => {
        const audio = new AudioContext();
        await audio.suspend();
        return audio.createMediaStreamDestination().stream;
      };
    });
    await open("journal");
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("button", { name: "Record again" })).toBeFocused();
    await expect(page.getByRole("alert")).toContainText("No sound from");
    await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    expect(uploads(api)).toHaveLength(0);
  });

  test("Cancel right away closes without saving", async ({ page, api, open }) => {
    await open("journal");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    expect(api.requests.some((r) => r.name === "uploadJournal")).toBe(false);
  });
});

const uploads = (api: MockApi) => api.requests.filter((r) => r.name === "uploadJournal");
/** The window is gone at once, as in a crash: nothing in the page gets to run. */
const crash = (page: Page) => page.goto("about:blank");
/** Seconds of sound on disk. */
const onDisk = (page: Page) =>
  page.evaluate(async () => {
    // Only once the app has made it: opening it first would make an empty one.
    if (!(await indexedDB.databases()).some((d) => d.name === "cairn-journal")) return 0;
    return new Promise<number>((resolve, reject) => {
      const request = indexedDB.open("cairn-journal");
      request.addEventListener("error", () => reject(request.error));
      request.addEventListener("success", () => {
        const db = request.result;
        const count = db.transaction("chunks").objectStore("chunks").count();
        count.addEventListener("success", () => {
          db.close();
          resolve(count.result);
        });
      });
    });
  });
const recordFor = async (page: Page, seconds: number) => {
  await expect(page.getByRole("button", { name: "Stop" })).toBeEnabled();
  await expect.poll(() => onDisk(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(seconds);
};

test.describe("a recording the window never finished", () => {
  test("is uploaded by the tray panel at the next start, once", async ({ page, api, open }) => {
    await open("journal");
    await recordFor(page, 2);
    await crash(page);
    expect(uploads(api)).toHaveLength(0);

    await open("tray");
    await expect.poll(() => uploads(api).length).toBe(1);
    const body = uploads(api)[0]?.body as JournalUpload;
    expect(body.media_type).toBe("audio/webm");
    // A whole WebM file from its first byte, so ffmpeg can read it.
    const bytes = Buffer.from(body.data, "base64");
    expect(bytes.subarray(0, 4).toString("hex")).toBe("1a45dfa3");
    expect(bytes.length).toBeGreaterThan(1000);
    await expect.poll(() => onDisk(page)).toBe(0);
    await expect.poll(() => called(page, "emit:data-changed")).toBe(true);

    await crash(page);
    await open("tray");
    expect(uploads(api)).toHaveLength(1);
  });

  test("waits on disk while the server can't be reached", async ({ page, api, open }) => {
    const upload = api.handler("uploadJournal");
    api.on("uploadJournal", () => {
      throw new MockError(503, "unavailable");
    });
    await open("journal");
    await recordFor(page, 1);
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByText("Couldn't save it")).toBeVisible();
    await crash(page);
    await open("tray");
    await expect.poll(() => uploads(api).length).toBe(2);
    expect(await onDisk(page)).toBeGreaterThan(0);

    api.on("uploadJournal", upload);
    await crash(page);
    await open("tray");
    await expect.poll(() => uploads(api).length).toBe(3);
    await expect.poll(() => onDisk(page)).toBe(0);
    // The same entry every time, so it can't be saved twice.
    expect(new Set(uploads(api).map((r) => (r.body as JournalUpload).id)).size).toBe(1);
  });

  test("is left alone while its window is still open", async ({ page, api, open, context }) => {
    await open("journal");
    await recordFor(page, 1);
    const tray = await context.newPage();
    await api.install(tray);
    await tray.goto("/#tray");
    await settle(tray);
    expect(uploads(api)).toHaveLength(0);

    await page.bringToFront();
    await page.getByRole("button", { name: "Stop" }).click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(uploads(api)).toHaveLength(1);
    expect(await onDisk(page)).toBe(0);
  });

  test("is gone once discarded", async ({ page, api, open }) => {
    await open("journal");
    await recordFor(page, 1);
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    expect(await onDisk(page)).toBe(0);
    await crash(page);
    await open("tray");
    expect(uploads(api)).toHaveLength(0);
  });
});

const typedSent = (api: MockApi) =>
  api.requests.filter((r) => r.name === "writeJournal").map((r) => r.body as JournalTyped);
const entryBox = (page: Page) => page.getByRole("textbox", { name: "Journal entry" });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const inStorage = (page: Page) =>
  page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("cairn.journal.")));
/** The sizes the window was given: true is the one for writing. */
const sizes = async (page: Page) =>
  (await tauriCalls(page))
    .filter((c) => c.cmd === "size_journal")
    .map((c) => (c.args as { writing: boolean }).writing);
const unreachable = (page: Page) =>
  page.route("http://mock/api/journal/typed", (route) => route.abort());

test.describe("typing an entry", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 480, height: 360 });
  });

  test("without voice the window opens to type; Save saves and closes", async ({
    page,
    api,
    open,
  }) => {
    api.withoutVoice();
    await api.known(page);
    await open("journal");
    await expect(entryBox(page)).toBeFocused();
    await expect(button(page, "Stop")).toHaveCount(0);
    await expect(button(page, "Save")).toBeDisabled();
    // Its size before it's shown, so it isn't seen to grow.
    const calls = (await tauriCalls(page)).map((c) => c.cmd);
    expect(calls.indexOf("size_journal")).toBeGreaterThanOrEqual(0);
    expect(calls.indexOf("size_journal")).toBeLessThan(calls.indexOf("show_journal"));
    expect(new Set(await sizes(page))).toEqual(new Set([true]));

    await entryBox(page).fill(
      "Slow morning, but the passport form is done. Rain all day, so the walk had to wait.\n\n" +
        "Called the landlord about the kitchen tap. Someone comes on Thursday between nine and eleven.",
    );
    await expect(page).toHaveScreenshot("journal-writing.png");
    await button(page, "Save").click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    expect(await called(page, "emit:data-changed")).toBe(true);
    expect(typedSent(api)).toHaveLength(1);
    expect(typedSent(api)[0]).toMatchObject({ written_at: NOW.toISOString() });
    expect(api.journal[0]).toMatchObject({ typed: true });
    expect(await inStorage(page)).toEqual([]);
  });

  test("a long entry scrolls inside the window", async ({ page, open }) => {
    await open("journal-write");
    await entryBox(page).fill("One more line about the day.\n".repeat(60));
    expect(await entryBox(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
    await expect(button(page, "Save")).toBeInViewport({ ratio: 1 });
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(360);
  });

  test("Ctrl+Enter saves, and not while it's blank", async ({ page, api, open }) => {
    await open("journal-write");
    await expect(entryBox(page)).toBeFocused();
    await page.keyboard.press("Control+Enter");
    await page.keyboard.type("  ");
    await page.keyboard.press("Control+Enter");
    await expect(button(page, "Save")).toBeDisabled();
    await page.keyboard.type("A good day.");
    await page.keyboard.press("Control+Enter");
    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(typedSent(api).map((b) => b.text)).toEqual(["A good day."]);
  });

  test("Type instead drops a short recording and doesn't ask", async ({ page, api, open }) => {
    await page.setViewportSize({ width: 360, height: 150 });
    await open("journal");
    await recordFor(page, 1);
    await button(page, "Type instead").click();
    await expect(entryBox(page)).toBeFocused();
    expect((await sizes(page)).at(-1)).toBe(true);
    await expect.poll(() => onDisk(page)).toBe(0);
    await crash(page);
    await open("tray");
    expect(uploads(api)).toHaveLength(0);
  });

  test("Type instead asks first after 5 s", async ({ page, api, open }) => {
    await page.setViewportSize({ width: 360, height: 150 });
    await open("journal");
    await recordFor(page, 1);
    await page.clock.setFixedTime(NOW.getTime() + 6000);
    await expect(page.getByLabel("Recording time")).toHaveText("0:06");
    await button(page, "Type instead").click();
    await expect(page.getByText("Discard the recording?")).toBeVisible();
    await button(page, "No").click();
    await expect(button(page, "Stop")).toBeEnabled();
    expect(await onDisk(page)).toBeGreaterThan(0);

    await button(page, "Type instead").click();
    await button(page, "Yes").click();
    await expect(entryBox(page)).toBeFocused();
    await expect.poll(() => onDisk(page)).toBe(0);
    expect(uploads(api)).toHaveLength(0);
    expect(await called(page, "close_journal")).toBe(false);
  });

  test("Type instead is there when the microphone doesn't work", async ({ page, open }) => {
    await page.setViewportSize({ width: 360, height: 150 });
    await page.addInitScript(() => {
      navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error("NotFoundError"));
    });
    await open("journal");
    await expect(page.getByText("Couldn't use the microphone")).toBeVisible();
    await expect(page).toHaveScreenshot("journal-no-microphone.png");
    await button(page, "Type instead").click();
    await expect(entryBox(page)).toBeFocused();
  });

  test("a microphone that opens after Type instead is let go", async ({ page, open }) => {
    await page.addInitScript(() => {
      const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (wanted) => {
        await new Promise<void>((go) => Object.assign(window, { openMicrophone: go }));
        const stream = await real(wanted);
        Object.assign(window, { track: stream.getTracks()[0] });
        return stream;
      };
    });
    await open("journal");
    await button(page, "Type instead").click();
    await expect(entryBox(page)).toBeFocused();
    await page.evaluate(() =>
      (window as unknown as { openMicrophone: () => void }).openMicrophone(),
    );
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as { track?: MediaStreamTrack }).track?.readyState ?? "none",
        ),
      )
      .toBe("ended");
  });

  test("closing with text asks, and No keeps it", async ({ page, open }) => {
    await open("journal-write");
    await entryBox(page).fill("Half a thought");
    await page.keyboard.press("Escape");
    await expect(page.getByText("Discard the entry?")).toBeVisible();
    await expect(button(page, "No")).toBeFocused();
    await expect(page).toHaveScreenshot("journal-writing-discard.png");
    await button(page, "No").click();
    await expect(entryBox(page)).toHaveValue("Half a thought");
    await expect(entryBox(page)).toBeFocused();
    // Escape at the question is No too: a held key doesn't lose the text.
    await page.keyboard.press("Escape");
    await expect(button(page, "No")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(entryBox(page)).toBeFocused();
    expect(await called(page, "close_journal")).toBe(false);

    await button(page, "Cancel").click();
    await button(page, "Yes").click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    expect(await inStorage(page)).toEqual([]);
  });

  test("Cancel with nothing typed just closes", async ({ page, open }) => {
    await open("journal-write");
    await button(page, "Cancel").click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
  });

  test("what was typed is there again after a crash, also with voice", async ({
    page,
    api,
    open,
  }) => {
    await open("journal-write");
    await entryBox(page).fill("Typed before the lights went out.");
    await crash(page);
    // As from the header, which would record.
    await open("journal");
    await expect(entryBox(page)).toHaveValue("Typed before the lights went out.");
    await expect(button(page, "Stop")).toHaveCount(0);
    await page.keyboard.type(" And after.");
    await button(page, "Save").click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    expect(typedSent(api).map((b) => b.text)).toEqual([
      "Typed before the lights went out. And after.",
    ]);
    await crash(page);
    await open("journal");
    await expect(button(page, "Stop")).toBeEnabled();
  });

  test("an unreachable server: kept here, and sent by the tray panel, once", async ({
    page,
    api,
    open,
  }) => {
    await unreachable(page);
    await open("journal-write");
    await entryBox(page).fill("Written on the train.");
    await button(page, "Save").click();
    await expect(page.getByRole("status")).toHaveText(
      "Can't reach the server. The entry is kept on this PC and sent later.",
    );
    await expect(page).toHaveScreenshot("journal-kept.png");
    await button(page, "Close").last().click();
    await expect.poll(() => called(page, "close_journal")).toBe(true);
    const kept = await inStorage(page);
    expect(kept).toHaveLength(1);

    // Still away at the next start: it stays.
    await crash(page);
    await open("tray");
    expect(await inStorage(page)).toEqual(kept);

    await page.unroute("http://mock/api/journal/typed");
    await crash(page);
    await open("tray");
    await expect.poll(() => typedSent(api).length).toBe(1);
    await expect.poll(() => inStorage(page)).toEqual([]);
    await expect.poll(() => called(page, "emit:data-changed")).toBe(true);
    expect(typedSent(api)[0]).toMatchObject({
      text: "Written on the train.",
      written_at: NOW.toISOString(),
    });
    expect(kept[0]).toContain(typedSent(api)[0]!.id);
    await crash(page);
    await open("tray");
    expect(typedSent(api)).toHaveLength(1);
  });

  test("an entry the server refuses stays, and the others are sent", async ({
    page,
    api,
    open,
  }) => {
    const write = api.handler("writeJournal");
    api.on("writeJournal", (request) => {
      if ((request.body as JournalTyped).text === "Refused") throw new MockError(400, "invalid");
      return write(request);
    });
    await page.addInitScript(() => {
      if (localStorage.getItem("seeded")) return;
      localStorage.setItem("seeded", "yes");
      for (const [id, text] of [
        ["typed-entry-0001", "Refused"],
        ["typed-entry-0002", "Fine"],
      ]) {
        localStorage.setItem(
          `cairn.journal.waiting.${id}`,
          JSON.stringify({ id, written_at: "2026-12-13T20:00:00.000Z", text }),
        );
      }
    });
    await open("tray");
    await expect.poll(() => inStorage(page)).toEqual(["cairn.journal.waiting.typed-entry-0001"]);
    expect(api.journal[0]?.text).toBe("Fine");
  });

  test("another failure keeps the text, and Save tries the same entry again", async ({
    page,
    api,
    open,
  }) => {
    const write = api.handler("writeJournal");
    // It got there, though the answer says otherwise.
    api.on("writeJournal", (request) => {
      write(request);
      throw new MockError(500, "internal");
    });
    await open("journal-write");
    await entryBox(page).fill("First words.");
    await button(page, "Save").click();
    await expect(page.getByText("Couldn't save it")).toBeVisible();
    await expect(entryBox(page)).toHaveValue("First words.");
    await expect(entryBox(page)).toBeFocused();
    await expect(page).toHaveScreenshot("journal-writing-failed.png");

    api.on("writeJournal", write);
    await page.clock.setFixedTime(NOW.getTime() + 60_000);
    await page.keyboard.type(" And a few more.");
    await button(page, "Save").click();
    await expect(page.getByRole("status")).toHaveText("Saved");
    const sent = typedSent(api);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ id: sent[0]!.id, written_at: NOW.toISOString() });
    // One entry, with the words added since.
    expect(api.journal.filter((e) => e.id === sent[0]!.id).map((e) => e.text)).toEqual([
      "First words. And a few more.",
    ]);
  });
});

test.describe("entry points", () => {
  test("Write on the Journal tab opens it to type, with voice too", async ({ page, open }) => {
    await open();
    await button(page, "History").click();
    await button(page, "Journal").click();
    await button(page, "Write").click();
    const opened = (await tauriCalls(page)).filter((c) => c.cmd === "open_journal");
    expect(opened.map((c) => c.args)).toEqual([{ write: true }]);
  });

  test("the Plan header opens the journal", async ({ page, open }) => {
    await open();
    await page.getByRole("button", { name: "New journal entry" }).click();
    await expect.poll(() => called(page, "open_journal")).toBe(true);
  });

  test("the evening check-in offers Talk about it", async ({ page, open }) => {
    await page.setViewportSize({ width: 360, height: 260 });
    await open("popup", {
      checkin_context: {
        slot: {
          slot: "evening",
          logical_date: "2026-12-14",
          at: "2026-12-14T19:00:00.000Z",
          expires_at: "2026-12-14T20:30:00.000Z",
        },
        answered: false,
        basics: [],
        late_night_reasons: null,
        today: { logical_date: "2026-12-14", done_basic_ids: [] },
        game: null,
      },
    });
    await page.getByRole("button", { name: "Good" }).click();
    await page.getByRole("button", { name: "Talk about it" }).click();
    await expect.poll(() => called(page, "open_journal")).toBe(true);
  });
});

test.describe("History", () => {
  test.beforeEach(async ({ page, open }) => {
    await open();
    await page.getByRole("button", { name: "History" }).click();
    // Off the header, so the History icon's tip isn't in the screenshots.
    await page.mouse.move(0, 0);
    await settle(page);
  });

  test("the Journal tab lists entries newest first", async ({ page }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await settle(page);
    const entries = page.locator(".journal-entry");
    await expect(entries).toHaveCount(3);
    await expect(entries.first()).toContainText("Passport form done before lunch");
    await expect(entries.nth(2)).toContainText("Couldn't transcribe it");
    await expect(page).toHaveScreenshot("journal-list.png", { fullPage: true });
  });

  test("the Journal tab searches entries by every word, key points included", async ({ page }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search the journal" });
    const entries = page.locator(".journal-entry");
    await search.fill("Landlord");
    await expect(entries).toHaveCount(2);
    // Both words, in any order: only the entry whose key points have both.
    await search.fill("passport lunch");
    await expect(entries).toHaveCount(1);
    await search.fill("zebra");
    await expect(entries).toHaveCount(0);
    await expect(page.getByText("No matches")).toBeVisible();
    await search.fill("");
    await expect(entries).toHaveCount(3);
  });

  test("the search finds notes from check-ins too, typed or spoken", async ({ page }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const found = page.locator(".journal-list > li");
    // Without a search the tab is the journal.
    await expect(found).toHaveCount(3);
    await page.getByRole("textbox", { name: "Search the journal" }).fill("landlord");
    await expect(found).toHaveCount(5);
    // Among the entries, newest first.
    await expect(found.nth(1)).toContainText("Long day at work.");
    await expect(found.nth(2)).toContainText("Evening check-in · Fri, Dec 11 · Goes in 4 days");
    await expect(found.nth(2).getByRole("img", { name: "Good", exact: true })).toBeVisible();
    await expect(found.nth(2).getByRole("button", { name: "Play" })).toBeVisible();
    // Typed: nothing to play or keep.
    await expect(found.nth(3)).toContainText("Morning check-in · Thu, Dec 10");
    await expect(found.nth(3).getByRole("button")).toHaveCount(0);
    await expect(found.nth(4)).toContainText("Not saved to a check-in · Wed, Dec 9");
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(page).toHaveScreenshot("journal-search.png", { fullPage: true });
  });

  test("a found note's recording can be kept or deleted; its text stays", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await page.getByRole("textbox", { name: "Search the journal" }).fill("heating");
    const found = page.locator(".journal-list > li");
    await expect(found).toHaveCount(2);
    const spoken = found.first();
    await spoken.getByRole("button", { name: "Keep" }).click();
    await expect(spoken).not.toContainText("Goes in");
    expect(api.checkinNotes[0]!.clips[0]!.kept).toBe(true);

    await spoken.getByRole("button", { name: "Delete" }).click();
    await expect(spoken.getByText("Delete the recording?")).toBeVisible();
    await spoken.getByRole("button", { name: "Yes" }).click();
    await expect(spoken.getByRole("button")).toHaveCount(0);
    await expect(spoken).toContainText("The landlord called back about the heating.");

    // One that was never saved is only its recording, so it goes with it.
    const unsaved = found.nth(1);
    await unsaved.getByRole("button", { name: "Delete" }).click();
    await unsaved.getByRole("button", { name: "Yes" }).click();
    await expect(found).toHaveCount(1);
  });

  test("a note said in two recordings has both", async ({ page, api }) => {
    const note = api.checkinNotes[0]!;
    note.clips.push({ ...note.clips[0]!, id: "rec-older-3b", kept: true, delete_after: null });
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await page.getByRole("textbox", { name: "Search the journal" }).fill("called back");
    const found = page.locator(".journal-list > li");
    await expect(found).toHaveCount(1);
    await expect(found.getByRole("button", { name: "Play" })).toHaveCount(2);
    await page.mouse.move(0, 0);
    await settle(page);
    await expect(found).toHaveScreenshot("journal-note-two-recordings.png");
  });

  test("two recordings of a note changed at once both stay changed", async ({ page, api }) => {
    const note = api.checkinNotes[0]!;
    note.clips.push({ ...note.clips[0]!, id: "rec-older-3b" });
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await page.getByRole("textbox", { name: "Search the journal" }).fill("called back");
    // Both are asked for before either is answered.
    const held: (() => void)[] = [];
    await page.route("**/api/audio/*", async (route) => {
      await new Promise<void>((go) => held.push(go));
      await route.fallback();
    });
    const keep = page.locator(".journal-list").getByRole("button", { name: "Keep" });
    await keep.nth(0).click();
    await keep.nth(1).click();
    await expect.poll(() => held.length).toBe(2);
    for (const go of held) go();
    await expect(keep.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(keep.nth(1)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".journal-list")).not.toContainText("Goes in");
  });

  test("notes that couldn't be loaded are missed only by a search", async ({ page, api }) => {
    api.on("listCheckinNotes", () => {
      throw new MockError(404, "not_found");
    });
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await expect(page.locator(".journal-entry")).toHaveCount(3);
    await expect(page.getByText("Couldn't load check-in notes")).toHaveCount(0);
    await page.getByRole("textbox", { name: "Search the journal" }).fill("landlord");
    await expect(page.locator(".journal-entry")).toHaveCount(2);
    await expect(page.getByText("Couldn't load check-in notes")).toBeVisible();
  });

  test("notes that are here stay while they can't be asked again", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await page.getByRole("textbox", { name: "Search the journal" }).fill("landlord");
    await expect(page.locator(".journal-list > li")).toHaveCount(5);
    api.on("listCheckinNotes", () => {
      throw new MockError(502, "bad_gateway");
    });
    api.journal = api.journal.slice(1);
    await page.evaluate(() => window.dispatchEvent(new Event("tauri:data-changed")));
    await expect(page.locator(".journal-list > li")).toHaveCount(4);
    await expect(page.getByText("Couldn't load check-in notes")).toHaveCount(0);
  });

  test("the search stays when the last thing it found is deleted", async ({ page, api }) => {
    api.journal = api.journal.slice(0, 1);
    api.checkinNotes = [];
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search the journal" });
    await search.fill("landlord");
    await page.locator(".journal-entry").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("button", { name: "Yes" }).click();
    await expect(page.getByText("No matches")).toBeVisible();
    await search.fill("");
    await expect(page.getByText("No entries")).toBeVisible();
    await expect(search).toHaveCount(0);
  });

  test("without an entry, check-in notes can still be searched", async ({ page, api }) => {
    api.journal = [];
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    await expect(page.getByText("No entries")).toBeVisible();
    await page.getByRole("textbox", { name: "Search the journal" }).fill("landlord");
    await expect(page.locator(".journal-list > li")).toHaveCount(3);
  });

  test("a typed entry has its text, and nothing to play or transcribe", async ({ page, api }) => {
    api.journal = [
      typedEntry(
        "typed-long-01",
        TODAY,
        20.25,
        "Finished the shelf at last. It holds. Then an early dinner and a walk by the river.",
        { key_points: ["Finished the shelf", "Early dinner and a walk by the river"] },
      ),
      typedEntry("typed-short-01", TODAY, 13, "Lunch outside, first time this month."),
      ...api.journal.slice(0, 1),
    ];
    await button(page, "Journal").click();
    await settle(page);
    const typed = page.locator(".journal-entry").nth(1);
    await expect(typed).toContainText("Lunch outside");
    for (const name of ["Play", "Re-transcribe", "Try again"]) {
      await expect(typed.getByRole("button", { name })).toHaveCount(0);
    }
    const long = page.locator(".journal-entry").first();
    await expect(long.getByRole("button", { name: "Show text" })).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(page.locator(".history-column")).toHaveScreenshot("journal-typed.png");
    await long.getByRole("button", { name: "Show text" }).click();
    await expect(long.locator(".clip-transcript")).toContainText("It holds.");

    await typed.getByRole("button", { name: "Edit" }).click();
    await typed.getByRole("textbox", { name: "Entry" }).fill("Lunch outside.");
    await typed.getByRole("button", { name: "Save" }).click();
    await expect(typed.locator(".clip-transcript")).toHaveText("Lunch outside.");
  });

  test("an entry plays", async ({ page }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    await first.getByRole("button", { name: "Play" }).click();
    await expect(first.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(first.locator(".clip-error")).toHaveCount(0);
  });

  test("a transcript can be corrected", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    // Edit is for what's showing.
    await first.getByRole("button", { name: "Show transcript" }).click();
    await first.getByRole("button", { name: "Edit" }).click();
    const box = first.getByRole("textbox", { name: "Transcript" });
    await box.fill("Slept better than last week.");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first.locator(".clip-transcript")).toHaveText("Slept better than last week.");
    expect(api.journal[0]).toMatchObject({ edited: true });
  });

  test("key points are changed where they are, like a list in a text editor", async ({
    page,
    api,
  }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    const points = first.getByRole("list", { name: "Key points" }).getByRole("listitem");
    const field = (n: number, of: number) =>
      first.getByRole("textbox", { name: `Key point ${n} of ${of}` });
    const [one, two, three] = api.journal[0]!.key_points!;
    const text = api.journal[0]!.text;
    await settle(page);
    const height = (await points.nth(1).boundingBox())!.height;
    await first.getByRole("button", { name: "Edit" }).click();
    await expect(field(1, 6)).toBeFocused();
    await settle(page);
    expect((await points.nth(1).boundingBox())!.height).toBeCloseTo(height, 0);
    await page.mouse.move(0, 0);
    await expect(first).toHaveScreenshot("key-points-editing.png");

    // Down goes to the next one, and Enter makes two of it.
    await page.keyboard.press("ArrowDown");
    await expect(field(2, 6)).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect(field(3, 7)).toBeFocused();
    await page.keyboard.type("Called the bank");
    // Backspace at the start makes one of two, with the cursor between them.
    await page.keyboard.press("Home");
    await page.keyboard.press("Backspace");
    await page.keyboard.type(". ");
    await expect(field(2, 6)).toHaveValue(`${two}. Called the bank`);
    // Pasted lines are points, and blank ones go.
    await field(3, 6).fill("A\n\nB");
    await expect(field(5, 8)).toBeFocused();
    await expect(field(5, 8)).toHaveValue("B");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(points).toHaveCount(7);
    expect(api.journal[0]!.key_points!.slice(0, 4)).toEqual([
      one,
      `${two}. Called the bank`,
      "A",
      "B",
    ]);
    expect(api.journal[0]).toMatchObject({ text, edited: false });
    expect(three).not.toBe("A");

    // Cancel leaves them.
    await first.getByRole("button", { name: "Edit" }).click();
    await field(1, 7).fill("Something else");
    await first.getByRole("button", { name: "Cancel" }).click();
    await expect(points.first()).toHaveText(one!);
  });

  test("without any key point left, the entry shows its text", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    await first.getByRole("button", { name: "Edit" }).click();
    for (let left = 6; left > 0; left--) {
      await first.getByRole("textbox", { name: "Key point 1 of" }).fill("");
      if (left > 1) await page.keyboard.press("Delete");
    }
    await page.route("**/api/journal/*", (route) => route.abort());
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first.locator(".error")).toHaveText("Couldn't save");
    await page.unroute("**/api/journal/*");
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first.locator(".clip-transcript")).toContainText("Slept better than last week.");
    expect(api.journal[0]!.key_points).toBeNull();
  });

  test("a failed transcription can be tried again", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const failed = page.locator(".journal-entry").nth(2);
    await failed.getByRole("button", { name: "Try again" }).click();
    await expect(failed.getByText("Transcribing…")).toBeVisible();
    expect(api.requests.some((r) => r.name === "retranscribeJournal")).toBe(true);
  });

  test("a finished entry can be transcribed again, unless corrected", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    await first.getByRole("button", { name: "Edit" }).click();
    await first.getByRole("button", { name: "Save" }).click();
    // Only its key points.
    await expect(first.getByRole("button", { name: "Re-transcribe" })).toBeVisible();
    await first.getByRole("button", { name: "Show transcript" }).click();
    await first.getByRole("button", { name: "Edit" }).click();
    await first.getByRole("button", { name: "Save" }).click();
    await expect(first.getByRole("button", { name: "Re-transcribe" })).toHaveCount(0);

    const second = page.locator(".journal-entry").nth(1);
    await second.getByRole("button", { name: "Re-transcribe" }).click();
    await expect(second.getByText("Transcribing…")).toBeVisible();
    expect(api.requests.filter((r) => r.name === "retranscribeJournal")).toHaveLength(1);
  });

  test("deleting an entry asks once", async ({ page, api }) => {
    await page.getByRole("button", { name: "Journal", exact: true }).click();
    const first = page.locator(".journal-entry").first();
    await first.getByRole("button", { name: "Delete" }).click();
    await first.getByRole("button", { name: "Yes" }).click();
    await expect(page.locator(".journal-entry")).toHaveCount(2);
    expect(api.journal).toHaveLength(2);
  });

  test("a day lists its entries", async ({ page }) => {
    const group = page.getByRole("region", { name: "Journal" }).first();
    await expect(group.locator(".journal-entry")).toHaveCount(1);
    await expect(group).toContainText("9:30 AM");
  });

  test("a long entry shows its key points until the transcript is asked for", async ({ page }) => {
    const entry = page.getByRole("region", { name: "Journal" }).first().locator(".journal-entry");
    const text = entry.locator(".clip-transcript");
    const points = entry.getByRole("list", { name: "Key points" }).getByRole("listitem");
    await expect(points).toHaveCount(6);
    await expect(points.first()).toHaveText("Slept better than last week");
    await expect(text).toHaveCount(0);
    await entry.getByRole("button", { name: "Show transcript" }).click();
    await expect(text).toHaveText(/^Slept better than last week\./);
    await entry.getByRole("button", { name: "Show key points" }).click();
    await expect(points).toHaveCount(6);
  });

  test("a long transcript without key points shows its first lines until opened", async ({
    page,
    api,
  }) => {
    api.journal = api.journal.map((e) => ({ ...e, key_points: null }));
    await page.reload();
    await page.getByRole("button", { name: "History" }).click();
    await settle(page);
    const entry = page.getByRole("region", { name: "Journal" }).first().locator(".journal-entry");
    const text = entry.locator(".clip-transcript");
    const clamped = await text.evaluate((el) => el.clientHeight);
    await entry.getByRole("button", { name: "Show all" }).click();
    expect(await text.evaluate((el) => el.clientHeight)).toBeGreaterThan(clamped);
    await entry.getByRole("button", { name: "Show less" }).click();
    expect(await text.evaluate((el) => el.clientHeight)).toBe(clamped);
  });
});
