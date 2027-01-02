import type { Page, Route } from "@playwright/test";
import {
  nextRepeat,
  routes,
  type AnswerRequest,
  type AudioClip,
  type BackupsChanges,
  type BackupsInput,
  type Basic,
  type BasicChanges,
  type CalendarChanges,
  type CaptureItem,
  type CalendarEvent,
  type CalendarSource,
  type CalendarStatus,
  type Checkin,
  type CheckinNote,
  type ClaimRequest,
  type Device,
  type EventInput,
  type ExtraDownload,
  type GameInput,
  type HistoryDay,
  type JournalEntry,
  type JournalChanges,
  type JournalTyped,
  type JournalUpload,
  type NewEventInput,
  type NoteInput,
  type RouteDef,
  type ScheduleSlot,
  type ServerInfo,
  type ServerStatus,
  type Settings,
  type SettingsChanges,
  type Task,
  type SetupRequest,
  type TailscaleAddress,
  type VoiceRequest,
} from "@cairn/shared";

/** The fixed "now" of every UI test: 3:00 PM in New York on Monday, Dec 14 2026. */
export const NOW = new Date("2026-12-14T20:00:00.000Z");
export const TODAY = "2026-12-14";
/** The same server at addresses like real ones, for tests that show them. */
export const TAILNET = "https://pc-name.tailnet.ts.net";
export const LOCAL = "http://127.0.0.1:4181";
/** The same one in a container on another machine: `api.container()`. */
export const HOME = "https://192.168.1.50:4182";
/** What `docker exec cairn pair` shows, for a browser. */
export const BROWSER_CODE = "K7QM-4XRT-9WPB";
const withoutDashes = (code: string) => code.replaceAll("-", "");
/** What a phone's camera reads: a home address, a pairing code and a certificate's hash. */
export const PHONE_URL =
  "http://192.168.1.20:4182/#K7QM4XRT.AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";

const DAY_MS = 86_400_000;

/** A logical date `n` days before today (negative: after). */
export function daysAgo(n: number): string {
  return new Date(Date.parse(`${TODAY}T12:00:00.000Z`) - n * DAY_MS).toISOString().slice(0, 10);
}

/** An instant on today's calendar, New York time (UTC-5 in December). */
function at(date: string, hour: number, minute = 0): string {
  return new Date(Date.parse(`${date}T00:00:00.000Z`) + ((hour + 5) * 60 + minute) * 60_000)
    .toISOString()
    .replace(/\.\d{3}Z$/, ".000Z");
}

/** A device last seen `minutes` ago. */
export function device(id: string, name: string, kind: Device["kind"], minutes: number): Device {
  return {
    id,
    name,
    kind,
    created_at: "2026-12-01T12:00:00.000Z",
    last_active_at: new Date(NOW.getTime() - minutes * 60_000).toISOString(),
  };
}

/** A repeating task whose day is still to come: it's under Repeating, not in the backlog. */
const isToCome = (t: Task) => Boolean(t.repeat) && (t.scheduled_date ?? "") > TODAY;

export function task(id: string, title: string, extra: Partial<Task> = {}): Task {
  return {
    id,
    title,
    description: null,
    status: "open",
    parent_id: null,
    scheduled_date: null,
    due_date: null,
    starred: false,
    pick_date: null,
    pick_order: null,
    rolled_count: 0,
    source: "manual",
    created_at: "2026-12-01T12:00:00.000Z",
    completed_at: null,
    ...extra,
  };
}

export function event(
  id: string,
  title: string,
  date: string,
  from: number,
  to: number,
): CalendarEvent {
  return {
    id,
    calendar_id: "primary",
    title,
    all_day: false,
    busy_only: false,
    work: false,
    start: at(date, from),
    end: at(date, to),
    html_link: `https://calendar.google.com/calendar/event?eid=${id}`,
    editable: true,
    recurring: false,
  };
}

const basics: Basic[] = [
  { id: "basic-teeth-am", label: "Brush teeth", active: true, sort: 0 },
  { id: "basic-meds-0001", label: "Take meds", active: true, sort: 1 },
  { id: "basic-outside01", label: "Go outside", active: true, sort: 2 },
  { id: "basic-water-001", label: "Drink water", active: true, sort: 3 },
];

// A small deterministic generator, so the History fixtures are varied but never change.
function generator(seed: number) {
  let s = seed;
  return () => (s = (s * 16_807) % 2_147_483_647) / 2_147_483_647;
}

function clip(id: string, date: string, kept: boolean, transcript = SAID): AudioClip {
  return {
    id,
    duration_s: 6.2,
    transcript,
    kept,
    checkin_id: `checkin-${date}-evening`,
    created_at: at(date, 18, 10),
    delete_after: kept ? null : new Date(NOW.getTime() + 4 * DAY_MS).toISOString(),
  };
}

const SAID = "Slept badly but the walk at lunch helped. Mostly fine after that.";

/** A check-in's note: typed, or said in one recording. */
function checkinNote(
  slot: "morning" | "evening",
  date: string,
  mood: number,
  text: string,
  recording?: { id: string; kept: boolean },
): CheckinNote {
  return {
    id: `checkin-${date}-${slot}`,
    slot,
    logical_date: date,
    at: at(date, slot === "morning" ? 11 : 21, 5),
    mood,
    text,
    clips: recording ? [clip(recording.id, date, recording.kept, text)] : [],
  };
}

/** A recording whose check-in was closed without saving it. */
function unsavedNote(id: string, date: string, text: string): CheckinNote {
  const recording = { ...clip(id, date, false, text), checkin_id: null };
  return {
    id,
    slot: null,
    logical_date: date,
    at: recording.created_at,
    mood: null,
    text,
    clips: [recording],
  };
}

/** Today: one game played three times, and another once. Other days: one session or none. */
function gamesOf(n: number, date: string, played: boolean): HistoryDay["games"] {
  const session = (name: string, h: number, m: number, minutes: number) => ({
    name,
    started_at: at(date, h, m),
    minutes,
    worth_it: null,
  });
  if (n === 0) {
    return [
      session("Valheim", 13, 10, 57),
      session("Celeste", 15, 0, 25),
      session("Valheim", 18, 40, 7),
      { ...session("Valheim", 20, 15, 18), worth_it: "yes" as const },
    ];
  }
  return played
    ? [{ name: "Valheim", started_at: at(date, 19, 30), minutes: 95, worth_it: "yes" }]
    : [];
}

