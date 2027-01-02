import type { Basic, BasicChanges, Settings as SettingsT, SettingsChanges } from "@cairn/shared";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  getSettings,
  listBasics,
  orderBasics,
  patchBasic,
  patchSettings,
  putBasic,
} from "./api.ts";
import {
  type DayStartPrefs,
  getDayStartPrefs,
  setDayStartPrefs,
  type SettingsPage,
} from "./desktop.ts";
import { BreakSettings, GameSettings } from "./ActivitySettings.tsx";
import { BrowserSettings } from "./BrowserSettings.tsx";
import { DevicesSettings } from "./Devices.tsx";
import { ExtraCard, useExtraDownloads } from "./Extras.tsx";
import { GoogleCalendar, useGoogleCalendar } from "./GoogleCalendar.tsx";
import { useAutostart, useSaved } from "./hooks.ts";
import {
  AddTextRow,
  InlineName,
  LinkRow,
  ReorderList,
  SettingsGroup,
  SettingsRow,
  SwitchRow,
} from "./settings-ui.tsx";
import { useLeaving } from "./motion.tsx";
import type { Pairing } from "./pairing.ts";
import { useCanConnectCalendar, useCanDownload, useCanManage, useServer } from "./server-info.ts";
import { UpdateSettings } from "./Updates.tsx";
import { loadServerStatus, ServerSettings } from "./ServerSettings.tsx";
import { inBrowser, THIS_PC_FIRST } from "./shell.ts";
import { ShortcutField, useCaptured, useShortcuts } from "./Shortcuts.tsx";
import { SLOTS } from "./slots.ts";
import { Status } from "./Status.tsx";
import { localZone, sameClock, zoneCity, zoneOptions } from "./time-zones.ts";
import {
  AppWindowIcon,
  BackButton,
  Button,
  CalendarIcon,
  CheckSquareIcon,
  ChevronLeftIcon,
  ClockIcon,
  CoffeeIcon,
  DevicesIcon,
  GamepadIcon,
  IconButton,
  MicIcon,
  MonitorIcon,
  SearchSelect,
  Select,
  ServerIcon,
  SideNav,
  Switch,
  TimeInput,
  TrashIcon,
  type SideNavItem,
} from "./ui.tsx";
import { clock, fromMinutes, showTime } from "./time-text.ts";

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** "5:00 AM": the hours a day can end at, midnight to noon. */
const DAY_END_HOURS = Array.from(
  { length: 13 },
  (_, h) => [h, showTime(fromMinutes(h * 60))] as const,
);

/** "Tue 7:00 AM": when a waiting day-end change starts. */
const startsAt = (iso: string) =>
  `${new Date(iso).toLocaleDateString("en-US", { weekday: "short" })} ${clock(iso)}`;

/** The settings with `changes` made, until the server's answer: it says when a new day end starts. */
function changed(s: SettingsT, changes: SettingsChanges): SettingsT {
  const { day_boundary_hour: _, checkin_times, checkins_on, ...rest } = changes;
  return {
    ...s,
    ...rest,
    checkin_times: { ...s.checkin_times, ...checkin_times },
    checkins_on: { ...s.checkins_on, ...checkins_on },
  };
}

const LATER_OPTIONS: [number, string][] = [
  [60, "1 hour"],
  [120, "2 hours"],
  [180, "3 hours"],
];
const REPEAT_OPTIONS: [number, string][] = [
  [0, "Never"],
  [1, "Once"],
  [2, "Twice"],
  [3, "3 times"],
];

/** The day-start popup's settings (SPEC 4.9d). Kept on this PC: the feature is desktop-only. */
function useDayStart() {
  const [prefs, setPrefs] = useState<DayStartPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (inBrowser) return;
    getDayStartPrefs().then(setPrefs, (err: unknown) => setError(describe(err)));
  }, []);
  const save = (next: DayStartPrefs) => {
    setDayStartPrefs(next).then(
      () => setPrefs(next),
      (err: unknown) => setError(describe(err)),
    );
  };
  return { prefs, error, save };
}

type SaveSettings = (changes: SettingsChanges) => void;

