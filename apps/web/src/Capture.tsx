// The capture window (SPEC 4.1): opened near the cursor by its shortcut (4.9b). One screen: the source
// (clipboard text or screenshot) and its context in one card, the items below as a list, filled by
// Unpack or added by hand; chips edit their value in place. Nothing is written before Add.
import { CaptureItem, MAX_CAPTURE_ITEMS, type CaptureItemType } from "@cairn/shared";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiError, capture, confirmCapture, discardCapture } from "./api.ts";
import {
  blankItem,
  FRESH_CLIPBOARD_SECS,
  dateOf,
  splitInstant,
  TYPE_LABELS,
  whenLabels,
  withAllDay,
  withTimes,
  withType,
} from "./capture.ts";
import {
  announceDataChanged,
  closeCapture,
  fitCapture,
  logicalToday,
  readClipboard,
  type ClipboardCapture,
} from "./desktop.ts";
import { usePairing } from "./hooks.ts";
import { DatePicker, TimeFields } from "./pickers.tsx";
import { RepeatPicker } from "./Repeat.tsx";
import { repeatText } from "./tasks.ts";
import { useExtras, useServer } from "./server-info.ts";
import { NotPaired, ProblemLine, type Problem, SIGN_IN_EXPIRED } from "./SettingsLink.tsx";
import { ageLabel } from "./time-text.ts";
import {
  AddRow,
  Button,
  CalendarIcon,
  CircleIcon,
  IconButton,
  IconMenu,
  POPOVER_ROOM,
  type IconOption,
  NoteIcon,
  TextArea,
  TextInput,
  usePopover,
  ValueButton,
} from "./ui.tsx";

/** A little longer than the shell takes to ease the window to a new height. */
const GROW_MS = 200;

/** How long "Added" shows on the button before the window closes. */
const ADDED_MS = 500;

/** Placeholder rows while unpacking. */
const SKELETON_ROWS = 2;

type Row = {
  /** Random, not a counter: a module counter restarts on hot reload while rows stay. */
  key: string;
  item: CaptureItem;
};

/** What went wrong, with a button for what's fixed in Settings. */
function problem(err: unknown): Problem {
  if (err instanceof ApiError && err.code === "calendar_not_connected") {
    return { text: "Calendar isn't connected", fix: { page: "calendar", label: "Connect" } };
  }
  if (err instanceof ApiError && err.code === "calendar_reauth") return SIGN_IN_EXPIRED;
  return { text: message(err) };
}

function message(err: unknown): string {
  if (!(err instanceof ApiError)) return "Something went wrong";
  switch (err.code) {
    case "unreachable":
      return "Can't reach the server";
    case "not_configured":
      return "Unpacking isn't set up on the server";
    case "parse_failed":
      return "Couldn't unpack it. Try again.";
    case "calendar_failed":
      return "Couldn't add it to Google Calendar. Try again.";
    default:
      return err.message;
  }
}

const todayString = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The first non-empty line, for the text source's row. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "";

const isValid = (item: CaptureItem) => CaptureItem.safeParse(item).success;
const hasTitle = (row: Row) => row.item.title.trim() !== "";

const newRow = (item: CaptureItem): Row => ({ key: crypto.randomUUID(), item });

/** Dates the user set are no longer a guess. */
const checked = (item: CaptureItem): CaptureItem => ({ ...item, date_confidence: "high" });

/**
 * The item's day as text; clicking opens the date picker. Tasks can have no date; an all-day
 * event picks its first and last day. Opening it and leaving it checks a guessed date.
 */