/** Today's events as History keeps them; older days have only their counts. */
const PAST_EVENTS: HistoryDay["event_list"] = [
  {
    id: "h-trip",
    calendar_id: "primary",
    title: "Lisbon trip",
    all_day: true,
    busy_only: false,
    work: false,
    html_link: null,
    editable: false,
    recurring: false,
    start: TODAY,
    end: daysAgo(-2),
  },
  {
    id: "h-standup",
    calendar_id: "primary",
    title: "Standup",
    all_day: false,
    busy_only: false,
    work: false,
    html_link: null,
    editable: false,
    recurring: false,
    start: at(TODAY, 10),
    end: at(TODAY, 10, 15),
  },
  {
    id: "h-busy",
    calendar_id: "work",
    title: "Busy",
    all_day: false,
    busy_only: true,
    work: true,
    html_link: null,
    editable: false,
    recurring: false,
    start: at(TODAY, 13),
    end: at(TODAY, 14),
  },
];

const ticked = (list: Basic[]) => ({
  basics_done: list.map((b) => b.label),
  basic_ids_done: list.map((b) => b.id),
});

const unrecorded = {
  checkins: [],
  basics_done: [],
  basic_ids_done: [],
  tasks_done: [],
  events: null,
  event_list: null,
  screen_time: null,
  phone_screen_time: null,
  games: [],
  notes: [],
  imported: [],
  imported_done: [],
} satisfies Partial<HistoryDay>;

function historyDay(n: number, rnd: () => number): HistoryDay {
  const date = daysAgo(n);
  const empty: HistoryDay = {
    logical_date: date,
    checkins: [],
    basics_done: [],
    basic_ids_done: [],
    // Basics began with Cairn's own days (under 90 days ago).
    basics_total: n < 90 ? basics.filter((b) => b.active).length : 0,
    basic_ids: n < 90 ? basics.filter((b) => b.active).map((b) => b.id) : [],
    tasks_done: [],
    events: null,
    event_list: null,
    screen_time: null,
    phone_screen_time: null,
    games: [],
    notes: [],
    imported: [],
    imported_done: [],
    journal: [],
  };
  // Further back than Cairn's own days (All): Daylio days, then a Finch stretch.
  if (n >= 100) {
    if (n % 2 === 1) return empty;
    return {
      ...empty,
      imported: [
        {
          source: "daylio",
          at: at(date, 20),
          mood: 1 + (n % 5),
          tags: n % 4 === 0 ? ["friends", "walk"] : ["gaming"],
          note: n === 100 ? "Quiet evening in." : null,
        },
      ],
    };
  }
  if (n >= 90) {
    return {
      ...empty,
      imported_done: ["Brush teeth", "Drink water", "Stretch", "Step outside"]
        .slice(0, 2 + (n % 3))
        .map((label) => ({ source: "finch", label })),
    };
  }
  if (n > 20 && n < 26) return empty;
  const slots = (["morning", "afternoon", "evening"] as const).filter(() => rnd() > 0.25);
  const hour = { morning: 11, afternoon: 16, evening: 21 } as const;
  return {
    ...empty,
    checkins: slots.map((slot) => {
      const recorded = slot === "evening" && n % 3 === 0;
      const stored = clip(`rec-day-${n}`, date, n % 2 === 0);
      return {
        id: `checkin-${date}-${slot}`,
        slot,
        responded_at: at(date, hour[slot], 5),
        mood: 1 + Math.floor(rnd() * 5),
        energy: rnd() > 0.5 ? 1 + Math.floor(rnd() * 5) : null,
        late_night: null,
        tags: rnd() > 0.6 ? ["Work"] : [],
        note: recorded ? stored.transcript : null,
        clips: recorded ? [stored] : [],
      };
    }),
    ...ticked(basics.filter((b) => b.id !== "basic-outside01" && rnd() > 0.3)),
    tasks_done:
      n % 2 === 0 ? ["Call the dentist", "Return the parcel"].slice(0, n % 3 === 0 ? 2 : 1) : [],
    events: { count: Math.floor(rnd() * 6), minutes: Math.floor(rnd() * 300), without_busy: null },
    ...(n === 0 && {
      events: { count: 3, minutes: 75, without_busy: { count: 2, minutes: 15 } },
      event_list: PAST_EVENTS,
    }),
    screen_time: {
      games: Math.floor(rnd() * 3 * 3600),
      youtube: Math.floor(rnd() * 3600),
      reddit: Math.floor(rnd() * 1800),
      other: Math.floor(rnd() * 4 * 3600),
    },
    games: gamesOf(n, date, rnd() > 0.5),
    // Fixed values, so the random sequence (and the other days) stays as it was.
    phone_screen_time:
      n % 4 === 3
        ? null
        : {
            games: 0,
            youtube: 2400 + n * 60,
            twitch: n % 3 === 0 ? 900 : 0,
            browser: 1700,
            social: 1500,
            video: 0,
            other: 1800,
          },
    notes: n === 2 ? ["Ask about the lease renewal."] : [],
  };
}

/** A six-second tone, so the player has something to play. */
function wav(): Buffer {
  const rate = 8000;
  const n = rate * 6;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVEfmt ", 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(Math.sin(i / 6) * 2000), 44 + i * 2);
  return buf;
}

type Call = {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
};

type Handler = (call: Call) => unknown;

/** Thrown by a handler: the request fails with this status and error code. */
export class MockError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

/** An event as the server returns it after a write: its instants in UTC. */
function written(input: EventInput, id: string): CalendarEvent {
  const iso = (v: string) => (input.all_day ? v : new Date(v).toISOString());
  return {
    id,
    calendar_id: input.calendar_id,
    title: input.title,
    all_day: input.all_day,
    busy_only: false,
    work: false,
    start: iso(input.start),
    end: iso(input.end),
    html_link: `https://www.google.com/calendar/event?eid=${id}`,
    editable: true,
    recurring: false,
  };
}