/** Day and check-ins. Without the server there's still what this PC keeps itself. */
function DaySettings({
  settings,
  error,
  save,
  onReasons,
  fromReasons,
}: {
  settings: SettingsT | null;
  error: string | null;
  save: SaveSettings;
  onReasons: () => void;
  /** The reasons' page was just left. */
  fromReasons: boolean;
}) {
  const dayStart = useDayStart();
  if (!settings && !error) return null;
  return (
    <>
      <SettingsGroup title="Day" error={dayStart.error ?? (settings ? null : error)}>
        {settings && <DayRows settings={settings} save={save} />}
        {dayStart.prefs && <DayStartRows prefs={dayStart.prefs} save={dayStart.save} />}
      </SettingsGroup>
      {settings && (
        <SettingsGroup title="Check-ins" error={error}>
          {SLOTS.map(([slot, label]) => (
            <SwitchRow
              key={slot}
              label={label}
              checked={settings.checkins_on[slot]}
              onChange={(ask) => save({ checkins_on: { [slot]: ask } })}
            >
              <TimeInput
                look="select"
                aria-label={`${label} time`}
                value={settings.checkin_times[slot]}
                disabled={!settings.checkins_on[slot]}
                onChange={(time) => save({ checkin_times: { [slot]: time } })}
              />
            </SwitchRow>
          ))}
          <LinkRow
            label="Late-night reasons"
            detail={settings.late_night_reasons.join(", ")}
            autoFocus={fromReasons}
            onClick={onReasons}
          />
        </SettingsGroup>
      )}
    </>
  );
}

/** When the day ends, and the time zone. */
function DayRows({ settings, save }: { settings: SettingsT; save: SaveSettings }) {
  const { timezone, day_boundary_next: next } = settings;
  const here = localZone();
  const [now] = useState(() => new Date());
  const away = useMemo(() => !sameClock(timezone, here, now), [timezone, here, now]);
  return (
    <>
      <SettingsRow
        label="Day ends at"
        detail={next && `Starts ${startsAt(next.from)}. Days so far keep their dates.`}
      >
        <Select
          aria-label="Day ends at"
          value={next?.hour ?? settings.day_boundary_hour}
          options={DAY_END_HOURS}
          onChange={(day_boundary_hour) => save({ day_boundary_hour })}
        />
      </SettingsRow>
      <SettingsRow
        label="Time zone"
        below={
          away && (
            <div className="settings-below">
              <span className="hint">
                {THIS_PC_FIRST}'s time zone is {zoneCity(here)}.
              </span>
              <Button kind="secondary" size="sm" onClick={() => save({ timezone: here })}>
                Use {zoneCity(here)}
              </Button>
            </div>
          )
        }
      >
        <SearchSelect
          aria-label="Time zone"
          label={zoneCity(timezone)}
          options={zoneOptions}
          onChange={(zone) => save({ timezone: zone })}
        />
      </SettingsRow>
    </>
  );
}

function DayStartRows({
  prefs,
  save,
}: {
  prefs: DayStartPrefs;
  save: (next: DayStartPrefs) => void;
}) {
  return (
    <>
      <SwitchRow
        label="Show today on first use of the PC"
        checked={prefs.enabled}
        onChange={(enabled) => save({ ...prefs, enabled })}
      />
      {prefs.enabled && (
        <>
          <SettingsRow label="Later hides it for">
            <Select
              aria-label="Later hides it for"
              value={prefs.later_minutes}
              options={LATER_OPTIONS}
              onChange={(later_minutes) => save({ ...prefs, later_minutes })}
            />
          </SettingsRow>
          <SettingsRow label="It comes back">
            <Select
              aria-label="It comes back"
              value={prefs.repeats}
              options={REPEAT_OPTIONS}
              onChange={(repeats) => save({ ...prefs, repeats })}
            />
          </SettingsRow>
        </>
      )}
    </>
  );
}

/**
 * The 2am check-in's "What are you up to?" choices, in the order the check-in shows them, on a page
 * of their own. Answers keep a reason's text, so renaming or removing one leaves past answers as
 * they were.
 */
function LateNightReasons({
  reasons,
  error,
  onChange,
  onBack,
}: {
  reasons: string[];
  error: string | null;
  onChange: (next: string[]) => void;
  onBack: () => void;
}) {
  const leaving = useLeaving();
  const rename = (reason: string, name: string) => {
    if (!reasons.includes(name)) onChange(reasons.map((r) => (r === reason ? name : r)));
  };
  const add = (reason: string) => {
    if (reasons.includes(reason)) return false;
    onChange([...reasons, reason]);
    return true;
  };
  return (
    <>
      <div className="subpage-head">
        <IconButton
          label="Back to Day and check-ins"
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- what opened the page is gone
          autoFocus
          onClick={onBack}
        >
          <ChevronLeftIcon />
        </IconButton>
        <h2 className="subpage-title">Late-night reasons</h2>
      </div>
      <SettingsGroup
        label="Late-night reasons"
        hint="The choices after Yes at the late-night check-in, in this order. Drag to reorder, click a name to rename it."
        error={error}
      >
        <ReorderList
          ids={reasons}
          label="Late-night reasons"
          onReorder={onChange}
          rowClass={(reason) => `appear ${leaving.leavingClass(reason)}`}
        >
          {(reason) => (
            <>
              <InlineName value={reason} maxLength={32} onSave={(name) => rename(reason, name)} />
              {/* The check-in needs at least one. */}
              {reasons.length > 1 && (
                <IconButton
                  label="Delete"
                  className="row-tool"
                  onClick={() =>
                    leaving.leave(reason, () => {
                      onChange(reasons.filter((r) => r !== reason));
                      // Back in sight if it's added again, or couldn't be saved.
                      leaving.restore(reason);
                    })
                  }
                >
                  <TrashIcon />
                </IconButton>
              )}
            </>
          )}
        </ReorderList>
        <AddTextRow
          label="New reason"
          placeholder="Add a reason"
          maxLength={32}
          full={reasons.length >= 12}
          onAdd={add}
        />
      </SettingsGroup>
    </>
  );
}

