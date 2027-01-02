// A new server's first questions, in the main window in place of the app: the usual day, the
// check-ins, breaks, the basics. The last of them sends every answer at once. Then the server is set up,
// and the pages after it show the shortcuts and, on a PC that may manage the server, set up Google
// Calendar, voice, key points, backups, and a phone.
import type {
  ExtraId,
  JournalEntry,
  OnlyFolder,
  ServerInfo,
  SetupRequest,
  Slot,
  Task,
} from "@cairn/shared";
import { useEffect, useId, useState, type ReactNode } from "react";
import { ActivityCard } from "./ActivityCards.tsx";
import { AwayFromHome, useAwayFromHome } from "./AwayFromHome.tsx";
import { INTERVALS } from "./ActivitySettings.tsx";
import { ApiError, getServerStatus, setUp } from "./api.ts";
import { BackupFields, useNewBackups } from "./Backups.tsx";
import { CapturePicture } from "./Capture.tsx";
import { joinInstant } from "./capture.ts";
import { CheckinCard } from "./CheckinCard.tsx";
import { ConnectPhone, usePhoneLink } from "./ConnectPhone.tsx";
import {
  type ActivityPrefs,
  announceDataChanged,
  type CheckinContext,
  scheduleChanged,
  setActivityPrefs,
} from "./desktop.ts";
import { ExtraCard, useExtraDownloads } from "./Extras.tsx";
import { GlancePicture } from "./Glance.tsx";
import { GoogleCalendar, useGoogleCalendar } from "./GoogleCalendar.tsx";
import { useAutostart } from "./hooks.ts";
import { JournalItem } from "./JournalItem.tsx";
import type { Pairing } from "./pairing.ts";
import {
  canConnectCalendar,
  canDownload,
  canManage,
  doneElsewhere,
  rememberServer,
  useServer,
} from "./server-info.ts";
import { inBrowser, serverIsHere, THIS_PC } from "./shell.ts";
import { ShortcutField, useCaptured, useShortcuts } from "./Shortcuts.tsx";
import { sizeText } from "./sizes.ts";
import { SLOTS } from "./slots.ts";
import { clock, fromMinutes, showTime } from "./time-text.ts";
import { localZone, zoneCity, zoneOptions } from "./time-zones.ts";
import {
  Button,
  Chip,
  Chips,
  ListRow,
  PickRow,
  RowList,
  SearchSelect,
  Select,
  Switch,
  TextInput,
  TimeInput,
} from "./ui.tsx";
import { usualDay } from "./usual-day.ts";
import { whileVisible } from "./while-visible.ts";

const SUGGESTED = [
  "Brush teeth",
  "Take a shower",
  "Take meds",
  "Drink water",
  "Go outside",
  "Exercise",
  "Stretch",
  "Tidy up",
  "Read",
];
/** SetupRequest takes no more. */
const MAX_BASICS = 50;

type Choice = { id: string; label: string; chosen: boolean };

type Answers = {
  wake: string;
  bed: string;
  timezone: string;
  /** The times that were changed by hand; the others follow the usual day. */
  times: Partial<Record<Slot, string>>;
  on: Record<Slot, boolean>;
  /** Kept on this PC, not the server. */
  breaks: ActivityPrefs;
  basics: Choice[];
};

const firstAnswers = (): Answers => ({
  wake: "08:00",
  bed: "00:30",
  timezone: localZone(),
  times: {},
  on: { morning: true, afternoon: true, evening: true, late_night: false },
  breaks: { breaks: false, minutes: 50 },
  basics: SUGGESTED.map((label) => ({ id: crypto.randomUUID(), label, chosen: false })),
});

const timesOf = (a: Answers) => ({ ...usualDay(a.wake, a.bed).times, ...a.times });

const toRequest = (a: Answers): SetupRequest => ({
  timezone: a.timezone,
  day_boundary_hour: usualDay(a.wake, a.bed).dayEnd,
  checkin_times: timesOf(a),
  checkins_on: a.on,
  basics: a.basics.filter((b) => b.chosen).map(({ id, label }) => ({ id, label })),
});