function entry(
  id: string,
  date: string,
  hour: number,
  text: string,
  status: JournalEntry["status"] = "done",
  key_points: string[] | null = null,
): JournalEntry {
  return {
    id,
    logical_date: date,
    recorded_at: at(date, hour),
    duration_s: 4 * 60 + 12,
    text,
    status,
    edited: false,
    key_points,
  };
}

/** A typed entry, for a test that needs one. */
export const typedEntry = (
  id: string,
  date: string,
  hour: number,
  text: string,
  more: Partial<JournalEntry> = {},
): JournalEntry => ({ ...entry(id, date, hour, text), duration_s: 0, typed: true, ...more });

/**
 * A fake Cairn server for one test. Requests to http://mock are matched against the shared route
 * table, request bodies are checked with the route's schema, and every response is parsed with the
 * route's response schema, so a fixture that drifts from the API fails the test. Requests with no
 * handler, and any schema failure, land in `problems`, which the test fixture asserts is empty.
 */
export class MockApi {
  /** Everything is set up, unless a test says otherwise (`newServer`). */
  server: ServerInfo = {
    name: "DESKTOP-7Q2K",
    version: "1.0.0",
    set_up: true,
    extras: { calendar: true, voice: true, key_points: true, unpack: true },
    calendar_available: true,
    voice_available: false,
    key_points_available: false,
    phone_app: null,
  };
  /** Voice as a download, where `server.voice_available` says so. Changed with `voiceIs`. */
  voice: ExtraDownload = {
    id: "voice",
    state: "off",
    size: 750_346_568,
    done: 0,
    disk: 836_757_119,
    ram: 1_500_000_000,
    problem: null,
  };
  /** Key points, the same way. Changed with `pointsAre`. */
  points: ExtraDownload = {
    id: "key_points",
    state: "off",
    size: 4_243_003_098,
    done: 0,
    disk: 4_267_695_776,
    ram: 3_700_000_000,
    problem: null,
  };
  /** How the Google sign-in stands. Whether there is one is `server.extras.calendar`. */
  google: Pick<CalendarStatus, "needs_reauth" | "sign_in_problem" | "client_entered"> = {
    needs_reauth: false,
  };
  status: ServerStatus = {
    home_network: true,
    disk_encrypted: true,
    backups: {
      state: "on",
      folder: "D:\\Cairn backup",
      running: false,
      last_at: at(daysAgo(1), 20),
      checked_at: at(daysAgo(3), 20),
      remind: true,
    },
    leaves: [
      { id: "google_calendar", on: true },
      { id: "claude", on: true },
      { id: "tailscale", on: true },
      { id: "offsite_backup", on: false },
    ],
  };
  /** The backups' key, while they're on. */
  /** Where phones are told to find the server away from home. */
  tailscale: string | null = null;
  recoveryKey: string | null = "2345-6789-ABCD-EFGH-JKMN-PQRS";
  /** Nothing recorded and nothing made yet, on any day. */
  empty = false;
  tasks: Task[] = [
    task("task-passport", "Renew passport", { pick_date: TODAY, pick_order: 0, starred: true }),
    task("task-haircut", "Book a haircut", { pick_date: TODAY, pick_order: 1 }),
    task("task-shelf01", "Fix the shelf", { description: "The one by the door." }),
    task("task-ink00001", "Order printer ink"),
    task("task-landlord", "Reply to the landlord", { due_date: daysAgo(-2) }),
    task("goal-spanish", "Learn Spanish", { status: "someday" }),
  ];
  events: CalendarEvent[] = [
    event("event-standup", "Standup", TODAY, 10, 10.25),
    event("event-dentist", "Dentist", TODAY, 16.5, 17.25),
    event("event-dinner1", "Dinner with Sam", daysAgo(-2), 19, 21),
  ];
  /** What was typed and said at check-ins, newest first, as the server lists it. */
  checkinNotes: CheckinNote[] = [
    checkinNote(
      "evening",
      daysAgo(3),
      4,
      "The landlord called back about the heating. They're sending someone on Thursday.",
      { id: "rec-older-03", kept: false },
    ),
    checkinNote("morning", daysAgo(4), 2, "Still no word from the landlord."),
    unsavedNote("rec-loose-05", daysAgo(5), "Ask the landlord about the heating again."),
    checkinNote("evening", daysAgo(6), 3, SAID, { id: "rec-older-06", kept: true }),
  ];
  /** Newest first, as the server lists them. */
  journal: JournalEntry[] = [
    entry(
      "journal-today-01",
      TODAY,
      9.5,
      "Slept better than last week. The morning felt slow, but I got the passport form done before lunch. " +
        "After that I mostly worked through the backlog: the shelf, the printer ink, and finally the reply " +
        "to the landlord, which took far less time than I had been dreading. The break reminders helped " +
        "more than I expected; each time one came up I did one small thing around the flat instead of " +
        "scrolling. In the evening I cooked instead of ordering, and went for a short walk before it got " +
        "dark. I want to keep the mornings slow like this and get to bed before midnight.",
      "done",
      [
        "Slept better than last week",
        "Passport form done before lunch",
        "Worked through the backlog, including the reply to the landlord",
        "Break reminders led to small jobs around the flat",
        "Cooked dinner and went for a walk",
        "Wants to keep slow mornings and be in bed before midnight",
      ],
    ),
    entry(
      "journal-older-02",
      daysAgo(2),
      22,
      "Long day at work. I kept putting off the email to the landlord and felt worse each time I looked at it. The walk after dinner helped more than I expected.",
    ),
    entry("journal-older-05", daysAgo(5), 21.5, "", "failed"),
  ];
  doneBasics: string[] = ["basic-teeth-am"];
  /** The basics each day has. */
  basics: Basic[] = basics;
  /** Basics as Settings saves them (the rest of the mock reads `basics`). */
  savedBasics: Basic[] = basics.map((b) => ({ ...b }));
  /** A stretch of History with nothing recorded: from this many days ago back to that many. */
  historyGap: [number, number] | null = null;
  /** Today's latest check-in, while nobody has answered it. */
  unanswered: ScheduleSlot | null = null;
  note = "";
  settings: Settings = {
    timezone: "America/New_York",
    day_boundary_hour: 5,
    day_boundary_next: null,
    checkin_times: { morning: "11:00", afternoon: "16:00", evening: "21:00", late_night: "02:00" },
    checkins_on: { morning: true, afternoon: true, evening: true, late_night: true },
    checkins_from: "2026-12-04T05:00:00.000Z",
    late_night_reasons: ["Gaming", "Scrolling", "Work", "Can't sleep", "Other"],
  };
  calendars: CalendarSource[] = [
    {
      id: "primary",
      name: "Personal",
      primary: true,
      busy_only: false,
      writable: true,
      selected: true,
      work: false,
    },
    {
      id: "family-calendar",
      name: "Family",
      primary: false,
      busy_only: false,
      writable: true,
      selected: false,
      work: false,
    },
    {
      id: "work-calendar",
      name: "Work",
      primary: false,
      busy_only: true,
      writable: false,
      selected: true,
      work: true,
    },
  ];
  /** The ones that can connect, newest first. The UI tests' own is `desktop-0001`. */
  devices: Device[] = [
    device("phone-0001", "Phone", "phone", 12),
    device("desktop-0001", "PC", "desktop", 0),
    device("laptop-0001", "Laptop", "desktop", 3 * 24 * 60),
  ];
  /** Every request, in order, by route name. */
  readonly requests: { name: string; query: string; body: unknown }[] = [];
  readonly problems: string[] = [];
  /**
   * The browser that Cairn is open in, at `BROWSER_CODE`'s server; null: it isn't connected. Not for
   * the desktop app's pages, which are signed in by the shell.
   */
  browser: { device: Device | null } | null = null;
  /** What a browser passed on from Google. */
  readonly googleAnswers: string[] = [];
  /** The check-ins on the schedule. */
  slots: ScheduleSlot[] = [];
  /** Another device has them. */
  claimedElsewhere = false;
  /** What tells the page that another device changed something. */
  private changed: (() => void)[] = [];
  private version = 1;