const loadBasics = async (pairing: Pairing) => (await listBasics(pairing)).basics;

const inOrder = (list: Basic[]) => list.toSorted((a, b) => a.sort - b.sort);

/** The list with this basic in it, as it is now. */
const withBasic = (list: Basic[], basic: Basic) =>
  inOrder(
    list.some((b) => b.id === basic.id)
      ? list.map((b) => (b.id === basic.id ? basic : b))
      : [...list, basic],
  );

function BasicsSettings({ pairing }: { pairing: Pairing }) {
  const { value, error, change } = useSaved(pairing, loadBasics);
  if (!value && !error) return null;
  const basics = value ?? [];

  const save = (basic: Basic, changes: BasicChanges) =>
    change(
      (list) => withBasic(list, { ...basic, ...changes }),
      async () => {
        const saved = await patchBasic(pairing, basic.id, changes);
        return (list) => withBasic(list, saved);
      },
    );

  const add = (label: string) => {
    const sort = Math.max(-1, ...basics.map((b) => b.sort)) + 1;
    const input = { label, active: true, sort };
    const id = crypto.randomUUID();
    change(
      (list) => withBasic(list, { id, ...input }),
      async () => {
        const saved = await putBasic(pairing, id, input);
        return (list) => withBasic(list, saved);
      },
    );
    return true;
  };

  /** Numbered from 0 in their new order, on or off. */
  const reorder = (order: string[]) =>
    change(
      (list) =>
        inOrder(
          list.map((b) => ({ ...b, sort: order.includes(b.id) ? order.indexOf(b.id) : b.sort })),
        ),
      async () => {
        const saved = await orderBasics(pairing, order);
        return () => saved.basics;
      },
    );

  const byId = new Map(basics.map((b) => [b.id, b]));
  return (
    <SettingsGroup
      title="Basics"
      hint="A check-in lists the ones you haven't ticked yet."
      error={error}
    >
      <ReorderList
        ids={basics.map((b) => b.id)}
        label="Basics"
        onReorder={reorder}
        rowClass={(id) => (byId.get(id)?.active ? undefined : "is-off")}
      >
        {(id) => {
          const b = byId.get(id);
          return (
            b && (
              <>
                <InlineName value={b.label} onSave={(label) => save(b, { label })} />
                <Switch
                  ariaLabel={b.label}
                  checked={b.active}
                  onChange={(active) => save(b, { active })}
                />
              </>
            )
          );
        }}
      </ReorderList>
      <AddTextRow label="New basic" placeholder="Add a basic" maxLength={64} onAdd={add} />
    </SettingsGroup>
  );
}

function CalendarSettings({ pairing }: { pairing: Pairing }) {
  return <GoogleCalendar google={useGoogleCalendar(pairing)} size="md" />;
}

function JournalSettings({ pairing }: { pairing: Pairing }) {
  const download = useExtraDownloads(pairing);
  return (
    <>
      <ExtraCard download={download("voice")} size="md" />
      <ExtraCard download={download("key_points")} size="md" />
    </>
  );
}

function StartupSettings() {
  const { enabled, set, error } = useAutostart();
  const shortcuts = useShortcuts();
  const rows = [
    ["capture", "Capture", `Adds ${useCaptured()} from any app.`],
    ["glance", "Glance", "Shows or hides the Glance window."],
  ] as const;
  return (
    <>
      <SettingsGroup title="Startup" error={error}>
        <SwitchRow
          label="Start with Windows"
          checked={enabled ?? false}
          disabled={enabled === null}
          onChange={set}
        />
      </SettingsGroup>
      <SettingsGroup title="Shortcuts" note="They work in games too.">
        {rows.map(([which, label, detail]) => (
          <ShortcutField key={which} which={which} name={`${label} shortcut`} shortcuts={shortcuts}>
            {(field, problem) => (
              <SettingsRow label={label} detail={detail} below={problem}>
                {field}
              </SettingsRow>
            )}
          </ShortcutField>
        ))}
      </SettingsGroup>
    </>
  );
}