function DayValue({
  item,
  today,
  unsure,
  onChange,
  onChecked,
}: {
  item: CaptureItem;
  today: string;
  unsure: boolean;
  onChange: (item: CaptureItem) => void;
  onChecked: () => void;
}) {
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('.date-day[tabindex="0"]')?.focus(),
    onClose: onChecked,
  });
  const { day } = whenLabels(item);
  const timed = item.type === "event" && !item.all_day && item.start ? item.start : null;

  const pick = (start: string, end: string | null) => {
    if (timed) {
      const from = splitInstant(timed);
      const to = item.end ? splitInstant(item.end).time : "";
      onChange(checked(withTimes(item, start, from.time, to)));
    } else {
      onChange(checked({ ...item, start, end: item.type === "event" ? end : null }));
    }
    pop.close();
  };

  return (
    <>
      <ValueButton
        {...pop.anchorProps}
        aria-haspopup="dialog"
        label={day ? (unsure ? `${day}?` : day) : "No date"}
        muted={!day}
        unsure={unsure && Boolean(day)}
        onClick={pop.toggle}
      />
      <div {...pop.panelProps} role="dialog" aria-label="Date" className="menu picker">
        {pop.open && (
          <DatePicker
            value={dateOf(item)}
            end={item.type === "event" && item.all_day ? item.end : null}
            today={today}
            range={item.type === "event" && item.all_day}
            onPick={pick}
            onNone={
              item.type === "task"
                ? () => {
                    onChange(
                      checked({ ...item, start: null, ...(item.repeat && { repeat: null }) }),
                    );
                    pop.close();
                  }
                : undefined
            }
          />
        )}
      </div>
    </>
  );
}

/** How a task repeats, as text after its day; clicking opens the repeat picker. */
function RepeatValue({
  item,
  today,
  onChange,
}: {
  item: CaptureItem;
  today: string;
  onChange: (item: CaptureItem) => void;
}) {
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus(),
  });
  return (
    <>
      <ValueButton
        {...pop.anchorProps}
        aria-haspopup="dialog"
        label={item.repeat ? repeatText(item.repeat, dateOf(item)) : "Repeat"}
        muted={!item.repeat}
        onClick={pop.toggle}
      />
      <div {...pop.panelProps} role="dialog" aria-label="Repeat" className="menu repeat-picker">
        {pop.open && (
          <RepeatPicker
            repeat={item.repeat ?? null}
            date={dateOf(item)}
            today={today}
            onSet={(repeat, date) => {
              onChange(repeat ? checked({ ...item, repeat, start: date }) : { ...item, repeat });
              pop.close();
            }}
          />
        )}
      </div>
    </>
  );
}

/**
 * An event's time as text; clicking opens start and end fields. An all-day event shows "Add
 * time", which gives it a time and opens the fields; "All day" in them takes it back.
 */
function TimeValue({
  item,
  unsure,
  onChange,
  onChecked,
}: {
  item: CaptureItem;
  unsure: boolean;
  onChange: (item: CaptureItem) => void;
  onChecked: () => void;
}) {
  const pop = usePopover({
    closeOnEnter: true,
    onOpen: (panel) => panel.querySelector("input")?.focus(),
    onClose: onChecked,
  });
  const { time } = whenLabels(item);
  const timed = !item.all_day && item.start ? splitInstant(item.start) : null;
  const end = timed && item.end ? splitInstant(item.end).time : "";

  return (
    <>
      <ValueButton
        {...pop.anchorProps}
        aria-haspopup="dialog"
        label={item.all_day ? "Add time" : (time ?? "Add time")}
        muted={item.all_day}
        unsure={unsure && !item.all_day}
        onClick={() => {
          if (item.all_day) {
            onChange(checked(withAllDay(item, false)));
            // Open once the fields have a time to show.
            requestAnimationFrame(pop.show);
          } else pop.toggle();
        }}
      />
      <div {...pop.panelProps} role="dialog" aria-label="Time" className="menu picker">
        {pop.open && timed && (
          <TimeFields
            start={timed.time}
            end={end}
            onChange={(from, to) => onChange(checked(withTimes(item, timed.date, from, to)))}
            onAllDay={() => {
              onChange(checked(withAllDay(item, true)));
              pop.close();
            }}
          />
        )}
      </div>
    </>
  );
}