  private readonly handlers: Partial<Record<keyof typeof routes, Handler>> = {
    serverInfo: () => this.server,
    setUp: ({ body }) => {
      if (this.server.set_up) throw new MockError(409, "already_set_up");
      const { basics: chosen, ...settings } = body as SetupRequest;
      this.settings = { ...this.settings, ...settings };
      this.basics = chosen.map((b, sort) => ({ ...b, active: true, sort }));
      this.savedBasics = this.basics;
      this.server = { ...this.server, set_up: true };
      return this.server;
    },
    serverStatus: () => this.status,
    listExtras: () => ({ extras: this.extras() }),
    // As the server: it goes on from what it has.
    downloadExtra: ({ params }) => {
      const extra = this.extra(params.id);
      if (extra.state === "on") return extra;
      return this.extraIs(extra.id, { state: "downloading", problem: null });
    },
    removeExtra: ({ params }) =>
      this.extraIs(this.extra(params.id).id, { state: "off", done: 0, problem: null }),
    // As the server: the first one starts at once.
    setBackups: ({ body }) => {
      const { folder, key } = body as BackupsInput;
      const { state } = this.status.backups;
      if (state === "fixed") throw new MockError(409, "fixed");
      if (state === "off" && !key) throw new MockError(400, "key_missing");
      if (state === "on" && key && key !== this.recoveryKey) throw new MockError(409, "other_key");
      this.recoveryKey = key ?? this.recoveryKey;
      return this.setBackups({ state: "on", folder, running: true, last_at: null });
    },
    changeBackups: ({ body }) => this.setBackups(body as BackupsChanges),
    recoveryKey: () => {
      if (this.recoveryKey === null) throw new MockError(404, "not_found");
      return { key: this.recoveryKey };
    },
    alerts: () => ({ alerts: [] }),
    me: () => this.browser?.device ?? device("desktop-0001", "PC", "desktop", 0),
    connectBrowser: ({ body }) => {
      const { code, name } = body as { code: string; name: string };
      if (!withoutDashes(BROWSER_CODE).startsWith(withoutDashes(code)))
        throw new MockError(401, "invalid_code");
      const found = device("browser-0001", name, "desktop", 0);
      this.browser = { device: found };
      this.devices = [found, ...this.devices.filter((d) => d.id !== found.id)];
      return { device_id: found.id };
    },
    disconnectBrowser: () => {
      this.devices = this.devices.filter((d) => d.id !== "browser-0001");
      this.browser = { device: null };
      return { deleted: true };
    },
    changes: async ({ query }) => {
      const version = () => `v${this.version}`;
      if (query.get("since") === version()) {
        await new Promise<void>((resolve) => this.changed.push(resolve));
        if (this.browser?.device === null) throw new MockError(401, "unauthorized");
      }
      return { version: version(), changed: true };
    },
    claimCheckin: ({ body }) => {
      const { slot, logical_date } = body as ClaimRequest;
      return {
        claimed: !this.claimedElsewhere,
        checkin: this.checkin(slot, logical_date, "pending"),
      };
    },
    answerCheckin: ({ body }) => {
      const { slot, logical_date, mood } = body as AnswerRequest;
      if (this.unanswered?.slot === slot) this.unanswered = null;
      const checkin = { ...this.checkin(slot, logical_date, "answered"), mood: mood ?? null };
      return { accepted: true, checkin };
    },
    releaseCheckin: () => this.checkin("afternoon", TODAY, "pending"),
    listDevices: () => ({ devices: this.devices }),
    deleteDevice: ({ params }) => {
      const left = this.devices.filter((d) => d.id !== params.id);
      if (left.length === this.devices.length) throw new MockError(404, "not_found");
      this.devices = left;
      return { deleted: true };
    },
    homeNetwork: () => ({
      urls: [new URL(PHONE_URL.replace("http:", "https:")).origin],
      certificate_sha256: "ab".repeat(32),
      tailscale_url: this.tailscale,
    }),
    setTailscale: ({ body }) => {
      this.tailscale = (body as TailscaleAddress).url;
      return { url: this.tailscale };
    },
    createPairingCode: () => ({
      code: "K7QM-4XRT",
      expires_at: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    }),
    createPhoneLink: () => ({
      url: PHONE_URL,
      ...this.toType,
      expires_at: new Date(NOW.getTime() + 10 * 60_000).toISOString(),
    }),
    schedule: () => ({
      generated_at: NOW.toISOString(),
      checkins_on: true,
      days: [{ logical_date: TODAY, starts_at: at(TODAY, 5), ends_at: at(daysAgo(-1), 5) }],
      slots: this.slots,
      basics: this.basics,
      late_night_reasons: this.settings.late_night_reasons,
      today: { logical_date: TODAY, done_basic_ids: this.doneBasics },
    }),
    getSettings: () => this.settings,
    // As the server: a new day end waits for the next boundary.
    patchSettings: ({ body }) => {
      const {
        day_boundary_hour: wanted,
        checkin_times,
        checkins_on,
        ...rest
      } = body as SettingsChanges;
      const old = this.settings;
      const hour = old.day_boundary_hour;
      this.settings = {
        ...old,
        ...rest,
        checkin_times: { ...old.checkin_times, ...checkin_times },
        checkins_on: { ...old.checkins_on, ...checkins_on },
      };
      if (wanted !== undefined) {
        this.settings.day_boundary_next =
          wanted === hour ? null : { hour: wanted, from: at(daysAgo(-1), Math.max(hour, wanted)) };
      }
      return this.settings;
    },
    getNote: () => ({ text: this.note, updated_at: null }),
    putNote: ({ body }) => {
      // The server's merge has its own tests: here, another device's line goes first.
      const { text, base } = body as NoteInput;
      const alone = base === undefined || base === this.note || text === this.note;
      this.note = alone ? text : `${this.note}\n${text}`;
      return { text: this.note, updated_at: NOW.toISOString() };
    },
    listBasics: () => ({ basics: this.savedBasics.toSorted((a, b) => a.sort - b.sort) }),
    putBasic: ({ params, body }) => {
      const saved: Basic = { ...(body as Omit<Basic, "id">), id: params.id ?? "" };
      this.savedBasics = [...this.savedBasics.filter((b) => b.id !== params.id), saved];
      return saved;
    },
    patchBasic: ({ params, body }) => {
      const old = this.savedBasics.find((b) => b.id === params.id)!;
      const saved: Basic = { ...old, ...(body as BasicChanges) };
      this.savedBasics = this.savedBasics.map((b) => (b === old ? saved : b));
      return saved;
    },
    orderBasics: ({ body }) => {
      const { ids } = body as { ids: string[] };
      this.savedBasics = this.savedBasics
        .map((b) => (ids.includes(b.id) ? { ...b, sort: ids.indexOf(b.id) } : b))
        .toSorted((a, b) => a.sort - b.sort);
      return { basics: this.savedBasics };
    },
    logBasic: ({ params, body }) => {
      const { done, logical_date } = body as { done: boolean; logical_date: string };
      const id = params.id ?? "";
      this.doneBasics = done ? [...this.doneBasics, id] : this.doneBasics.filter((b) => b !== id);
      return { basic_id: id, logical_date, done };
    },
    getCalendar: () => this.calendarStatus(),
    patchCalendar: ({ params, body }) => {
      this.calendars = this.calendars.map((c) =>
        c.id === params.id ? { ...c, ...(body as CalendarChanges) } : c,
      );
      return this.calendarStatus();
    },
    putCalendarClient: () => {
      this.server = { ...this.server, calendar_available: true };
      this.google = { ...this.google, client_entered: true };
      return this.calendarStatus();
    },
    // A link of its own each time, as the server makes them.
    connectCalendar: () => {
      this.google = { ...this.google, sign_in_problem: undefined };
      const links = this.requests.filter((r) => r.name === "connectCalendar").length;
      return { auth_url: `https://accounts.example/sign-in?state=${links}` };
    },
    disconnectCalendar: () => {
      this.connectGoogle(false);
      return this.calendarStatus();
    },
    putGame: ({ params, body }) => ({
      id: params.id ?? "",
      breaks_during: true,
      ...(body as GameInput),
    }),
    listGames: () => ({
      games: this.empty
        ? []
        : [
            {
              id: "game-valheim",
              name: "Valheim",
              process_names: ["valheim.exe"],
              match_process: null,
              watched: true,
              breaks_during: true,
              active: true,
            },
            {
              id: "game-valorant",
              name: "Valorant",
              process_names: ["valorant-win64-shipping.exe"],
              match_process: null,
              watched: false,
              breaks_during: false,
              active: true,
            },
          ],
    }),
    today: () => {
      const open = this.tasks.filter((t) => t.status === "open");
      return {
        logical_date: TODAY,
        is_today: true,
        starts_at: at(TODAY, 5),
        ends_at: at(daysAgo(-1), 5),
        events: this.eventsOn(TODAY),
        // Done picks last, as the server lists them.
        picks: this.tasks
          .filter((t) => t.pick_date === TODAY && (t.status === "open" || t.status === "done"))
          .toSorted(
            (a, b) =>
              Number(a.status === "done") - Number(b.status === "done") ||
              (a.pick_order ?? 0) - (b.pick_order ?? 0),
          ),
        // Today's finished ones last too.
        backlog: [
          ...open.filter((t) => t.pick_date === null && !isToCome(t)),
          ...this.tasks.filter((t) => t.pick_date === null && t.status === "done"),
        ],
        repeating: open
          .filter((t) => t.pick_date === null && isToCome(t))
          .toSorted((a, b) => (a.scheduled_date ?? "").localeCompare(b.scheduled_date ?? "")),
        goals: this.tasks.filter((t) => t.status === "someday"),
        phone_screen_time: this.empty
          ? null
          : {
              games: 0,
              youtube: 2700,
              twitch: 0,
              browser: 1500,
              social: 1200,
              video: 0,
              other: 1500,
            },
        subtasks: [],
        basics: this.basics,
        done_basic_ids: this.doneBasics,
        next: null,
        unanswered_checkin: this.unanswered,
      };
    },
    days: ({ query }) => {
      const count = Number(query.get("count") ?? 7);
      const start = query.get("start") ?? TODAY;
      const first = Date.parse(`${start}T12:00:00.000Z`);
      return {
        today: TODAY,
        days: Array.from({ length: count }, (_, i) => {
          const date = new Date(first + i * DAY_MS).toISOString().slice(0, 10);
          return {
            logical_date: date,
            events: this.eventsOn(date),
            tasks: this.tasks.filter((t) => t.scheduled_date === date && t.status === "open"),
          };
        }),
      };
    },
    putTask: ({ params, body }) => {
      const id = params.id ?? "";
      const input = body as Partial<Task>;
      const old = this.tasks.find((t) => t.id === id);
      const next = { ...(old ?? task(id, "")), ...input };
      if (next.status !== "open" && next.status !== "done") next.pick_date = null;
      this.tasks = old ? this.tasks.map((t) => (t.id === id ? next : t)) : [...this.tasks, next];
      return next;
    },
    patchTask: ({ params, body }) => {
      const old = this.tasks.find((t) => t.id === params.id);
      if (!old) throw new MockError(404, "not_found");
      const next = { ...old, ...(body as Partial<Task>) };
      this.tasks = this.tasks.map((t) => (t.id === next.id ? next : t));
      return next;
    },
    skipTask: ({ params, body }) => {
      const old = this.tasks.find((t) => t.id === params.id);
      if (!old) throw new MockError(404, "not_found");
      const { date } = body as { date: string | null };
      if (!old.repeat || old.scheduled_date !== date) return old;
      const after = date && date > TODAY ? date : TODAY;
      const next = {
        ...old,
        scheduled_date: nextRepeat(old.repeat, after),
        pick_date: null,
        pick_order: null,
        rolled_count: 0,
      };
      this.tasks = this.tasks.map((t) => (t.id === next.id ? next : t));
      return next;
    },
    confirmCapture: ({ params, body }) => ({
      id: params.id ?? "",
      status: "confirmed",
      items: (body as { items: CaptureItem[] }).items,
      created_at: NOW.toISOString(),
      resolved_at: NOW.toISOString(),
    }),
    keepTask: ({ params }) => {
      const kept = this.tasks.find((t) => t.id === params.id);
      if (!kept) throw new MockError(404, "not_found");
      kept.rolled_count = 0;
      return kept;
    },
    putPicks: ({ params, body }) => {
      const ids = (body as { task_ids: string[] }).task_ids;
      const date = params.date ?? TODAY;
      this.tasks = this.tasks.map((t) =>
        ids.includes(t.id)
          ? { ...t, pick_date: date, pick_order: ids.indexOf(t.id) }
          : t.pick_date === date
            ? { ...t, pick_date: null, pick_order: null }
            : t,
      );
      return { logical_date: date, picks: ids.map((id) => this.tasks.find((t) => t.id === id)) };
    },
    history: ({ query }) => {
      const asked = query.get("days") ?? "30";
      // All: Cairn's 90 days and older imports before them.
      const days = asked === "all" ? 120 : Number(asked);
      // Ending with `to`: that many days before today are left off the end.
      const to = query.get("to");
      const skip = to ? Math.round((Date.parse(TODAY) - Date.parse(to)) / 86_400_000) : 0;
      const rnd = generator(7);
      // Oldest first, as the server sends them.
      const gap = this.historyGap;
      const list = Array.from({ length: days }, (_, i) => {
        const n = skip + days - 1 - i;
        const d = historyDay(n, rnd);
        return {
          ...d,
          ...(((gap && n >= gap[0] && n <= gap[1]) || this.empty) && unrecorded),
          // On its first day there were no basics before today.
          ...(this.empty && {
            basics_total: n === 0 ? this.basics.length : 0,
            basic_ids: n === 0 ? this.basics.map((b) => b.id) : [],
          }),
          journal: this.journal.filter((e) => e.logical_date === d.logical_date).toReversed(),
        };
      });
      return { today: TODAY, days: list };
    },
    putCheckinMood: ({ params, body }) => ({
      id: params.id,
      slot: "morning",
      logical_date: TODAY,
      scheduled_at: at(TODAY, 11),
      expires_at: at(TODAY, 12, 30),
      status: "answered",
      delivered_to: "desktop-0001",
      released_at: null,
      responded_at: at(TODAY, 11, 5),
      mood: (body as { mood: number }).mood,
      energy: null,
      late_night: null,
      tags: [],
      note: null,
    }),
    voice: ({ body }) => ({
      audio_id: (body as VoiceRequest).id,
      text: "The walk at lunch helped.",
      duration_s: 4.2,
      suggested_keep: false,
    }),
    listCheckinNotes: () => ({ notes: this.checkinNotes }),
    listJournal: () => ({ entries: this.journal }),
    // As the server does with a few points: passed on as they are.
    journalWeek: ({ query }) => {
      const start = query.get("start") ?? TODAY;
      const end = new Date(Date.parse(start) + 6 * 86_400_000).toISOString().slice(0, 10);
      const entries = this.journal
        .filter((e) => e.logical_date >= start && e.logical_date <= end && e.status !== "failed")
        .toReversed();
      return {
        start,
        entries: entries.length,
        points: entries.flatMap((e) => e.key_points ?? [e.text]),
      };
    },
    uploadJournal: ({ body }) => {
      const upload = body as JournalUpload;
      const saved: JournalEntry = {
        id: upload.id,
        logical_date: TODAY,
        recorded_at: upload.recorded_at,
        duration_s: upload.duration_s,
        text: "",
        status: "transcribing",
        edited: false,
        key_points: null,
      };
      this.journal = [saved, ...this.journal];
      return saved;
    },
    // As the server: the same id again is the entry it has.
    writeJournal: ({ body }) => {
      const { id, written_at, text } = body as JournalTyped;
      const old = this.journal.find((e) => e.id === id);
      if (old) return old;
      const saved = typedEntry(id, TODAY, 0, text, { recorded_at: written_at });
      this.journal = [saved, ...this.journal];
      return saved;
    },
    updateJournal: ({ params, body }) => {
      const { text, key_points } = body as JournalChanges;
      this.journal = this.journal.map((e) => {
        if (e.id !== params.id) return e;
        if (text !== undefined)
          return { ...e, text, edited: true, status: "done", key_points: null };
        const points = (key_points ?? []).map((p) => p.trim()).filter(Boolean);
        return { ...e, key_points: points.length > 0 ? points : null };
      });
      return this.journal.find((e) => e.id === params.id)!;
    },
    retranscribeJournal: ({ params }) => {
      this.journal = this.journal.map((e) =>
        e.id === params.id ? { ...e, status: "transcribing", edited: false, key_points: null } : e,
      );
      return this.journal.find((e) => e.id === params.id)!;
    },
    deleteJournal: ({ params }) => {
      this.journal = this.journal.filter((e) => e.id !== params.id);
      return { deleted: true };
    },
    getAudio: () => wav(),
    updateAudio: ({ params, body }) => {
      const keep = (body as { keep: boolean }).keep;
      const old = this.checkinNotes.flatMap((n) => n.clips).find((c) => c.id === params.id)!;
      const changed: AudioClip = {
        ...old,
        kept: keep,
        delete_after: keep ? null : new Date(NOW.getTime() + 7 * DAY_MS).toISOString(),
      };
      this.checkinNotes = this.checkinNotes.map((n) => ({
        ...n,
        clips: n.clips.map((c) => (c === old ? changed : c)),
      }));
      return changed;
    },
    createEvent: ({ body }) => {
      const input = body as NewEventInput;
      const created = written(
        { calendar_id: "primary", ...input },
        input.id ?? `event-new-${this.events.length}`,
      );
      // The same id again is the same event.
      this.events = [...this.events.filter((e) => e.id !== created.id), created];
      return created;
    },
    updateEvent: ({ params, body }) => {
      const old = this.events.find((e) => e.id === params.event_id)!;
      const updated = { ...written(body as EventInput, old.id), recurring: old.recurring };
      this.events = this.events.map((e) => (e === old ? updated : e));
      return updated;
    },
    deleteEvent: ({ params }) => {
      this.events = this.events.filter((e) => e.id !== params.event_id);
      return { deleted: true };
    },
    deleteAudio: ({ params }) => {
      this.checkinNotes = this.checkinNotes
        .map((n) => ({ ...n, clips: n.clips.filter((c) => c.id !== params.id) }))
        .filter((n) => n.slot !== null || n.clips.length > 0);
      return { deleted: true };
    },
  };