/** What Cairn does, then what it runs on. */
const PC_PAGES: SideNavItem<SettingsPage>[][] = [
  [
    { id: "day", name: "Day and check-ins", icon: <ClockIcon /> },
    { id: "basics", name: "Basics", icon: <CheckSquareIcon /> },
    { id: "breaks", name: "Breaks", icon: <CoffeeIcon /> },
    { id: "games", name: "Games", icon: <GamepadIcon /> },
    { id: "calendar", name: "Calendar", icon: <CalendarIcon /> },
    { id: "journal", name: "Journal", icon: <MicIcon /> },
  ],
  [
    { id: "desktop", name: "This PC", icon: <MonitorIcon /> },
    { id: "devices", name: "Devices", icon: <DevicesIcon /> },
    { id: "server", name: "Server", icon: <ServerIcon /> },
  ],
];

/** A browser can't see what's on the screen: no breaks, no games. */
const PC_ONLY = new Set<SettingsPage>(["breaks", "games"]);
const BROWSER_PAGE = { id: "desktop", name: "This browser", icon: <AppWindowIcon /> } as const;
const PAGES = inBrowser
  ? PC_PAGES.map((group) =>
      group
        .filter(({ id }) => !PC_ONLY.has(id))
        .map((page) => (page.id === BROWSER_PAGE.id ? BROWSER_PAGE : page)),
    )
  : PC_PAGES;

/**
 * Settings: Back and the title, the page icons at the right (`nav`), its own pages listed at the
 * left and the chosen one beside them.
 */
export function Settings({
  pairing,
  nav,
  asked,
  onBack,
}: {
  pairing: Pairing;
  nav: ReactNode;
  /** The page a button elsewhere asked for: a new object each time, so asking again counts. */
  asked: { page: SettingsPage } | null;
  onBack: () => void;
}) {
  const [page, setPage] = useState<SettingsPage>(asked?.page ?? "day");
  /** The late-night reasons, a page under Day and check-ins: open, or just left. */
  const [reasons, setReasons] = useState<"open" | "left" | null>(null);
  const select = (next: SettingsPage) => {
    setPage(next);
    setReasons(null);
  };
  // Asked for while Settings is open.
  const [seen, setSeen] = useState(asked);
  if (asked !== seen) {
    setSeen(asked);
    if (asked) select(asked.page);
  }
  // Without a Google client, one can be entered where the server is managed.
  const clientMissing = useServer(pairing.device_id)?.calendar_available === false;
  const manages = useCanManage(pairing);
  const calendar = useCanConnectCalendar() || (clientMissing && manages);
  const canDownload = useCanDownload();
  const { value: settings, error, change } = useSaved(pairing, getSettings);
  // Here already, because an older server has no Server page.
  const server = useSaved(pairing, loadServerStatus);
  // An older server doesn't say.
  const tailscale = server.value?.status?.leaves.some((l) => l.id === "tailscale") ?? true;
  const without: Partial<Record<SettingsPage, boolean>> = {
    calendar: !calendar,
    journal: !canDownload.voice && !canDownload.key_points,
    server: server.value?.status === null,
  };
  const save = (changes: SettingsChanges) =>
    change(
      (s) => changed(s, changes),
      async () => {
        const saved = await patchSettings(pairing, changes);
        return () => saved;
      },
    );
  const pages: Record<SettingsPage, ReactNode> = {
    day:
      settings && reasons === "open" ? (
        <LateNightReasons
          reasons={settings.late_night_reasons}
          error={error}
          onChange={(late_night_reasons) => save({ late_night_reasons })}
          onBack={() => setReasons("left")}
        />
      ) : (
        <DaySettings
          settings={settings}
          error={error}
          save={save}
          onReasons={() => setReasons("open")}
          fromReasons={reasons === "left"}
        />
      ),
    basics: <BasicsSettings pairing={pairing} />,
    breaks: <BreakSettings />,
    games: <GameSettings pairing={pairing} />,
    calendar: <CalendarSettings pairing={pairing} />,
    journal: <JournalSettings pairing={pairing} />,
    devices: <DevicesSettings pairing={pairing} tailscale={tailscale} />,
    server: <ServerSettings pairing={pairing} saved={server} />,
    desktop: (
      <>
        {inBrowser ? (
          <BrowserSettings />
        ) : (
          <>
            <StartupSettings />
            <UpdateSettings />
          </>
        )}
        <Status pairing={pairing} />
      </>
    ),
  };
  return (
    <div className="settings-page">
      <header className="page-header">
        <span className="row page-heading">
          <BackButton onClick={onBack} />
          <h1 className="page-title">Settings</h1>
        </span>
        {nav}
      </header>
      <div className="settings-body-layout">
        <SideNav
          label="Settings"
          groups={PAGES.map((group) => group.filter(({ id }) => !without[id]))}
          current={page}
          onSelect={select}
        />
        <div key={`${page} ${reasons === "open"}`} className="settings-content appear">
          {pages[page]}
        </div>
      </div>
    </div>
  );
}