type StepProps = {
  pairing: Pairing;
  answers: Answers;
  change: (changes: Partial<Answers>) => void;
  /** On to the next page; the last question's saves the answers first. `instead` replaces some. */
  next: (instead?: Partial<Answers>) => void;
  /** What the button that calls `next` says. */
  nextLabel: string;
  error: string | null;
};

type Step = (props: StepProps) => ReactNode;

/** The first questions, in order. A browser can't tell when a break is due. */
const QUESTIONS: Step[] = [
  UsualDayStep,
  CheckinsStep,
  ...(inBrowser ? [] : [BreaksStep]),
  BasicsStep,
];
/** A browser has none. */
const SHORTCUTS: Step[] = inBrowser ? [] : [ShortcutsStep];

/** Every page, in order; the bar at the top has a segment for each. */
function stepsFor(pairing: Pairing, server: ServerInfo | null): Step[] {
  if (!canManage(pairing, server)) return [...QUESTIONS, ...SHORTCUTS];
  const extras = server && canDownload(server);
  return [
    ...QUESTIONS,
    ...(server && canConnectCalendar(server) ? [GoogleStep] : []),
    ...(extras?.voice ? [JournalStep] : []),
    ...(extras?.key_points ? [KeyPointsStep] : []),
    ...SHORTCUTS,
    // The folder is picked on the server's own PC. A container has only the one.
    ...(serverIsHere(pairing.server_url) || server?.in_container ? [BackupsStep] : []),
    PhoneStep,
  ];
}

function failure(err: unknown): string {
  if (err instanceof ApiError && err.status === 0) return "Can't reach the server";
  return `Couldn't save: ${err instanceof Error ? err.message : String(err)}`;
}

/**
 * `onSend`: the answers are on their way, so the server can be set up from here on with pages still
 * to come. `onDone`: the last page is done, or left.
 */