  /** Changes how the backups stand, as a test needs it or as the server does. */
  setBackups(changes: Partial<ServerStatus["backups"]>): ServerStatus["backups"] {
    this.status = { ...this.status, backups: { ...this.status.backups, ...changes } };
    return this.status.backups;
  }

  /** What this server has as downloads. */
  private extras(): ExtraDownload[] {
    const { voice_available, key_points_available } = this.server;
    return [
      ...(voice_available ? [this.voice] : []),
      ...(key_points_available ? [this.points] : []),
    ];
  }

  private extra(id: string | undefined): ExtraDownload {
    const extra = this.extras().find((e) => e.id === id);
    if (!extra) throw new MockError(404, "not_found");
    return extra;
  }

  private extraIs(id: ExtraDownload["id"], changes: Partial<ExtraDownload>): ExtraDownload {
    return id === "voice" ? this.voiceIs(changes) : this.pointsAre(changes);
  }

  /** How voice stands from now on, as a download that this server has. */
  voiceIs(changes: Partial<ExtraDownload>): ExtraDownload {
    this.voice = { ...this.voice, ...changes };
    this.server = {
      ...this.server,
      extras: { ...this.server.extras, voice: this.voice.state === "on" },
      voice_available: true,
    };
    return this.voice;
  }

  /** The same for key points. */
  pointsAre(changes: Partial<ExtraDownload>): ExtraDownload {
    this.points = { ...this.points, ...changes };
    this.server = {
      ...this.server,
      extras: { ...this.server.extras, key_points: this.points.state === "on" },
      key_points_available: true,
    };
    return this.points;
  }