function ItemRow({
  row,
  today,
  onChange,
  onRemove,
  onEnter,
}: {
  row: Row;
  /** The logical date, for the date picker's quick picks. */
  today: string;
  onChange: (row: Row) => void;
  onRemove: () => void;
  /** Enter in the title: on to the add row. */
  onEnter: () => void;
}) {
  const { item } = row;
  const { calendar } = useExtras();
  const setItem = (next: CaptureItem) => onChange({ ...row, item: next });
  /** Looking at a guessed date or time and leaving it is checking it. */
  const markChecked = () => {
    if (item.date_confidence === "low") setItem(checked(item));
  };
  const unsure = item.date_confidence === "low" && item.type !== "note";
  const invalid = hasTitle(row) && !isValid(item);

  // The day and time, as text: unset ones dimmer, guesses in the attention color.
  const parts: ReactNode[] = [];
  if (item.type !== "note") {
    parts.push(
      <DayValue
        key="day"
        item={item}
        today={today}
        unsure={unsure}
        onChange={setItem}
        onChecked={markChecked}
      />,
    );
  }
  if (item.type === "task") {
    parts.push(<RepeatValue key="repeat" item={item} today={today} onChange={setItem} />);
  }
  if (item.type === "event") {
    parts.push(
      <TimeValue
        key="time"
        item={item}
        unsure={unsure}
        onChange={setItem}
        onChecked={markChecked}
      />,
    );
  }

  return (
    <li className="capture-item">
      <IconMenu
        className="capture-type"
        label="Type"
        value={item.type}
        options={calendar ? TYPE_OPTIONS : TYPE_OPTIONS.filter((o) => o.value !== "event")}
        onChange={(type) => setItem(withType(item, type, today))}
      />
      <div className="capture-item-main">
        <div className="capture-item-head">
          <TextInput
            bare
            className="capture-item-title"
            aria-label="Title"
            placeholder="Title"
            value={item.title}
            maxLength={200}
            onChange={(e) => setItem({ ...item, title: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !(e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                onEnter();
              }
            }}
          />
          <IconButton label="Remove" className="capture-remove" onClick={onRemove}>
            ×
          </IconButton>
        </div>
        {parts.length > 0 && (
          <div className="capture-meta">
            {parts.filter(Boolean).flatMap((part, i) =>
              i === 0
                ? [part]
                : [
                    <span key={`sep${i}`} className="capture-meta-sep" aria-hidden="true">
                      ·
                    </span>,
                    part,
                  ],
            )}
          </div>
        )}
        {/* Notes come only from Unpack; there's no details field to fill in by hand. */}
        {item.notes && <p className="capture-notes">{item.notes}</p>}
        {invalid && <p className="error">Fix the date or time</p>}
      </div>
    </li>
  );
}

const TYPE_OPTIONS: IconOption<CaptureItemType>[] = [
  { value: "event", label: TYPE_LABELS.event, icon: <CalendarIcon /> },
  { value: "task", label: TYPE_LABELS.task, icon: <CircleIcon /> },
  { value: "note", label: TYPE_LABELS.note, icon: <NoteIcon /> },
];

function CaptureHeader({ onClose }: { onClose: () => void }) {
  return (
    <header className="capture-header" data-tauri-drag-region>
      <h1 className="capture-title" data-tauri-drag-region>
        Capture
      </h1>
      <IconButton label="Close" onClick={onClose}>
        ×
      </IconButton>
    </header>
  );
}

const nothing = () => undefined;

/** The window with these titles as tasks, for setup: only to look at. */
export function CapturePicture({ titles, today }: { titles: string[]; today: string }) {
  return (
    <>
      <CaptureHeader onClose={nothing} />
      <div className="capture-content">
        <section className="capture-list">
          <ul className="plain-list capture-items">
            {titles.map((title) => (
              <ItemRow
                key={title}
                row={{ key: title, item: { ...blankItem(), title } }}
                today={today}
                onChange={nothing}
                onRemove={nothing}
                onEnter={nothing}
              />
            ))}
          </ul>
          <AddRow aria-label="Add item" placeholder="Add item" readOnly />
        </section>
      </div>
    </>
  );
}

/** A faint row where an unpacked item will land. */
function SkeletonRow() {
  return (
    <li className="capture-item capture-skeleton" aria-hidden="true">
      <span className="capture-skeleton-bar is-title" />
      <span className="capture-skeleton-bar is-chips" />
    </li>
  );
}

export function Capture() {
  const { pairing } = usePairing();
  const server = useServer(pairing?.device_id);
  /**
   * Whether this window can unpack, settled as it opens (null until then), so nothing changes
   * under what's being typed. Without it the clipboard isn't read at all.
   */
  const [canRead, setCanRead] = useState<boolean | null>(null);
  const [clip, setClip] = useState<ClipboardCapture | null>(null);
  if (canRead === null && server) {
    setCanRead(server.extras.unpack);
    if (!server.extras.unpack) setClip({ kind: "empty" });
  }
  const [text, setText] = useState("");
  const [context, setContext] = useState("");
  const [rows, setRows] = useState<Row[]>([]);
  const [unpacking, setUnpacking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<Problem | null>(null);
  /** The logical date (the day ends at 05:00), from the server via the shell. */
  const [today, setToday] = useState(todayString);
  /** The add row's text. */
  const [draft, setDraft] = useState("");
  const addRow = useRef<HTMLInputElement>(null);
  /** Not an error: the last Unpack found nothing. */
  const [notice, setNotice] = useState<string | null>(null);
  /** The last Unpack's capture, pending on the server; Add confirms it with every item. */
  const readId = useRef<string | null>(null);
  /** Used instead when nothing was read: the server stores a capture made by hand. */
  const manualId = useRef(crypto.randomUUID());
  /** An older clipboard, offered rather than prefilled (it's rarely empty). */
  const [offered, setOffered] = useState<Exclude<ClipboardCapture, { kind: "empty" }> | null>(null);
  /** The source card: shown for a fresh clipboard or once one is loaded. */
  const [showSource, setShowSource] = useState(false);
  /** The screenshot at full width, or the text open for editing. */
  const [expanded, setExpanded] = useState(false);
  /** This source (with this context) was unpacked; editing either makes Unpack current again. */
  const [unpacked, setUnpacked] = useState(false);

  useLayoutEffect(() => {
    document.body.className = "capture-body";
  }, []);

  useEffect(() => {
    // Until the shell has a schedule, the calendar date stands in.
    logicalToday().then(
      (date) => date && setToday(date),
      () => undefined,
    );
  }, []);

  useEffect(() => {
    if (!canRead) return;
    readClipboard().then(
      (c) => {
        const fresh =
          c.kind !== "empty" && c.copiedSecsAgo !== null && c.copiedSecsAgo <= FRESH_CLIPBOARD_SECS;
        if (c.kind !== "empty") setOffered(c);
        if (fresh) {
          setClip(c);
          setShowSource(true);
          if (c.kind === "text") setText(c.text.slice(0, 20_000));
          return;
        }
        // Nothing just copied: start in the add row, for adding by hand.
        setClip({ kind: "empty" });
      },
      () => setClip({ kind: "empty" }),
    );
  }, [canRead]);

  const image = clip?.kind === "image" ? clip : null;

  const useOffered = () => {
    if (!offered) return;
    setClip(offered);
    setShowSource(true);
    setUnpacked(false);
    if (offered.kind === "text") setText(offered.text.slice(0, 20_000));
  };

  /** Back to adding by hand; the clipboard stays one click away. */
  const clearSource = () => {
    setClip({ kind: "empty" });
    setText("");
    setContext("");
    setShowSource(false);
    setExpanded(false);
    setUnpacked(false);
    setNotice(null);
  };
  const canUnpack = Boolean(text.trim() || image);
  /** What was typed in the add row but not yet entered is added too. */
  const typed = draft.trim();
  const toAdd = [
    ...rows.filter(hasTitle).map((r) => r.item),
    ...(typed ? [{ ...blankItem(), title: typed }] : []),
  ];
  const ready = toAdd.length > 0 && toAdd.every(isValid);
  const canAddRow = rows.length < MAX_CAPTURE_ITEMS;
  /** Until there's something to add, unpacking the source is the next step (again, if it found nothing). */
  const unpackFirst = showSource && canUnpack && toAdd.length === 0;
  /**
   * After Unpack the source steps back (a slim row, its context hidden unless set), but not when
   * it found nothing: then context is the way to try again.
   */
  const compact = unpacked && !expanded && !unpacking && toAdd.length > 0;

  const close = useCallback(() => {
    // A proposal that wasn't saved is kept as discarded (SPEC 4.1); best effort.
    if (pairing && readId.current && !saved) {
      void discardCapture(pairing, readId.current).catch(() => undefined);
    }
    void closeCapture();
  }, [pairing, saved]);

  const unpack = async () => {
    if (!pairing || unpacking || !canUnpack) return;
    setError(null);
    setNotice(null);
    setUnpacking(true);
    setExpanded(false);
    // A new id per Unpack: the server would otherwise return the earlier capture, ignoring edits.
    const id = crypto.randomUUID();
    try {
      const record = await capture(pairing, {
        id,
        text: image ? null : text.trim() || null,
        context: context.trim() || null,
        image: image?.image ?? null,
      });
      if (readId.current) void discardCapture(pairing, readId.current).catch(() => undefined);
      readId.current = id;
      setRows((current) =>
        [...current.filter(hasTitle), ...record.items.map((item) => newRow(item))].slice(
          0,
          MAX_CAPTURE_ITEMS,
        ),
      );
      setUnpacked(true);
      if (record.items.length === 0) setNotice("Found nothing to add");
    } catch (err) {
      setError(problem(err));
    } finally {
      setUnpacking(false);
    }
  };

  const save = async () => {
    if (!pairing || saving || saved || !ready) return;
    setError(null);
    setSaving(true);
    try {
      await confirmCapture(pairing, readId.current ?? manualId.current, toAdd);
      void announceDataChanged();
      // "Added" on the button, then the window goes at the size it is.
      setSaved(true);
      setTimeout(() => void closeCapture(), ADDED_MS);
    } catch (err) {
      setError(problem(err));
    } finally {
      setSaving(false);
    }
  };

  /** Enter in the add row: the typed item joins the list; the row stays focused for the next. */
  const addTyped = () => {
    if (!typed || !canAddRow) return;
    setRows((current) => [...current, newRow({ ...blankItem(), title: typed })]);
    setDraft("");
    requestAnimationFrame(() => addRow.current?.scrollIntoView({ block: "nearest" }));
  };
  const focusAddRow = () => addRow.current?.focus();
  const removeRow = (key: string) => setRows((current) => current.filter((r) => r.key !== key));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);

  /** Ctrl+Enter: Unpack from the source or when that's the next step, otherwise Add. */
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || !(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    const inSource = (e.target as Element).closest(".capture-source") !== null;
    if (unpackFirst || (inSource && canUnpack)) void unpack();
    else void save();
  };

  const editText = (value: string) => {
    setText(value);
    setUnpacked(false);
  };
  const editContext = (value: string) => {
    setContext(value);
    setUnpacked(false);
  };
  const copied =
    clip && clip.kind !== "empty" && clip.copiedSecsAgo !== null
      ? `Copied ${ageLabel(clip.copiedSecsAgo)}`
      : "From clipboard";

  const count = toAdd.length;
  const primaryLabel = saved
    ? "Added"
    : saving
      ? "Adding…"
      : count > 1
        ? `Add ${count} items`
        : "Add";

  // Fit the window to its content: no empty space under one task, room for a long list.
  const frame = useRef<HTMLDivElement>(null);
  const measure = useCallback((content: HTMLDivElement | null) => {
    if (!content) return;
    let last = 0;
    /** A popover that doesn't fit asks for this much (POPOVER_ROOM); 0 once it closes. */
    let room = 0;
    let unhide: ReturnType<typeof setTimeout> | undefined;
    const fit = () => {
      const el = frame.current;
      if (!el) return;
      let height = el.offsetHeight - el.clientHeight; // the frame's border
      for (const child of Array.from(el.children) as HTMLElement[]) {
        // The scroll area's own height is clipped; its content's is the natural one.
        height += child.classList.contains("capture-scroll")
          ? content.offsetHeight
          : child.offsetHeight;
      }
      height = Math.max(Math.ceil(height), room);
      // While the window grows (the shell eases it), the content is briefly taller than the
      // window: keep the scrollbar from flashing.
      const scroll = content.parentElement;
      if (scroll && last > 0 && height > last) {
        scroll.style.overflowY = "hidden";
        clearTimeout(unhide);
        unhide = setTimeout(() => (scroll.style.overflowY = ""), GROW_MS);
      }
      last = height;
      void fitCapture(height);
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(content);
    const onRoom = (e: Event) => {
      room = (e as CustomEvent<number>).detail;
      fit();
    };
    window.addEventListener(POPOVER_ROOM, onRoom);
    return () => {
      observer.disconnect();
      window.removeEventListener(POPOVER_ROOM, onRoom);
      clearTimeout(unhide);
    };
  }, []);

  const busy = unpacking || saved;

  return (
    <div ref={frame} className="capture" onKeyDown={onKeyDown}>
      <CaptureHeader onClose={close} />

      {pairing === null && (
        <div className="capture-scroll">
          <div ref={measure} className="capture-content">
            <NotPaired />
          </div>
        </div>
      )}

      {/* Rendered once the clipboard is checked, so the first fit already has the blank item. */}
      {pairing && clip !== null && (
        <>
          <div className="capture-scroll">
            <div ref={measure} className="capture-content">
              {showSource && (
                <section className={compact ? "capture-source is-compact" : "capture-source"}>
                  {/* One source, like an attachment: the screenshot or the text, and its context. */}
                  <div className="capture-attachment">
                    {image && (
                      <button
                        type="button"
                        className="capture-thumb"
                        aria-label={expanded ? "Shrink screenshot" : "Show screenshot"}
                        onClick={() => setExpanded((e) => !e)}
                      >
                        <img src={image.previewUrl} alt="" />
                      </button>
                    )}
                    <button
                      type="button"
                      className="capture-attachment-body"
                      aria-expanded={expanded}
                      onClick={() => setExpanded((e) => !e)}
                    >
                      <span className="capture-attachment-title">
                        {image ? "Screenshot" : `“${firstLine(text) || "Text"}”`}
                      </span>
                      <span className="capture-attachment-meta">
                        {image ? copied : `Text · ${copied.toLowerCase()}`}
                      </span>
                    </button>
                    {!unpackFirst && canUnpack && (
                      <Button kind="quiet" size="sm" disabled={busy} onClick={() => void unpack()}>
                        {unpacking ? "Unpacking…" : unpacked ? "Unpack again" : "Unpack"}
                      </Button>
                    )}
                    <IconButton label="Remove" disabled={busy} onClick={clearSource}>
                      ×
                    </IconButton>
                  </div>
                  {expanded &&
                    (image ? (
                      <img className="capture-preview" src={image.previewUrl} alt="Screenshot" />
                    ) : (
                      <TextArea
                        aria-label="Text to unpack"
                        rows={5}
                        value={text}
                        maxLength={20_000}
                        autoFocus
                        disabled={busy}
                        onChange={(e) => editText(e.target.value)}
                      />
                    ))}
                  {(!compact || context) && (
                    <TextInput
                      bare
                      className="capture-context"
                      aria-label="Context"
                      placeholder="Add context, e.g. this is for next week"
                      value={context}
                      maxLength={1000}
                      disabled={busy}
                      onChange={(e) => editContext(e.target.value)}
                    />
                  )}
                </section>
              )}

              <section className="capture-list">
                {(rows.length > 0 || unpacking) && (
                  <ul className="plain-list capture-items">
                    {rows.map((row) => (
                      <ItemRow
                        key={row.key}
                        row={row}
                        today={today}
                        onChange={(next) =>
                          setRows((current) => current.map((r) => (r.key === next.key ? next : r)))
                        }
                        onRemove={() => removeRow(row.key)}
                        onEnter={focusAddRow}
                      />
                    ))}
                    {unpacking &&
                      Array.from({ length: SKELETON_ROWS }, (_, i) => <SkeletonRow key={i} />)}
                  </ul>
                )}
                {canAddRow && (
                  <AddRow
                    ref={addRow}
                    aria-label="Add item"
                    placeholder="Add item"
                    value={draft}
                    maxLength={200}
                    disabled={busy}
                    autoFocus={!showSource}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !(e.ctrlKey || e.metaKey)) {
                        e.preventDefault();
                        addTyped();
                      }
                    }}
                  />
                )}
              </section>
              {notice && <p className="hint">{notice}</p>}
              {error && <ProblemLine problem={error} />}
            </div>
          </div>

          <footer className="capture-footer">
            {!showSource && offered && (
              <Button kind="quiet" size="sm" disabled={busy} onClick={useOffered}>
                {offered.copiedSecsAgo === null
                  ? "Load from clipboard"
                  : `Load from clipboard · ${ageLabel(offered.copiedSecsAgo)}`}
              </Button>
            )}
            <div className="capture-footer-actions">
              <Button kind="quiet" disabled={saved} onClick={close}>
                Discard
              </Button>
              {unpackFirst && !saved ? (
                <Button disabled={unpacking} onClick={() => void unpack()}>
                  {unpacking ? "Unpacking…" : "Unpack"}
                </Button>
              ) : (
                <Button
                  className={saved ? "is-done" : undefined}
                  disabled={saving || saved || unpacking || !ready}
                  onClick={() => void save()}
                >
                  {primaryLabel}
                </Button>
              )}
            </div>
          </footer>
        </>
      )}
    </div>
  );
}
