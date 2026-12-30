import type { Game, GameInput } from "@cairn/shared";
import { useEffect, useState } from "react";
import { listGames, putGame } from "./api.ts";
import {
  type ActivityPrefs,
  type GameCandidates,
  gameCandidates,
  getActivityPrefs,
  scheduleChanged,
  setActivityPrefs,
} from "./desktop.ts";
import { type GameOption, gameName, gameOptions } from "./game-search.ts";
import type { Pairing } from "./pairing.ts";
import { AddButtonRow, InlineName, SettingsGroup, SettingsRow, SwitchRow } from "./settings-ui.tsx";
import { Button, Field, Select, TextInput, usePopover } from "./ui.tsx";

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** How long at the desk a reminder can wait for, as a Select's options. */
export const INTERVALS = [30, 40, 50, 60, 75, 90].map((m) => [m, `${m} min`] as const);

/** Break reminders (SPEC 4.6), kept on this PC. */
export function BreakSettings() {
  const [prefs, setPrefs] = useState<ActivityPrefs | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getActivityPrefs().then(setPrefs, (err: unknown) => setError(describe(err)));
  }, []);

  if (!prefs) return error ? <p className="error">{error}</p> : null;

  const save = (next: ActivityPrefs) => {
    setActivityPrefs(next).then(
      () => setPrefs(next),
      (err: unknown) => setError(describe(err)),
    );
  };

  return (
    <SettingsGroup title="Breaks" error={error}>
      <SwitchRow
        label="Remind me to stand up"
        detail="After this long at the desk"
        checked={prefs.breaks}
        onChange={(breaks) => save({ ...prefs, breaks })}
      >
        <Select
          aria-label="Time at the desk"
          value={prefs.minutes}
          options={INTERVALS}
          disabled={!prefs.breaks}
          onChange={(minutes) => save({ ...prefs, minutes })}
        />
      </SwitchRow>
    </SettingsGroup>
  );
}

/** "a.exe, b.exe" ⇄ ["a.exe", "b.exe"]. */
const splitNames = (text: string) =>
  text
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);

/**
 * A game: its name (click to rename) and, under it, its program files, whether break reminders wait
 * for it and whether it asks "Worth it?". Edit opens the rest: the switches for both, program files,
 * the in-match program and Remove.
 */
function GameRow({ game, onSave }: { game: Game; onSave: (g: Game) => void }) {
  const [editing, setEditing] = useState(false);
  const [programs, setPrograms] = useState(game.process_names.join(", "));
  const [match, setMatch] = useState(game.match_process ?? "");
  const caption = [
    game.process_names.join(", "),
    game.match_process && `in a match: ${game.match_process}`,
    !game.breaks_during && "break reminders wait",
    game.watched && "asks “Worth it?”",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <SettingsRow
      as="li"
      label={<InlineName value={game.name} onSave={(name) => onSave({ ...game, name })} />}
      detail={caption}
      below={
        editing && (
          <div className="game-details">
            <SwitchRow
              label="Break reminders while playing"
              detail="When off, they wait until you leave the game"
              checked={game.breaks_during}
              onChange={(breaks_during) => onSave({ ...game, breaks_during })}
            />
            <SwitchRow
              label="Ask “Worth it?” after playing 45 min or more"
              checked={game.watched}
              onChange={(watched) => onSave({ ...game, watched })}
            />
            <Field label="Program files, separated by commas">
              <TextInput
                value={programs}
                onChange={(e) => setPrograms(e.target.value)}
                onBlur={() => {
                  const names = splitNames(programs);
                  if (names.length > 0 && names.join(", ") !== game.process_names.join(", ")) {
                    onSave({ ...game, process_names: names });
                  }
                }}
              />
            </Field>
            <Field label="Program while in a match (optional)">
              <TextInput
                value={match}
                onChange={(e) => setMatch(e.target.value)}
                onBlur={() => {
                  const next = match.trim() || null;
                  if (next !== game.match_process) onSave({ ...game, match_process: next });
                }}
              />
            </Field>
            <p className="hint">
              Only for games with a launcher or lobby, like League of Legends: then only time in
              this program counts as playing.
            </p>
            <div className="row row-end">
              <Button kind="secondary" size="sm" onClick={() => onSave({ ...game, active: false })}>
                Remove
              </Button>
            </div>
          </div>
        )
      }
    >
      <Button kind="quiet" size="sm" aria-expanded={editing} onClick={() => setEditing(!editing)}>
        {editing ? "Done" : "Edit"}
      </Button>
    </SettingsRow>
  );
}

/**
 * The game list (SPEC 4.6a). A game is in front when one of its program files is; with an
 * in-match program, only while that one runs (a launcher's lobby doesn't count). Watched games
 * ask "Worth it?" after long sessions. Removing a game turns it off (`active: false`) and hides
 * it; adding it again turns the same entry back on.
 */