  private calendarStatus(): CalendarStatus {
    const { calendar_available, extras } = this.server;
    return {
      configured: calendar_available ?? extras.calendar,
      connected: extras.calendar,
      ...this.google,
      last_synced_at: extras.calendar ? NOW.toISOString() : null,
      calendars: extras.calendar ? this.calendars : [],
    };
  }

  /** A calendar is connected from now on, or isn't any more. */
  connectGoogle(connected: boolean): void {
    this.server = {
      ...this.server,
      extras: { ...this.server.extras, calendar: connected },
    };
    this.google = { needs_reauth: false };
    this.status = {
      ...this.status,
      leaves: [
        { id: "google_calendar", on: connected },
        ...this.status.leaves.filter((l) => l.id !== "google_calendar"),
      ],
    };
  }

  /** The sign-in in the browser is over: it worked, or this went wrong and nothing changed. */
  signInEnds(problem?: CalendarStatus["sign_in_problem"]): void {
    if (problem) this.google = { ...this.google, sign_in_problem: problem };
    else this.connectGoogle(true);
  }

  /** The events that are on some time in a day, for work if their calendar is. */
  private eventsOn(date: string): CalendarEvent[] {
    const work = new Set(this.calendars.filter((c) => c.work).map((c) => c.id));
    // The day begins at 5:00 in New York.
    const from = Date.parse(`${date}T05:00:00-05:00`);
    return this.events
      .filter((e) =>
        e.all_day
          ? e.start <= date && e.end > date
          : Date.parse(e.start) < from + DAY_MS && Date.parse(e.end) > from,
      )
      .map((e) => ({ ...e, work: work.has(e.calendar_id) }));
  }