export function Setup({
  pairing,
  onSend,
  onDone,
}: {
  pairing: Pairing;
  onSend: () => void;
  onDone: () => void;
}) {
  const [answers, setAnswers] = useState(firstAnswers);
  const [at, setAt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const server = useServer(pairing.device_id);
  // Settled as it opens, so that no page moves while someone is on it.
  const [steps] = useState(() => stepsFor(pairing, server));
  const last = at === steps.length - 1;
  const Step = steps[at] ?? UsualDayStep;

  const goOn = () => {
    if (last) onDone();
    else setAt(at + 1);
  };

  const save = async (all: Answers) => {
    if (saving) return;
    onSend();
    setSaving(true);
    setError(null);
    try {
      await setActivityPrefs(all.breaks);
      rememberServer(pairing.device_id, await setUp(pairing, toRequest(all)));
    } catch (err) {
      if (!(err instanceof ApiError && err.code === "already_set_up")) {
        setError(failure(err));
        return;
      }
      // Another device was first, or an earlier answer never got here. Either way it's done.
      doneElsewhere(pairing.device_id);
    } finally {
      setSaving(false);
    }
    void scheduleChanged();
    void announceDataChanged();
    goOn();
  };

  const next = (instead: Partial<Answers> = {}) => {
    const all = { ...answers, ...instead };
    setAnswers(all);
    if (at === QUESTIONS.length - 1) void save(all);
    else goOn();
  };

  return (
    <main className="setup">
      <div className="setup-progress" role="img" aria-label={`Page ${at + 1} of ${steps.length}`}>
        {steps.map((step, i) => (
          <span key={step.name} className={i <= at ? "is-done" : undefined} />
        ))}
      </div>
      <Step
        key={at}
        pairing={pairing}
        answers={answers}
        change={(changes) => setAnswers((a) => ({ ...a, ...changes }))}
        next={next}
        nextLabel={saving ? "Saving…" : last ? "Done" : "Next"}
        error={error}
      />
    </main>
  );
}

/** One page: its title, what it asks, and the buttons, which stay in view when the rest scrolls. */
function SetupPage({
  title,
  note,
  footer,
  children,
}: {
  title: string;
  note?: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className="setup-scroll">
        <div className="setup-content appear">
          <header>
            {/* Where the keyboard and a screen reader start on each page. */}
            <h1 ref={focusIt} tabIndex={-1} className="page-title">
              {title}
            </h1>
            {note && <p className="setup-note">{note}</p>}
          </header>
          {children}
        </div>
      </div>
      <footer className="setup-footer">{footer}</footer>
    </>
  );
}

const focusIt = (el: HTMLElement | null) => el?.focus();

/** What Cairn runs on, at the start of a sentence. */
const machine = ({ server_url }: Pairing) => (serverIsHere(server_url) ? "This PC" : "Your server");

function UsualDayStep({ pairing, answers, change, next, nextLabel }: StepProps) {
  const { wake, bed, timezone } = answers;
  const id = useId();
  return (
    <SetupPage
      title="Your usual day"
      note={
        serverIsHere(pairing.server_url)
          ? "Cairn runs on this PC. What you write stays here and on your phone."
          : "What you write stays on your server and your devices."
      }
      footer={<NextButton label={nextLabel} onClick={() => next()} />}
    >
      <div className="setup-rows">
        <PickRow id={`${id}wake`} label="Wake up">
          <TimeInput
            id={`${id}wake`}
            look="row"
            aria-label="Wake up"
            value={wake}
            onChange={(time) => change({ wake: time })}
          />
        </PickRow>
        <PickRow id={`${id}bed`} label="Go to bed">
          <TimeInput
            id={`${id}bed`}
            look="row"
            aria-label="Go to bed"
            value={bed}
            onChange={(time) => change({ bed: time })}
          />
        </PickRow>
        <PickRow
          id={`${id}zone`}
          label="Time zone"
          detail={timezone === localZone() ? `From ${THIS_PC}` : undefined}
        >
          <SearchSelect
            id={`${id}zone`}
            look="row"
            aria-label="Time zone"
            label={zoneCity(timezone)}
            options={zoneOptions}
            onChange={(zone) => change({ timezone: zone })}
          />
        </PickRow>
      </div>
      <div className="setup-box" role="status">
        <p>Your day ends at {showTime(fromMinutes(usualDay(wake, bed).dayEnd * 60))}.</p>
        <p className="hint">Anything earlier counts as the day before.</p>
      </div>
    </SetupPage>
  );
}

const NextButton = ({
  label,
  kind,
  disabled,
  onClick,
}: {
  label: string;
  kind?: "secondary";
  disabled?: boolean;
  onClick: () => void;
}) => (
  <Button kind={kind} size="touch" className="setup-next" disabled={disabled} onClick={onClick}>
    {label}
  </Button>
);

/** The date on this PC, for the pictures. */
const dateHere = (now: Date) =>
  [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");

/** The slot's check-in, as the popup would show it at `time` today. */
function pictured(slot: Slot, time: string): CheckinContext {
  const now = new Date();
  const date = dateHere(now);
  return {
    slot: {
      slot,
      logical_date: date,
      at: new Date(joinInstant(date, time)).toISOString(),
      // Never over, or it would ask how the morning was.
      expires_at: new Date(now.getTime() + 86_400_000).toISOString(),
    },
    answered: false,
    basics: [],
    today: { logical_date: date, done_basic_ids: [] },
  };
}

function StartWithWindows() {
  const autostart = useAutostart();
  return (
    <div>
      <Switch
        label="Start Cairn with Windows"
        detail="Check-ins on this PC need it running."
        checked={autostart.enabled ?? false}
        disabled={autostart.enabled === null}
        onChange={autostart.set}
      />
      {autostart.error && <p className="error">{autostart.error}</p>}
    </div>
  );
}

function CheckinsStep({ answers, change, next, nextLabel }: StepProps) {
  const { on } = answers;
  const times = timesOf(answers);
  // With every one off, the morning's still shows what they'd be.
  const shown = SLOTS.find(([slot]) => on[slot])?.[0] ?? "morning";
  return (
    <SetupPage
      title="Check-ins"
      footer={
        <>
          {!inBrowser && <StartWithWindows />}
          <NextButton label={nextLabel} onClick={() => next()} />
        </>
      }
    >
      <div className="setup-box setup-example">
        <div>
          <p>This appears {inBrowser ? "in Cairn" : "in the corner"} at the times below.</p>
          {shown !== "late_night" && <p>Click a face to answer.</p>}
        </div>
        {/* The real check-in, but only to look at: the text beside it says what it is. */}
        <div
          className={shown === "late_night" ? "setup-popup is-night" : "setup-popup"}
          aria-hidden="true"
          inert
        >
          <CheckinCard key={shown} ctx={pictured(shown, times[shown])} onFinished={() => {}} />
        </div>
      </div>
      <RowList>
        {SLOTS.map(([slot, label]) => (
          <ListRow
            key={slot}
            label={label}
            detail={slot === "late_night" ? "Asks if you want to be up." : undefined}
          >
            {on[slot] && (
              <TimeInput
                look="select"
                aria-label={`${label} time`}
                value={times[slot]}
                onChange={(time) => change({ times: { ...answers.times, [slot]: time } })}
              />
            )}
            <Switch
              ariaLabel={label}
              checked={on[slot]}
              onChange={(ask) => change({ on: { ...on, [slot]: ask } })}
            />
          </ListRow>
        ))}
      </RowList>
    </SetupPage>
  );
}

function BreaksStep({ answers, change, next }: StepProps) {
  const { minutes } = answers.breaks;
  return (
    <SetupPage
      title="Breaks"
      footer={
        <>
          <Button
            kind="quiet"
            size="touch"
            onClick={() => next({ breaks: { breaks: false, minutes } })}
          >
            Skip
          </Button>
          <NextButton label="Turn on" onClick={() => next({ breaks: { breaks: true, minutes } })} />
        </>
      }
    >
      <div className="setup-box setup-example">
        <div>
          <p>This appears after the time below.</p>
          <p>Being away for 5 minutes counts as a break.</p>
        </div>
        {/* The real reminder, but only to look at, as the check-in's. */}
        <div className="setup-popup" aria-hidden="true" inert>
          <ActivityCard popup={{ kind: "break", minutes }} />
        </div>
      </div>
      <RowList>
        <ListRow
          label="Time at the desk"
          detail="The reminder waits for online matches and full-screen videos."
        >
          <Select
            aria-label="Time at the desk"
            value={minutes}
            options={INTERVALS}
            onChange={(chosen) => change({ breaks: { breaks: false, minutes: chosen } })}
          />
        </ListRow>
      </RowList>
    </SetupPage>
  );
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The list with this one chosen: its own, or the one there already with that name. */
function withOwn(basics: Choice[], label: string): Choice[] {
  if (basics.some((b) => same(b.label, label))) {
    return basics.map((b) => (same(b.label, label) ? { ...b, chosen: true } : b));
  }
  return [...basics, { id: crypto.randomUUID(), label, chosen: true }];
}

function BasicsStep({ answers, change, next, nextLabel, error }: StepProps) {
  const { basics } = answers;
  const [text, setText] = useState("");
  const typed = text.trim();
  const full = basics.filter((b) => b.chosen).length >= MAX_BASICS;
  return (
    <SetupPage
      title="Basics"
      note="Small things to tick off each day. Only the ones you choose are added."
      footer={
        <>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <Button
            kind="quiet"
            size="touch"
            onClick={() => next({ basics: basics.map((b) => ({ ...b, chosen: false })) })}
          >
            Skip
          </Button>
          <NextButton
            label={nextLabel}
            // What was typed but not yet added is added too.
            onClick={() => next(typed && !full ? { basics: withOwn(basics, typed) } : {})}
          />
        </>
      }
    >
      <Chips>
        {basics.map((b) => (
          <Chip
            key={b.id}
            add
            label={b.label}
            on={b.chosen}
            onToggle={(chosen) => {
              if (chosen && full) return;
              change({ basics: basics.map((x) => (x.id === b.id ? { ...x, chosen } : x)) });
            }}
          />
        ))}
      </Chips>
      <form
        className="setup-own"
        onSubmit={(e) => {
          e.preventDefault();
          if (!typed || full) return;
          change({ basics: withOwn(basics, typed) });
          setText("");
        }}
      >
        <TextInput
          touch
          aria-label="Add your own"
          placeholder="Add your own"
          value={text}
          maxLength={64}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" kind="secondary" size="touch" disabled={!typed || full}>
          Add
        </Button>
      </form>
    </SetupPage>
  );
}

function GoogleStep({ pairing, next, nextLabel }: StepProps) {
  const google = useGoogleCalendar(pairing);
  return (
    <SetupPage
      title="Google Calendar"
      note="Your events next to your tasks. What you add in Cairn goes to Google."
      footer={
        // One button, so the keyboard stays on it.
        <NextButton
          label={google.signedIn ? nextLabel : "Later"}
          kind={google.signedIn ? undefined : "secondary"}
          onClick={() => next()}
        />
      }
    >
      <GoogleCalendar google={google} size="touch" />
    </SetupPage>
  );
}

/** An entry, as the Journal tab would show it. */
function picturedEntry(more: Partial<JournalEntry>): JournalEntry {
  const date = dateHere(new Date());
  return {
    id: "example",
    logical_date: date,
    recorded_at: new Date(joinInstant(date, "21:40")).toISOString(),
    duration_s: 38,
    text: "Slow morning, but the report is finished. I went for a walk after dinner and read for a while. Tomorrow I want to start earlier.",
    status: "done",
    edited: false,
    key_points: null,
    ...more,
  };
}

const JournalStep = (props: StepProps) => (
  <ExtraStep
    {...props}
    id="voice"
    title="Journal"
    note={`Say how the day went. ${machine(props.pairing)} turns it into text, and no one else gets it.`}
    example={{}}
  />
);

const KeyPointsStep = (props: StepProps) => (
  <ExtraStep
    {...props}
    id="key_points"
    title="Key points"
    note={`What a longer entry says, in a few lines. ${machine(props.pairing)} writes them, and no one else gets them.`}
    example={{
      typed: true,
      key_points: [
        "Slow morning, but finished the report",
        "Went for a walk after dinner, which helped",
        "Called Alex about the weekend",
        "Plans to start earlier tomorrow",
      ],
    }}
  />
);

/** Something to download, with a picture of what it's for. */
function ExtraStep({
  id,
  title,
  note,
  example,
  pairing,
  next,
  nextLabel,
}: StepProps & { id: ExtraId; title: string; note: string; example: Partial<JournalEntry> }) {
  const download = useExtraDownloads(pairing)(id);
  const [entry] = useState(() => picturedEntry(example));
  const { extra, error, busy } = download;
  /** Asked for already: how it stands, in place of the question. */
  const asked = extra !== null && extra.state !== "off";
  const start = async () => {
    if (await download.download()) next();
  };
  return (
    <SetupPage
      title={title}
      note={note}
      footer={
        asked ? (
          <NextButton
            label={nextLabel}
            // Try again comes first.
            kind={extra.state === "failed" ? "secondary" : undefined}
            onClick={() => next()}
          />
        ) : (
          <>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <Button kind="quiet" size="touch" disabled={busy} onClick={() => next()}>
              Later
            </Button>
            <NextButton label="Download" disabled={busy} onClick={() => void start()} />
          </>
        )
      }
    >
      {/* A real entry, but only to look at. */}
      <div className="setup-box setup-entry" aria-hidden="true" inert>
        <div className="card">
          <JournalItem
            pairing={pairing}
            entry={entry}
            context={`Today · ${clock(entry.recorded_at)}`}
            onChange={() => {}}
          />
        </div>
      </div>
      {asked ? (
        <ExtraCard download={download} size="touch" />
      ) : (
        <p className="hint">
          No graphics card needed.
          {extra && ` ${sizeText(extra.size)}, once. ${sizeText(extra.ram)} of RAM while it works.`}
        </p>
      )}
    </SetupPage>
  );
}

/** A task for a picture of a window. */
const sample = (title: string, date: string): Task => ({
  id: title,
  title,
  description: null,
  status: "open",
  parent_id: null,
  scheduled_date: null,
  due_date: null,
  starred: false,
  pick_date: date,
  pick_order: 0,
  rolled_count: 0,
  source: "manual",
  created_at: new Date().toISOString(),
  completed_at: null,
});

/** The two shortcuts, each with its window. There's nothing to decide. */
function ShortcutsStep({ next, nextLabel }: StepProps) {
  const shortcuts = useShortcuts();
  const [today] = useState(() => dateHere(new Date()));
  const boxes = [
    {
      which: "capture",
      name: "Capture",
      line: `Adds ${useCaptured()}.`,
      picture: <CapturePicture titles={["Water the plants", "Book a haircut"]} today={today} />,
    },
    {
      which: "glance",
      name: "Glance",
      line: "Shows or hides your day.",
      picture: (
        <GlancePicture
          tasks={[sample("Water the plants", today), sample("Return the library books", today)]}
        />
      ),
    },
  ] as const;
  return (
    <SetupPage
      title="Shortcuts"
      note="They work from any app."
      footer={<NextButton label={nextLabel} onClick={() => next()} />}
    >
      {boxes.map(({ which, name, line, picture }) => (
        <div key={which} className="setup-box setup-example">
          <ShortcutField which={which} name={`${name} shortcut`} shortcuts={shortcuts} size="touch">
            {(field, problem) => (
              <div className="setup-shortcut">
                <h2>{name}</h2>
                <p>{line}</p>
                {field}
                {problem}
              </div>
            )}
          </ShortcutField>
          {/* The real window, but only to look at. */}
          <div className={`setup-popup setup-window is-${which}`} aria-hidden="true" inert>
            {picture}
          </div>
        </div>
      ))}
    </SetupPage>
  );
}

/** The one folder for backups on a server in a container, null for any; undefined until it's known. */
function useOnlyFolder(pairing: Pairing): OnlyFolder | null | undefined {
  const onThisPc = serverIsHere(pairing.server_url);
  const [only, setOnly] = useState<OnlyFolder | null>();
  const known = onThisPc || only !== undefined;
  useEffect(() => {
    if (known) return;
    return whileVisible(async (signal) => {
      const status = await getServerStatus(pairing).catch(() => null);
      if (status && !signal.aborted) setOnly(status.backups.only_folder ?? null);
    });
  }, [pairing, known]);
  return onThisPc ? null : only;
}

function BackupsStep(props: StepProps) {
  const only = useOnlyFolder(props.pairing);
  if (only === null && !serverIsHere(props.pairing.server_url)) {
    return (
      <SetupPage
        title="Backups"
        note="An encrypted copy every evening. Nobody can open it without the key."
        footer={<NextButton label={props.nextLabel} onClick={() => props.next()} />}
      >
        <RowList>
          <ListRow
            roomy
            label="The server has no folder for backups"
            detail="Give it one in compose.yaml. Then set them up in Settings > Server."
          />
        </RowList>
      </SetupPage>
    );
  }
  return <NewBackupsStep {...props} only={only} />;
}

function NewBackupsStep({
  pairing,
  only,
  next,
  nextLabel,
}: StepProps & { only: OnlyFolder | null | undefined }) {
  const backups = useNewBackups(pairing, only);
  const { problem } = backups;
  const save = async () => {
    if (!(await backups.save())) return;
    void announceDataChanged();
    next();
  };
  return (
    <SetupPage
      title="Backups"
      note="An encrypted copy every evening. Nobody can open it without the key."
      footer={
        <>
          {problem && !problem.folder && (
            <p className="error" role="alert">
              {problem.text}
            </p>
          )}
          <Button kind="quiet" size="touch" disabled={backups.saving} onClick={() => next()}>
            Set up later
          </Button>
          <NextButton
            label={backups.saving ? "Saving…" : nextLabel}
            disabled={!backups.ready}
            onClick={() => void save()}
          />
        </>
      }
    >
      <BackupFields backups={backups} size="touch" />
    </SetupPage>
  );
}

function PhoneStep({ pairing, next, nextLabel }: StepProps) {
  const phone = usePhoneLink(pairing);
  const away = useAwayFromHome(pairing);
  const connected = phone.state.at === "connected";
  return (
    <SetupPage
      title="Your phone"
      note={`The phone works anywhere and syncs with ${
        phone.onThisPc ? "this PC" : "your server"
      } on your home Wi-Fi.`}
      footer={
        // One button, so the keyboard stays on it.
        <NextButton
          label={connected ? nextLabel : "Later"}
          kind={connected ? undefined : "secondary"}
          onClick={() => next()}
        />
      }
    >
      <ConnectPhone phone={phone} size="touch" />
      <AwayFromHome away={away} size="touch" later />
    </SetupPage>
  );
}