export function GameSettings({ pairing }: { pairing: Pairing }) {
  const [games, setGames] = useState<Game[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listGames(pairing).then(
      (r) => setGames(r.games),
      (err: unknown) => setError(`Couldn't load games: ${describe(err)}`),
    );
  }, [pairing]);

  const save = async ({ id, ...input }: GameInput & { id: string }) => {
    try {
      const saved = await putGame(pairing, id, input);
      setGames((list) => {
        const rest = (list ?? []).filter((g) => g.id !== saved.id);
        return [...rest, saved].toSorted((a, b) => a.name.localeCompare(b.name));
      });
      setError(null);
      // The shell refetches the list with the schedule.
      await scheduleChanged();
    } catch (err) {
      setError(`Couldn't save: ${describe(err)}`);
    }
  };

  const add = (option: GameOption) => {
    const removed = games?.find((g) => !g.active && g.process_names.includes(option.exe));
    if (removed) return save({ ...removed, active: true });
    // Break reminders are left out: the server knows which games are online matches.
    return save({
      id: crypto.randomUUID(),
      name: gameName(option),
      process_names: [option.exe],
      match_process: null,
      watched: false,
      active: true,
    });
  };
  const shown = (games ?? []).filter((g) => g.active);
  const listed = new Set(shown.flatMap((g) => g.process_names));

  return (
    <SettingsGroup
      title="Games"
      hint="Check-ins wait while one of these is in front. To add a game, start it first."
      error={error}
    >
      {shown.length > 0 && (
        <ul className="plain-list">
          {shown.map((g) => (
            <GameRow key={g.id} game={g} onSave={(next) => void save(next)} />
          ))}
        </ul>
      )}
      {adding ? (
        <div className="settings-row">
          <GameSearch
            listed={listed}
            onPick={(option) => void add(option)}
            onDone={() => setAdding(false)}
          />
        </div>
      ) : (
        <AddButtonRow label="Add a game" onClick={() => setAdding(true)} />
      )}
    </SettingsGroup>
  );
}

const EMPTY: GameCandidates = { recent: [], running: [] };
const optionId = (i: number) => `game-option-${i}`;
const GROUP_TITLES = { recent: "Seen full screen lately", running: "Running now" } as const;

/**
 * "Add a game": a search over programs seen full screen lately and those running now, read when
 * it opens (SPEC 4.6a). Picking one adds it, named by its window title. A typed program file
 * ending in .exe can be added too, for a game that isn't running.
 */
function GameSearch({
  listed,
  onPick,
  onDone,
}: {
  listed: ReadonlySet<string>;
  onPick: (option: GameOption) => void;
  /** Picked one, or left it (Esc, or clicking away with nothing typed). */
  onDone: () => void;
}) {
  const [query, setQuery] = useState("");
  const [candidates, setCandidates] = useState<GameCandidates>(EMPTY);
  const [active, setActive] = useState(0);
  const pop = usePopover<HTMLInputElement>({
    matchWidth: true,
    onOpen: () => {
      // Read fresh each time: what's running changes.
      gameCandidates().then(setCandidates, () => setCandidates(EMPTY));
    },
    onClose: () => setActive(0),
  });
  const options = gameOptions(candidates, listed, query);
  const pick = (option: GameOption | undefined) => {
    if (!option) return;
    onPick(option);
    setQuery("");
    pop.close();
    onDone();
  };

  return (
    <span className="game-search">
      <TextInput
        {...pop.anchorProps}
        role="combobox"
        aria-label="Add a game"
        aria-autocomplete="list"
        aria-activedescendant={pop.open && options.length > 0 ? optionId(active) : undefined}
        placeholder="Search programs"
        value={query}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by the + row
        autoFocus
        onFocus={() => pop.show()}
        onClick={() => pop.show()}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
          pop.show();
        }}
        onBlur={() => {
          pop.close(false);
          if (!query.trim()) onDone();
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.show();
            const by = e.key === "ArrowDown" ? 1 : -1;
            setActive((a) => Math.max(0, Math.min(options.length - 1, a + by)));
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(options[active]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            pop.close();
            onDone();
          }
        }}
      />
      <div
        {...pop.panelProps}
        role="listbox"
        aria-label="Programs"
        className="menu game-menu"
        // Clicking an option mustn't blur the field first.
        onPointerDown={(e) => e.preventDefault()}
      >
        {options.length === 0 && (
          <p className="game-menu-empty">
            {query.trim()
              ? "No match. Type its program file, e.g. game.exe."
              : "Start a game first"}
          </p>
        )}
        {options.map((option, i) => {
          const group = option.kind === "program" ? option.group : null;
          const prev = options[i - 1];
          const heading = group && (prev?.kind !== "program" || prev.group !== group);
          return (
            <div key={`${group ?? "typed"}-${option.exe}`} role="presentation">
              {heading && <p className="game-menu-group">{GROUP_TITLES[group]}</p>}
              <div
                id={optionId(i)}
                role="option"
                aria-selected={i === active}
                className={
                  i === active ? "menu-option game-option active" : "menu-option game-option"
                }
                onPointerMove={() => setActive(i)}
                onClick={() => pick(option)}
              >
                {option.kind === "program" ? (
                  <span className="menu-option-label game-option-text">
                    <span className="game-option-title">{gameName(option)}</span>
                    <span className="menu-option-keys">{option.exe}</span>
                  </span>
                ) : (
                  <span className="menu-option-label">Add {option.exe}</span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </span>
  );
}