  /**
   * As the installer leaves a server: only this PC connected, no extras, nothing in it. `setUp`:
   * its first questions are answered. `google`: that installer came with a Google client.
   */
  /** What a server from 1.6 on shows to type, besides the code for a camera. */
  toType: { address?: string; code?: string } = {};
  /** The server is in a container, on another machine. */
  container(): void {
    this.server = {
      ...this.server,
      name: "Home server",
      can_manage: true,
      in_container: true,
    };
    this.status = { ...this.status, disk_encrypted: null };
    const only_folder = { folder: "/backups", name: "./backups", same_drive: true };
    const { state } = this.status.backups;
    this.setBackups({ only_folder, folder: state === "off" ? null : only_folder.folder });
    this.toType = { address: "192.168.1.50", code: "K7QM-4XRT-9GHP" };
  }
  /** The server is on another Windows PC. */
  miniPc(): void {
    this.server = { ...this.server, name: "MINI-PC", can_manage: true, in_container: false };
  }
  newServer({ setUp = false, google = false } = {}): void {
    this.server = {
      ...this.server,
      set_up: setUp,
      extras: { calendar: false, voice: false, key_points: false, unpack: false },
      calendar_available: google,
    };
    this.status = { ...this.status, home_network: false, leaves: [] };
    this.setBackups({ state: "off", folder: null, last_at: null, checked_at: null });
    this.recoveryKey = null;
    this.empty = true;
    this.tasks = [];
    this.events = [];
    this.checkinNotes = [];
    this.journal = [];
    this.calendars = [];
    this.basics = [];
    this.savedBasics = [];
    this.doneBasics = [];
    this.devices = [device("desktop-0001", "PC", "desktop", 0)];
  }

