import { test as base, expect, type Locator, type Page } from "@playwright/test";
import { HOME, LOCAL, MockApi, NOW } from "./mock-api.ts";

type Options = {
  /** Cairn is open in a browser, not in its desktop app. */
  inBrowser: boolean;
};

type Fixtures = {
  /** The fake server, installed before the page loads. Change its state before `open`. */
  api: MockApi;
  /** Loads a window of the app ("" for the main window, "glance", ...) and waits for it to settle. */
  open: (hash?: string, overrides?: Record<string, unknown>) => Promise<void>;
};

export const test = base.extend<Fixtures & Options>({
  inBrowser: [false, { option: true }],
  api: async ({ page, inBrowser, baseURL }, use) => {
    const api = new MockApi();
    await api.install(page);
    if (inBrowser) {
      await api.installBrowser(page, baseURL ?? "");
    } else {
      // How the pages know that they're in the app (src/shell.ts).
      await page.addInitScript(() => Object.assign(window, { __TAURI_INTERNALS__: {} }));
    }
    await page.clock.setFixedTime(NOW);
    await use(api);
    expect(api.problems, "requests the fake server couldn't answer").toEqual([]);
  },
  open: async ({ page, api, inBrowser }, use) => {
    await use(async (hash = "", overrides = {}) => {
      if (inBrowser) {
        await page.goto(hash ? `/#${hash}` : "/");
        await quiet(page, api);
        return;
      }
      await page.addInitScript((o) => {
        window.cairnTauri = { calls: [], overrides: o };
      }, overrides);
      await page.goto(hash ? `/#${hash}` : "/");
      await settle(page);
    });
  },
});

/**
 * For a picture of a page that shows its own address: the server's port in place of the tests', which
 * CAIRN_UI_PORT changes.
 */
export const showServersPort = (page: Page): Promise<void> =>
  page.evaluate(() => {
    const texts = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      node.nodeValue = (node.nodeValue ?? "").replaceAll(`:${location.port}`, ":4180");
    }
  });

/** An override for `open`: paired with a server at this address. */
export const pairedWith = (server_url: string) => ({
  load_pairing: { server_url, device_id: "desktop-0001", token: "test-token" },
});
/** On the server's own PC. */
export const ON_SERVERS_PC = pairedWith(LOCAL);

/** Connected on the home network to a server on another machine. */
export const ON_ANOTHER_PC = {
  load_pairing: { ...pairedWith(HOME).load_pairing, certificate: "ab".repeat(32) },
};

/** Before `open`, for a picture: random bytes that count up, so the recovery key is always the same. */
export const sameKey = (page: Page): Promise<unknown> =>
  page.addInitScript(() => {
    let next = 0;
    crypto.getRandomValues = (array) => {
      if (array instanceof Uint8Array) for (let i = 0; i < array.length; i++) array[i] = next++;
      return array;
    };
  });

/** Makes a desktop command reject from now on, with the shell's word for why; null: work again. */
export const failWith = (page: Page, cmd: string, word: string | null) =>
  page.evaluate(
    ([c, w]) => {
      window.cairnTauri!.failures = w === null ? {} : { [c]: w };
    },
    [cmd, word] as const,
  );

/** Waits for fonts and for the first round of requests to finish. */
export async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => document.fonts.ready);
}

/** The same in a browser, where one request is always waiting for other devices' changes. */
export async function quiet(page: Page, api: MockApi): Promise<void> {
  await page.waitForLoadState();
  let asked = -1;
  await expect
    .poll(
      () => {
        const before = asked;
        asked = api.requests.length;
        return asked === before;
      },
      { intervals: [300] },
    )
    .toBe(true);
  await page.evaluate(() => document.fonts.ready);
}

/** The desktop commands the page has called so far. */
export async function tauriCalls(page: Page): Promise<{ cmd: string; args: unknown }[]> {
  return page.evaluate(() => window.cairnTauri?.calls ?? []);
}

/** The pages of Settings asked of the shell, by a window that isn't the main one. */
export const settingsOpened = async (page: Page): Promise<unknown[]> =>
  (await tauriCalls(page)).filter((c) => c.cmd === "open_settings").map((c) => c.args);

/** What was copied with the shell's own command, for secrets or for the rest. */
export const copied = async (
  page: Page,
  cmd: "copy_secret" | "copy_text" = "copy_secret",
): Promise<string[]> =>
  (await tauriCalls(page))
    .filter((c) => c.cmd === cmd)
    .map((c) => (c.args as { text: string }).text);

/** Before `open`: whether Windows shows 12-hour times, as the shell says before the page loads. */
export const windowsHours = (page: Page, hour12: boolean): Promise<unknown> =>
  page.addInitScript((v) => Object.assign(window, { __CAIRN_HOUR12__: v }), hour12);

/** Runs one of a task row's ⋯ actions, the way a mouse does. */
export async function more(row: Locator, action: string): Promise<void> {
  await row.hover();
  await row.getByRole("button", { name: "More actions" }).click();
  await row.getByRole("menuitem", { name: action }).click();
}

export { expect };

/**
 * Before `open`, with Chromium's fake microphone: one with this name that only lets its sound
 * through after `microphoneSounds`, like a mixer's while the mixer isn't running.
 */
export const silentMicrophone = (page: Page, name: string): Promise<unknown> =>
  page.addInitScript((label) => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async (wanted) => {
      // The microphone first: only a page that listens may start sound without a click.
      const microphone = await real(wanted);
      const audio = new AudioContext();
      const gain = audio.createGain();
      gain.gain.value = 0;
      const out = audio.createMediaStreamDestination();
      audio.createMediaStreamSource(microphone).connect(gain).connect(out);
      for (const track of out.stream.getTracks()) {
        Object.defineProperty(track, "label", { value: `Default - ${label}` });
        track.getSettings = () => ({ deviceId: "default" });
      }
      Object.assign(window, { microphoneGain: gain.gain });
      return out.stream;
    };
  }, name);

export const microphoneSounds = (page: Page, on: boolean): Promise<void> =>
  page.evaluate(
    (value) => {
      (window as unknown as { microphoneGain: AudioParam }).microphoneGain.value = value;
    },
    on ? 1 : 0,
  );