  /** No transcriber on the server. */
  withoutVoice(): void {
    this.server = { ...this.server, extras: { ...this.server.extras, voice: false } };
  }

  /** Before `open`: this PC remembers the server's last answer, as every window but the first does. */
  async known(page: Page): Promise<void> {
    await page.addInitScript((info) => {
      localStorage.setItem("cairn.server", JSON.stringify({ device_id: "desktop-0001", info }));
    }, this.server);
  }

  private checkin(slot: Checkin["slot"], date: string, status: Checkin["status"]): Checkin {
    const due = this.slots.find((s) => s.slot === slot);
    return {
      id: `${slot}-${date}`,
      slot,
      logical_date: date,
      scheduled_at: due?.at ?? NOW.toISOString(),
      expires_at: due?.expires_at ?? NOW.toISOString(),
      status,
      delivered_to: null,
      released_at: null,
      responded_at: null,
      mood: null,
      energy: null,
      late_night: null,
      tags: [],
      note: null,
    };
  }

  /** Something was changed on another device, or this browser was removed there. */
  change(): void {
    this.version += 1;
    for (const tell of this.changed.splice(0)) tell();
  }

  /** A phone uses the code it scanned. */
  connectPhone(name: string): void {
    this.devices = [device("phone-0002", name, "phone", 0), ...this.devices];
  }

  /** The current handler, to put back after `on` made it fail. */
  handler(name: keyof typeof routes): Handler {
    const found = this.handlers[name];
    if (!found) throw new Error(`no mock handler for ${name}`);
    return found;
  }

  /** Replaces or adds a handler for one test. */
  on(name: keyof typeof routes, handler: Handler): void {
    this.handlers[name] = handler;
  }

  async install(page: Page): Promise<void> {
    for (const server of ["http://mock", TAILNET, LOCAL, HOME]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another is quick enough
      await page.route(`${server}/**`, (route) => this.handle(route));
    }
  }

  /** In a browser the pages and the API have one address, for every tab of it. */
  async installBrowser(page: Page, origin: string): Promise<void> {
    this.browser = { device: null };
    // Nothing is released, unless a test says so.
    await page
      .context()
      .route("https://api.github.com/**", (route) =>
        route.fulfill({ status: 404, headers: { "access-control-allow-origin": "*" }, json: {} }),
      );
    await page.context().route(`${origin}/api/**`, (route) => this.handle(route));
    await page.context().route(`${origin}/oauth/google?*`, (route) => {
      this.googleAnswers.push(new URL(route.request().url()).search);
      this.connectGoogle(true);
      return route.fulfill({ contentType: "text/html", body: "Connected" });
    });
  }

  /** Connected before. */
  browserConnected(): void {
    const own = device("browser-0001", "Firefox on Linux", "desktop", 0);
    this.browser = { device: own };
    this.devices = [own, ...this.devices];
  }

  private async handle(route: Route): Promise<void> {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toLowerCase();
    const found = match(method, url.pathname);
    if (!found) {
      this.problems.push(`no route for ${method.toUpperCase()} ${url.pathname}`);
      await route.fulfill({ status: 404, json: { error: "not_found" } });
      return;
    }
    const [name, def, params] = found;
    const text = request.postData();
    const body: unknown = text ? JSON.parse(text) : undefined;
    this.requests.push({ name, query: url.search, body });
    if (def.body) {
      const checked = def.body.safeParse(body);
      if (!checked.success)
        this.problems.push(`${name}: bad request body: ${checked.error.message}`);
    }
    if (this.browser?.device === null && name !== "connectBrowser") {
      await route.fulfill({ status: 401, json: { error: "unauthorized", message: "No" } });
      return;
    }
    const handler = this.handlers[name as keyof typeof routes];
    if (!handler) {
      this.problems.push(`no mock handler for ${name}`);
      await route.fulfill({ status: 501, json: { error: "not_mocked" } });
      return;
    }
    let result: unknown;
    try {
      // oxlint-disable-next-line typescript/await-thenable -- a few take their time
      result = await handler({ params, query: url.searchParams, body });
    } catch (err) {
      if (!(err instanceof MockError)) throw err;
      await route.fulfill({ status: err.status, json: { error: err.code, message: err.code } });
      return;
    }
    if (def.binary) {
      await route.fulfill({ status: 200, contentType: "audio/wav", body: result as Buffer });
      return;
    }
    const checked = def.response.safeParse(result);
    if (!checked.success) {
      this.problems.push(`${name}: response doesn't match the schema: ${checked.error.message}`);
      await route.fulfill({ status: 500, json: { error: "mock_schema" } });
      return;
    }
    await route.fulfill({ status: 200, json: result });
  }
}

const table = Object.entries(routes as Record<string, RouteDef>).map(([name, def]) => {
  const keys: string[] = [];
  const source = def.path.replace(/\{(\w+)\}/g, (_, key: string) => {
    keys.push(key);
    return "([^/]+)";
  });
  return { name, def, keys, pattern: new RegExp(`^${source}$`) };
});

function match(method: string, path: string): [string, RouteDef, Record<string, string>] | null {
  for (const { name, def, keys, pattern } of table) {
    if (def.method !== method) continue;
    const m = pattern.exec(path);
    if (!m) continue;
    const params = Object.fromEntries(
      keys.map((key, i) => [key, decodeURIComponent(m[i + 1] ?? "")]),
    );
    return [name, def, params];
  }
  return null;
}
