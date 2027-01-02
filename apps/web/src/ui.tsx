// Shared components (docs/design-system/components), styled in styles.css with token variables
// only. Screens use these with props; they never style raw buttons, inputs or checkboxes.
import type {
  PHONE_CATEGORIES as PHONE_CATEGORY_IDS,
  PhoneScreenTimeDay,
  ScreenTimeDay,
  Task,
} from "@cairn/shared";
import { copySecret, copyText } from "./desktop.ts";
import { fromMinutes, parseTime, showTime, toMinutes } from "./time-text.ts";
import { durationMs } from "./motion.tsx";
import { shortDate } from "./tasks.ts";
import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type DragEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";

const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

export type ButtonKind = "primary" | "secondary" | "quiet" | "night";

/**
 * Button: primary (the one accent action per surface), secondary (other real choices), quiet
 * (ways out), night (the 2am No). Sizes: md 36 px, sm 32 px, touch 44 px (popup choices).
 */
export function Button({
  kind = "primary",
  size = "md",
  type = "button",
  className,
  ...props
}: ComponentProps<"button"> & { kind?: ButtonKind; size?: "md" | "sm" | "touch" }) {
  return (
    <button type={type} className={cx("btn", `btn-${kind}`, `btn-${size}`, className)} {...props} />
  );
}

/** A square button with a glyph or icon and a required accessible name. */
export function IconButton({
  label,
  pressed,
  className,
  children,
  ...props
}: Omit<ComponentProps<"button">, "aria-label"> & { label: string; pressed?: boolean }) {
  return (
    <button
      type="button"
      className={cx("icon-btn", className)}
      aria-label={label}
      data-tip={label}
      aria-pressed={pressed}
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * Back to the previous page (Settings, History): a quiet button with a chevron, so it doesn't
 * compete with the page title or the page's own controls.
 */
export function BackButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="btn btn-quiet btn-md btn-back" onClick={onClick}>
      <ChevronLeftIcon />
      Back
    </button>
  );
}

/** Lucide "settings" (ISC license, lucide.dev), drawn in the current text color. */
export function GearIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

/**
 * A single-line text field. `bare`: no box until hovered or focused (an editable title). `chip`:
 * chip-sized, for editing a chip's value in place (capture's date and times). `touch`: as tall as
 * the buttons on a page with few things on it (setup).
 */
export function TextInput({
  className,
  bare,
  chip,
  touch,
  ...props
}: ComponentProps<"input"> & { bare?: boolean; chip?: boolean; touch?: boolean }) {
  return (
    <input
      className={cx(
        "text-input",
        bare && "text-input-bare",
        chip && "text-input-chip",
        touch && "text-input-touch",
        className,
      )}
      {...props}
    />
  );
}

/** Lucide "circle-plus" (ISC license, lucide.dev), drawn in the current text color. */
/** Lucide "plus": a bare +, for adding in place (the Glance backlog). */
export function AddIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12h14" />
      <path d="M12 5v14" />
    </svg>
  );
}

export function PlusIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" />
      <path d="M8 12h8" />
      <path d="M12 8v8" />
    </svg>
  );
}

const stroke = {
  className: "icon",
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: "1.75",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  "aria-hidden": true,
} as const;

/** Lucide "external-link" (ISC license, lucide.dev): opens a page outside Cairn. */
export function ExternalLinkIcon() {
  return (
    <svg {...stroke}>
      <path d="M15 3h6v6" />
      <path d="M10 14 21 3" />
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </svg>
  );
}

/** Lucide "calendar" (ISC license, lucide.dev): an event. */
export function CalendarIcon() {
  return (
    <svg {...stroke}>
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4" />
      <path d="M8 2v4" />
      <path d="M3 10h18" />
    </svg>
  );
}

/** Lucide "triangle-alert" (ISC license, lucide.dev): Google's warning, in a picture of it. */
export function WarningIcon() {
  return (
    <svg {...stroke}>
      <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" />
      <path d="M12 9v4" />
      <path d="M12 17h.01" />
    </svg>
  );
}

/** Lucide "clock" (ISC license, lucide.dev): Settings' day and check-ins. */
export function ClockIcon() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </svg>
  );
}

/** Lucide "square-check" (ISC license, lucide.dev): Settings' basics. */
export function CheckSquareIcon() {
  return (
    <svg {...stroke}>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="m8 12 3 3 5-6" />
    </svg>
  );
}

/** Lucide "coffee" (ISC license, lucide.dev): Settings' breaks. */
export function CoffeeIcon() {
  return (
    <svg {...stroke}>
      <path d="M10 2v2" />
      <path d="M14 2v2" />
      <path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1" />
      <path d="M6 2v2" />
    </svg>
  );
}

/** Lucide "gamepad-2" (ISC license, lucide.dev): Settings' games. */
export function GamepadIcon() {
  return (
    <svg {...stroke}>
      <path d="M6 11h4" />
      <path d="M8 9v4" />
      <path d="M15 12h.01" />
      <path d="M18 10h.01" />
      <path d="M17.32 5H6.68a4 4 0 0 0-3.978 3.59c-.006.052-.01.101-.017.152C2.604 9.416 2 14.456 2 16a3 3 0 0 0 3 3c1 0 1.5-.5 2-1l1.414-1.414A2 2 0 0 1 9.828 16h4.344a2 2 0 0 1 1.414.586L17 18c.5.5 1 1 2 1a3 3 0 0 0 3-3c0-1.545-.604-6.584-.685-7.258-.007-.05-.011-.1-.017-.151A4 4 0 0 0 17.32 5z" />
    </svg>
  );
}

/** Lucide "monitor" (ISC license, lucide.dev): a PC. */
export function MonitorIcon() {
  return (
    <svg {...stroke}>
      <rect x="2" y="3" width="20" height="14" rx="2" />
      <path d="M8 21h8" />
      <path d="M12 17v4" />
    </svg>
  );
}

/** Lucide "monitor-smartphone" (ISC license, lucide.dev): the paired devices. */
export function DevicesIcon() {
  return (
    <svg {...stroke}>
      <path d="M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8" />
      <path d="M10 19v-4" />
      <path d="M7 19h5" />
      <rect x="16" y="12" width="6" height="10" rx="2" />
    </svg>
  );
}

/** Lucide "server" (ISC license, lucide.dev). */
export function ServerIcon() {
  return (
    <svg {...stroke}>
      <rect x="2" y="2" width="20" height="8" rx="2" />
      <rect x="2" y="14" width="20" height="8" rx="2" />
      <path d="M6 6h.01" />
      <path d="M6 18h.01" />
    </svg>
  );
}

/** Lucide "wifi-off" (ISC license, lucide.dev): the server can't be reached. */
export function WifiOffIcon() {
  return (
    <svg {...stroke}>
      <path d="M12 20h.01" />
      <path d="M8.5 16.43a5 5 0 0 1 7 0" />
      <path d="M5 12.86a10 10 0 0 1 5.17-2.69" />
      <path d="M19 12.86a10 10 0 0 0-2-1.52" />
      <path d="M2 8.82a15 15 0 0 1 4.18-2.64" />
      <path d="M22 8.82a15 15 0 0 0-11.29-3.76" />
      <path d="m2 2 20 20" />
    </svg>
  );
}

/** Lucide "shield" (ISC license, lucide.dev): nothing leaves the server. */
export function ShieldIcon() {
  return (
    <svg {...stroke}>
      <path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" />
    </svg>
  );
}

/** Lucide "circle" (ISC license, lucide.dev): a task, like the round task checkbox. */
export function CircleIcon() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="9" />
    </svg>
  );
}

/** Lucide "sticky-note" (ISC license, lucide.dev): a note. */
export function NoteIcon() {
  return (
    <svg {...stroke}>
      <path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z" />
      <path d="M15 3v4a2 2 0 0 0 2 2h4" />
    </svg>
  );
}

/** The event a popover sends when it needs the window to be at least this tall (px). */
export const POPOVER_ROOM = "cairn:popover-room";

const askRoom = (height: number) =>
  window.dispatchEvent(new CustomEvent<number>(POPOVER_ROOM, { detail: height }));

/** Under the anchor, or above it if only that fits; if neither, under it, asking for room. */
function place(anchor: HTMLElement, panel: HTMLElement, alignEnd = false) {
  const gap = 4;
  const margin = 8;
  const r = anchor.getBoundingClientRect();
  const below = r.bottom + gap;
  const above = r.top - gap - panel.offsetHeight;
  const fitsBelow = below + panel.offsetHeight <= window.innerHeight - margin;
  const fitsAbove = above >= margin;
  const wanted = alignEnd ? r.right - panel.offsetWidth : r.left;
  const left = Math.max(margin, Math.min(wanted, window.innerWidth - margin - panel.offsetWidth));
  panel.style.left = `${left}px`;
  panel.style.top = `${!fitsBelow && fitsAbove ? above : below}px`;
  if (!fitsBelow && !fitsAbove) askRoom(Math.ceil(below + panel.offsetHeight + margin));
}

/**
 * Beside the anchor, to its right or else its left, top edges level and kept in the window: a
 * panel about the thing it's next to (an event's editor), which mustn't cover its neighbors.
 */
function placeBeside(anchor: HTMLElement, panel: HTMLElement) {
  const gap = 8;
  const margin = 8;
  const r = anchor.getBoundingClientRect();
  const right = r.right + gap;
  const fitsRight = right + panel.offsetWidth <= window.innerWidth - margin;
  const left = fitsRight ? right : Math.max(margin, r.left - gap - panel.offsetWidth);
  const top = Math.max(margin, Math.min(r.top, window.innerHeight - margin - panel.offsetHeight));
  panel.style.left = `${left}px`;
  panel.style.top = `${top}px`;
  if (panel.offsetHeight + 2 * margin > window.innerHeight) {
    askRoom(Math.ceil(panel.offsetHeight + 2 * margin));
  }
}

/**
 * A panel anchored to a button: a popover in the top layer (nothing clips it), placed under the
 * button or above it, light-dismissed by a click outside. Esc closes it without reaching the
 * window. When it can't fit, it asks its window for room (POPOVER_ROOM). `onOpen` gets the panel
 * (to focus something); `onClose` runs however it closed.
 */
export function usePopover<A extends HTMLElement = HTMLButtonElement>({
  onOpen,
  onClose,
  closeOnEnter = false,
  matchWidth = false,
  beside = false,
  alignEnd = false,
}: {
  onOpen?: (panel: HTMLElement) => void;
  onClose?: () => void;
  /** Enter closes it (a panel of fields, where Enter means done). */
  closeOnEnter?: boolean;
  /** At least as wide as its anchor (a list under a field). */
  matchWidth?: boolean;
  /** Beside the anchor rather than under it (placeBeside). */
  beside?: boolean;
  /** Under the anchor with their right edges level (a panel wider than a button at a row's end). */
  alignEnd?: boolean;
} = {}) {
  const anchor = useRef<A>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  /**
   * Pressing the anchor while open closes the panel (light dismiss) before the click, which
   * would then reopen it: remember it was open at press time.
   */
  const openAtPress = useRef(false);

  const show = () => {
    const p = panel.current;
    if (p && !p.matches(":popover-open")) p.showPopover();
  };

  // Placed and focused once its content has rendered for the open state (the panel stays
  // invisible until then, so it never shows in the wrong place).
  const opened = useEffectEvent((p: HTMLElement) => onOpen?.(p));
  useLayoutEffect(() => {
    const a = anchor.current;
    const p = panel.current;
    if (!open || !a || !p) return;
    if (matchWidth) p.style.minWidth = `${a.offsetWidth}px`;
    const placeIt = beside
      ? placeBeside
      : (at: HTMLElement, el: HTMLElement) => place(at, el, alignEnd);
    placeIt(a, p);
    p.dataset.placed = "";
    opened(p);
    // Content that arrives later (a list read when it opens) can outgrow the spot: place again.
    const observer = new ResizeObserver(() => placeIt(a, p));
    observer.observe(p);
    return () => observer.disconnect();
  }, [open, matchWidth, beside, alignEnd]);
  /** Closes it; `refocus` false leaves focus where it went (the anchor is losing it). */
  const close = (refocus = true) => {
    if (panel.current?.matches(":popover-open")) panel.current.hidePopover();
    if (refocus) anchor.current?.focus();
  };
  const toggle = () => {
    if (openAtPress.current) {
      openAtPress.current = false;
      close();
    } else show();
  };

  return {
    open,
    show,
    close,
    toggle,
    anchorProps: {
      ref: anchor,
      "aria-expanded": open,
      onPointerDown: () => {
        openAtPress.current = panel.current?.matches(":popover-open") ?? false;
      },
    },
    panelProps: {
      ref: panel,
      popover: "auto" as const,
      onToggle: (e: React.ToggleEvent<HTMLDivElement>) => {
        // React passes up a nested popover's toggle (a time list in a form): not this panel's.
        if (e.target !== e.currentTarget) return;
        const isOpen = e.newState === "open";
        setOpen(isOpen);
        if (!isOpen) {
          delete e.currentTarget.dataset.placed;
          askRoom(0);
          onClose?.();
        }
      },
      onKeyDown: (e: React.KeyboardEvent) => {
        // Esc closes the panel, not the window it's in.
        if (e.key === "Escape" || (closeOnEnter && e.key === "Enter")) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      },
    },
  };
}

/** Moves focus to the next (1) or previous (-1) button in a menu, wrapping around. */
function moveFocus(panel: HTMLElement, step: number) {
  const items = Array.from(panel.querySelectorAll<HTMLButtonElement>("button"));
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  items[(at + step + items.length) % items.length]?.focus();
}

export type IconOption<T extends string> = { value: T; label: string; icon: ReactNode };

/**
 * A choice shown as its current value's icon (capture's item type). Clicking opens a small menu of
 * the options with their icons. Arrow keys move, Enter picks, Esc or a click outside closes.
 */
export function IconMenu<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: IconOption<T>[];
  onChange: (value: T) => void;
  className?: string;
}) {
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
  });
  const current = options.find((o) => o.value === value);
  const pick = (next: T) => {
    if (next !== value) onChange(next);
    pop.close();
  };

  return (
    <span className={cx("icon-menu", className)}>
      <button
        {...pop.anchorProps}
        type="button"
        className="icon-menu-button"
        aria-label={`${label}: ${current?.label ?? value}`}
        data-tip={label}
        aria-haspopup="listbox"
        onClick={pop.toggle}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.show();
          }
        }}
      >
        {current?.icon}
      </button>
      <div
        {...pop.panelProps}
        role="listbox"
        aria-label={label}
        className="menu"
        onKeyDown={(e) => {
          pop.panelProps.onKeyDown(e);
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            moveFocus(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Tab") {
            pop.close();
          }
        }}
      >
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="option"
            aria-selected={o.value === value}
            className="menu-option"
            onClick={() => pick(o.value)}
          >
            {o.icon}
            <span className="menu-option-label">{o.label}</span>
            {o.value === value && <CheckIcon />}
          </button>
        ))}
      </div>
    </span>
  );
}

export type MenuAction = {
  label: string;
  icon: ReactNode;
  onSelect: () => void;
};

/**
 * A row's less-used actions behind a ⋯ button: a small menu of commands with their icons. Arrow keys
 * move, Enter runs one, Esc or a click outside closes.
 */
export function ActionMenu({
  label,
  actions,
  className,
}: {
  label: string;
  actions: MenuAction[];
  className?: string;
}) {
  const pop = usePopover({
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>("button")?.focus(),
  });
  return (
    <span className={cx("icon-menu", className)}>
      <button
        {...pop.anchorProps}
        type="button"
        className="icon-btn"
        aria-label={label}
        data-tip={label}
        aria-haspopup="menu"
        onClick={pop.toggle}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.show();
          }
        }}
      >
        <MoreIcon />
      </button>
      <div
        {...pop.panelProps}
        role="menu"
        aria-label={label}
        className="menu"
        onKeyDown={(e) => {
          pop.panelProps.onKeyDown(e);
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            moveFocus(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Tab") {
            pop.close();
          }
        }}
      >
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            role="menuitem"
            className="menu-option"
            onClick={() => {
              pop.close();
              a.onSelect();
            }}
          >
            {a.icon}
            <span className="menu-option-label">{a.label}</span>
          </button>
        ))}
      </div>
    </span>
  );
}

/** Lucide "ellipsis" (ISC license, lucide.dev): more actions. */
export function MoreIcon() {
  return (
    <svg {...stroke}>
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
      <circle cx="5" cy="12" r="1" />
    </svg>
  );
}

/** Lucide "list" (ISC license, lucide.dev): key points. */
export function ListIcon() {
  return (
    <svg {...stroke}>
      <path d="M3 5h.01" />
      <path d="M3 12h.01" />
      <path d="M3 19h.01" />
      <path d="M8 5h13" />
      <path d="M8 12h13" />
      <path d="M8 19h13" />
    </svg>
  );
}

/** Lucide "list-plus" (ISC license, lucide.dev): pick a task (add it to the day's picks). */
export function ListPlusIcon() {
  return (
    <svg {...stroke}>
      <path d="M11 12H3" />
      <path d="M16 6H3" />
      <path d="M16 18H3" />
      <path d="M18 9v6" />
      <path d="M21 12h-6" />
    </svg>
  );
}

/** Lucide "pin-off" (ISC license, lucide.dev): unpin a task. */
export function PinOffIcon() {
  return (
    <svg {...stroke}>
      <path d="M12 17v5" />
      <path d="M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89" />
      <path d="m2 2 20 20" />
      <path d="M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11" />
    </svg>
  );
}

/** Lucide "chevron-down" (ISC license, lucide.dev): a section that folds. */
export function ChevronIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** Lucide "chevron-right" (ISC license, lucide.dev): a row that opens a page. */
export function ChevronRightIcon() {
  return (
    <svg {...stroke}>
      <path d="m9 18 6-6-6-6" />
    </svg>
  );
}

/** Lucide "chevron-left" (ISC license, lucide.dev): back. */
export function ChevronLeftIcon() {
  return (
    <svg {...stroke}>
      <path d="m15 18-6-6 6-6" />
    </svg>
  );
}

/** Lucide "grip-vertical" (ISC license, lucide.dev): a row that can be dragged to reorder. */
export function GripIcon() {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="9" cy="12" r="1" />
      <circle cx="9" cy="5" r="1" />
      <circle cx="9" cy="19" r="1" />
      <circle cx="15" cy="12" r="1" />
      <circle cx="15" cy="5" r="1" />
      <circle cx="15" cy="19" r="1" />
    </svg>
  );
}

/** Lucide "pin" (ISC license, lucide.dev): keep a window on top; pin a task. */
export function PinIcon() {
  return (
    <svg {...stroke}>
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" />
    </svg>
  );
}

/** Lucide "flag" (ISC license, lucide.dev): move a task to Goals. */
export function FlagIcon() {
  return (
    <svg {...stroke}>
      <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" />
      <line x1="4" x2="4" y1="22" y2="15" />
    </svg>
  );
}

/** Lucide "app-window" (ISC license, lucide.dev): open the main window. */
export function AppWindowIcon() {
  return (
    <svg {...stroke}>
      <rect x="2" y="4" width="20" height="16" rx="2" />
      <path d="M10 4v4" />
      <path d="M2 8h20" />
      <path d="M6 4v4" />
    </svg>
  );
}

/** Lucide "picture-in-picture-2" (ISC license, lucide.dev): Glance's small window. */
export function GlanceIcon() {
  return (
    <svg {...stroke}>
      <path d="M21 9V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v10c0 1.1.9 2 2 2h4" />
      <rect width="10" height="7" x="12" y="13" rx="2" />
    </svg>
  );
}

/** Lucide "x" (ISC license, lucide.dev): hide a window. */
export function XIcon() {
  return (
    <svg {...stroke}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </svg>
  );
}

/** Lucide "undo-2" (ISC license, lucide.dev): unpick, sending a task back to the backlog. */
export function UndoIcon() {
  return (
    <svg {...stroke}>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" />
    </svg>
  );
}

/** Lucide "mic" (ISC license, lucide.dev): record a voice note. */
export function MicIcon() {
  return (
    <svg {...stroke}>
      <path d="M12 19v3" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <rect x="9" y="2" width="6" height="13" rx="3" />
    </svg>
  );
}

/** Lucide "square-pen" (ISC license, lucide.dev): write a journal entry. */
export function PenIcon() {
  return (
    <svg {...stroke}>
      <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z" />
    </svg>
  );
}

/** Lucide "trash-2" (ISC license, lucide.dev): delete. */
export function TrashIcon() {
  return (
    <svg {...stroke}>
      <path d="M3 6h18" />
      <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
      <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
    </svg>
  );
}

/** Lucide "play" (ISC license, lucide.dev). */
export function PlayIcon() {
  return (
    <svg {...stroke}>
      <path d="M6 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L7.5 3.64A1 1 0 0 0 6 4.5z" />
    </svg>
  );
}

/** Lucide "pause" (ISC license, lucide.dev). */
export function PauseIcon() {
  return (
    <svg {...stroke}>
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

/** Lucide "history" (ISC license, lucide.dev): the History page. */
export function HistoryIcon() {
  return (
    <svg {...stroke}>
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M12 7v5l4 2" />
    </svg>
  );
}

/** How far something that takes minutes is. `text` says it for screen readers: "310 of 750 MB". */
export function ProgressBar({
  label,
  value,
  max,
  text,
}: {
  label: string;
  value: number;
  max: number;
  text: string;
}) {
  return (
    <div
      className="progress"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={text}
    >
      <span style={{ width: `${(100 * value) / max}%` }} />
    </div>
  );
}

/**
 * Notice: something is wrong right now. A filled bar with an icon, so it doesn't depend on its
 * color, that stays for as long as it's true.
 */
export function Notice({
  icon,
  title,
  detail,
}: {
  icon: ReactNode;
  title: string;
  detail?: string;
}) {
  return (
    <div className="notice appear" role="alert">
      {icon}
      <span>
        <strong>{title}</strong>
        {detail && <span className="notice-detail">{detail}</span>}
      </span>
    </div>
  );
}

/** The server can't be reached. `tasks`: there are some on screen, and changes to them get lost. */
export function AwayNotice({ tasks }: { tasks: boolean }) {
  return (
    <Notice
      icon={<WifiOffIcon />}
      title="Can't reach Cairn"
      detail={tasks ? "Task changes aren't saved" : undefined}
    />
  );
}

/**
 * Toast: a short line at the bottom of the window with one way back (Undo), for results that
 * leave the screen. It appears and fades out on its own (motion patterns 2 and 3). With `onClose`
 * it's a problem: it has a warning icon, and stays until it's closed.
 */
export function Toast({
  message,
  action,
  onAction,
  onClose,
  leaving = false,
}: {
  message: string;
  action?: string;
  onAction?: () => void;
  onClose?: () => void;
  leaving?: boolean;
}) {
  return (
    <div
      className={cx("toast", "appear", onClose && "is-problem", leaving && "is-leaving")}
      role={onClose ? "alert" : "status"}
    >
      {onClose && <WarningIcon />}
      <span>{message}</span>
      {onClose && (
        <IconButton label="Close" onClick={onClose}>
          <XIcon />
        </IconButton>
      )}
      {action && onAction && (
        <Button kind="quiet" size="sm" onClick={onAction}>
          {action}
        </Button>
      )}
    </div>
  );
}

/** "Not saved: Buy stamps and 1 more". `names`: what wasn't saved, the latest last. */
export const unsavedText = (names: string[]): string =>
  `Not saved: ${names.at(-1) ?? ""}${names.length > 1 ? ` and ${names.length - 1} more` : ""}`;

type ToastState = {
  key: number;
  message: string;
  action?: string;
  onAction?: () => void;
  problem?: boolean;
};

const TOAST_MS = 6000;

/**
 * One toast at a time: `show` replaces the current one. It fades out after 6 s, or right after its
 * action is used. Render `toast` once near the end of the screen.
 *
 * `notSaved` names a change that failed. It stays until it's closed, or until `saved` has been
 * called for everything it's about.
 */
export function useToast() {
  const [state, setState] = useState<ToastState | null>(null);
  const [leaving, setLeaving] = useState(false);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  /** What wasn't saved, the latest last. */
  const unsaved = useRef<string[]>([]);
  /** Whether the toast on screen is the one about that. */
  const isProblem = useRef(false);

  const clear = () => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
  };
  const put = (next: Omit<ToastState, "key">) => {
    clear();
    setLeaving(false);
    isProblem.current = next.problem ?? false;
    setState({ key: Date.now(), ...next });
  };
  const putUnsaved = () => {
    put({ message: unsavedText(unsaved.current), problem: true });
  };
  /** One that was shown in between gives way to what still isn't saved. */
  const gone = () => (unsaved.current.length > 0 ? putUnsaved() : setState(null));
  const hide = () => {
    clear();
    setLeaving(true);
    timers.current.push(setTimeout(gone, durationMs("fast")));
  };
  const show = (message: string, action?: string, onAction?: () => void) => {
    put({ message, action, onAction });
    timers.current.push(setTimeout(hide, TOAST_MS));
  };
  const notSaved = (what: string) => {
    unsaved.current = [...unsaved.current.filter((w) => w !== what), what];
    putUnsaved();
  };
  const saved = (what: string) => {
    if (!unsaved.current.includes(what)) return;
    unsaved.current = unsaved.current.filter((w) => w !== what);
    // Another one is up, such as "Deleted" with its Undo: that stays its time.
    if (!isProblem.current) return;
    if (unsaved.current.length > 0) putUnsaved();
    else hide();
  };
  useEffect(() => {
    const pending = timers;
    return () => {
      for (const t of pending.current) clearTimeout(t);
    };
  }, []);

  const toast = state && (
    <Toast
      key={state.key}
      message={state.message}
      action={state.action}
      leaving={leaving}
      onClose={
        state.problem
          ? () => {
              unsaved.current = [];
              hide();
            }
          : undefined
      }
      onAction={
        state.onAction &&
        (() => {
          state.onAction?.();
          hide();
        })
      }
    />
  );
  return { toast, show, notSaved, saved };
}

/** Lucide "repeat" (ISC license, lucide.dev). */
export function RepeatIcon() {
  return (
    <svg {...stroke}>
      <path d="m17 2 4 4-4 4" />
      <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
      <path d="m7 22-4-4 4-4" />
      <path d="M21 13v1a4 4 0 0 1-4 4H3" />
    </svg>
  );
}

/** Lucide "skip-forward" (ISC license, lucide.dev). */
export function SkipIcon() {
  return (
    <svg {...stroke}>
      <path d="M5 4l10 8-10 8Z" />
      <path d="M19 5v14" />
    </svg>
  );
}

/** Marks a repeating task; on a finished one, with the day of the next (`next`, "Dec 20"). */
export function RepeatMark({ next }: { next?: string }) {
  return (
    <span
      className="repeat-mark"
      role="img"
      aria-label={next ? `Repeats, next ${next}` : "Repeats"}
    >
      <RepeatIcon />
      {next}
    </span>
  );
}

/** Lucide "check" (ISC license, lucide.dev). */
export function CheckIcon() {
  return (
    <svg {...stroke}>
      <path d="M20 6 9 17l-5-5" />
    </svg>
  );
}

/**
 * A value shown as plain text that opens its picker when clicked (capture's day and time).
 * `muted`: unset ("No date"). `unsure`: a guess to check, in the attention color.
 */
export function ValueButton({
  label,
  muted,
  unsure,
  className,
  ...props
}: Omit<ComponentProps<"button">, "children"> & {
  label: string;
  muted?: boolean;
  unsure?: boolean;
}) {
  return (
    <button
      type="button"
      className={cx("value-btn", muted && "is-muted", unsure && "is-unsure", className)}
      data-tip={unsure ? "Guessed. Check it." : undefined}
      {...props}
    >
      {label}
    </button>
  );
}

/**
 * The last row of a list you add to by typing, as on a phone: a ⊕ and a field. Enter adds what was
 * typed (the screen does it in `onKeyDown`) and the field stays focused for the next one.
 */
export function AddRow({
  className,
  ...props
}: Omit<ComponentProps<"input">, "type"> & { "aria-label": string }) {
  return (
    <label className={cx("add-row", className)}>
      <PlusIcon />
      <input type="text" className="add-row-input" {...props} />
    </label>
  );
}

/** A multi-line text input; looks like TextInput. */
export function TextArea({ className, ...props }: ComponentProps<"textarea">) {
  return <textarea className={cx("text-input", "text-area", className)} {...props} />;
}

/** A labelled field: the label above its control. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

/** A checkbox. With `label` it's a labelled row; without, `aria-label` names it. */
export function Checkbox({
  checked,
  onChange,
  label,
  ariaLabel,
  disabled,
  shape = "square",
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  ariaLabel?: string;
  disabled?: boolean;
  /** round: the quieter circle used for ticking tasks off. square: settings and lists. */
  shape?: "square" | "round";
}) {
  const box = (
    <input
      type="checkbox"
      className={shape === "round" ? "checkbox checkbox-round" : "checkbox"}
      checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
  if (label === undefined) return box;
  return (
    <label className="check">
      {box}
      {label}
    </label>
  );
}

/**
 * On or off, saved as it's switched. On, the knob is at the right and the track is filled; off,
 * it's at the left of an empty one, so the color isn't needed to tell. `label` (with `detail`
 * under it) stands at its right; without, `ariaLabel` names it, and `id` is for a label elsewhere.
 */
export function Switch({
  id,
  checked,
  onChange,
  label,
  detail,
  ariaLabel,
  disabled,
}: {
  id?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  detail?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  const detailId = useId();
  const button = (
    <button
      id={id}
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label ?? ariaLabel}
      aria-describedby={detail && detailId}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-track">
        <span className="switch-knob" />
      </span>
    </button>
  );
  if (label === undefined) return button;
  return (
    <label className="switch-row">
      {button}
      <span>
        <span className="switch-label">{label}</span>
        {detail && (
          <span id={detailId} className="switch-detail">
            {detail}
          </span>
        )}
      </span>
    </label>
  );
}

/**
 * One answer on a page of its own: what it is at the left (with `detail` under it), and its value
 * at the right, a TimeInput or SearchSelect with `look="row"` and this `id`. A click anywhere on
 * the row opens it.
 */
export function PickRow({
  id,
  label,
  detail,
  children,
}: {
  id: string;
  label: string;
  detail?: string;
  children: ReactNode;
}) {
  return (
    <div className="pick-row">
      <label htmlFor={id} className="pick-row-label">
        {label}
        {detail && <span className="pick-row-detail">{detail}</span>}
      </label>
      {children}
    </div>
  );
}

/** Rows in one box, with a line between them. */
export function RowList({ children }: { children: ReactNode }) {
  return <ul className="plain-list row-list">{children}</ul>;
}

/**
 * A row of a RowList: its name, with `detail` under it, and its controls at the right. `below` takes
 * the full width.
 */
export function ListRow({
  label,
  detail,
  below,
  roomy = false,
  children,
}: {
  label: string;
  detail?: string;
  below?: ReactNode;
  /** More room above and below, for rows of different heights. */
  roomy?: boolean;
  children?: ReactNode;
}) {
  return (
    <li className={cx("list-row", roomy && "is-roomy")}>
      <div className="list-row-main">
        <span className="list-row-label">
          {label}
          {detail && <span className="hint">{detail}</span>}
        </span>
        {children}
      </div>
      {below}
    </li>
  );
}

/** How long a CopyButton says what came of it. */
const COPIED_MS = 2000;

/**
 * Copies `text`, and says so for a moment. `secret`: it stays out of Windows' clipboard history and
 * the person's other devices, as a recovery key does.
 */
export function CopyButton({
  text,
  secret = false,
  size,
  ariaLabel,
}: {
  text: string;
  secret?: boolean;
  size?: "md" | "touch";
  /** Where there are several: what it copies. */
  ariaLabel?: string;
}) {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), COPIED_MS);
    return () => clearTimeout(timer);
  }, [said]);
  const copy = () =>
    (secret ? copySecret : copyText)(text).then(
      () => setSaid("Copied"),
      () => setSaid("Couldn't copy"),
    );
  return (
    <Button
      kind="secondary"
      size={size}
      className="copy-btn"
      aria-label={said ? undefined : ariaLabel}
      aria-live="polite"
      onClick={() => void copy()}
    >
      {said ?? "Copy"}
    </Button>
  );
}

/** A command to run on another machine, with its Copy. */
export const Command = ({ text, size }: { text: string; size: "md" | "touch" }) => (
  <div className="phone-step-row phone-command">
    <code>{text}</code>
    <CopyButton text={text} size={size} />
  </div>
);

/** A section's title that folds it: the overline and a chevron. Pair it with Collapse. */
export function FoldTitle({
  open,
  onToggle,
  children,
}: {
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="fold-head"
      aria-expanded={open}
      onClick={() => onToggle(!open)}
    >
      <span className="overline">{children}</span>
      <ChevronIcon />
    </button>
  );
}

/** A section heading in the overline style. */
export function SectionTitle({ children }: { children: ReactNode }) {
  return <h3 className="overline">{children}</h3>;
}

export type SideNavItem<T extends string> = { id: T; name: string; icon: ReactNode };

/**
 * A page's own list of parts at its left (Settings' pages), in groups with a gap between them: one
 * part is shown at a time, the current one marked.
 */
export function SideNav<T extends string>({
  label,
  groups,
  current,
  onSelect,
}: {
  label: string;
  groups: readonly (readonly SideNavItem<T>[])[];
  current: T;
  onSelect: (id: T) => void;
}) {
  return (
    <nav className="side-nav" aria-label={label}>
      {groups.map((items) => (
        <div key={items[0]?.id} className="side-nav-group">
          {items.map(({ id, name, icon }) => (
            <button
              key={id}
              type="button"
              className="side-nav-item"
              aria-current={id === current ? "page" : undefined}
              onClick={() => onSelect(id)}
            >
              {icon}
              {name}
            </button>
          ))}
        </div>
      ))}
    </nav>
  );
}

/**
 * TaskRow: a checkbox, the title, an optional note and a trailing slot (tools that show on hover
 * and keyboard focus). `variant`: card (picks), row (backlog), compact (calendar).
 */
export function TaskRow({
  task,
  onDone,
  variant = "row",
  emphasis = false,
  note,
  tools,
  children,
  draggable = false,
  onDragStart,
  dataIndex,
  onEdit,
  onMove,
  className,
  pinned = false,
  repeatMark = true,
  end,
}: {
  task: Task;
  /** Marks a pinned task with an accent bar: backlog and Goals rows, which pinning sorts (SPEC 4.2a). */
  pinned?: boolean;
  /** False where the row shows that it repeats some other way, or needn't. */
  repeatMark?: boolean;
  /** At the row's right edge, after the tools' room (a repeating task's day). */
  end?: ReactNode;
  /** Extra classes on the row, e.g. useLeaving's. */
  className?: string;
  onDone: (task: Task, done: boolean) => void;
  /** Makes the title and note editable in place: click them, Enter or clicking away saves. */
  onEdit?: (task: Task, title: string, description: string | null) => void;
  variant?: "card" | "row" | "compact";
  /** The first open pick: an accent border. */
  emphasis?: boolean;
  /** Extra caption lines under the title (the user's note is shown automatically). */
  note?: ReactNode;
  tools?: ReactNode;
  /** Nested content under the row, such as first steps. */
  children?: ReactNode;
  draggable?: boolean;
  onDragStart?: (e: DragEvent) => void;
  dataIndex?: number;
  /** Reorders with Alt+Up / Alt+Down while focus is in the row (the keyboard's drag). */
  onMove?: (by: -1 | 1) => void;
}) {
  const [editing, setEditing] = useState(false);
  // A finished task only needs its checkbox, to undo.
  const editable = onEdit !== undefined && task.status !== "done";
  const text = (
    <>
      <span className="task-title">
        {pinned && task.starred && <span className="sr-only">Pinned: </span>}
        {task.title}
      </span>
      {variant !== "compact" && task.description && (
        <span className="task-note">{task.description}</span>
      )}
      {note && <span className="task-note">{note}</span>}
    </>
  );
  return (
    <li
      className={cx(
        "task",
        `task-${variant}`,
        task.status === "done" && "is-done",
        emphasis && "is-emphasis",
        pinned && task.starred && "is-pinned",
        editing && "is-editing",
        className,
      )}
      draggable={draggable && !editing}
      onDragStart={onDragStart}
      onKeyDown={
        onMove && !editing
          ? (e) => {
              if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
              e.preventDefault();
              onMove(e.key === "ArrowUp" ? -1 : 1);
            }
          : undefined
      }
      data-index={dataIndex}
    >
      <div className="task-line">
        <Checkbox
          checked={task.status === "done"}
          onChange={(done) => onDone(task, done)}
          shape="round"
          ariaLabel={`Done: ${task.title}`}
        />
        {editing && onEdit ? (
          <TaskEditor
            task={task}
            onSave={(title, description) => {
              setEditing(false);
              if (title !== task.title || description !== task.description) {
                onEdit(task, title, description);
              }
            }}
            onCancel={() => setEditing(false)}
          />
        ) : editable ? (
          // Only the text itself opens the editor; the rest of the row is free for dragging.
          <span className="task-text">
            <button
              type="button"
              className="task-text-button"
              aria-label={`Edit: ${task.title}`}
              onClick={() => setEditing(true)}
            >
              {text}
            </button>
          </span>
        ) : (
          <span className="task-text">{text}</span>
        )}
        {repeatMark && task.repeat && !editing && (
          <RepeatMark
            next={task.status === "done" && task.next_date ? shortDate(task.next_date) : undefined}
          />
        )}
        {/* A finished task only needs its checkbox, to undo. */}
        {tools && task.status !== "done" && !editing && <span className="task-tools">{tools}</span>}
        {end && !editing && <span className="task-end">{end}</span>}
      </div>
      {children}
    </li>
  );
}

/** TaskRow's edit mode: the title and the note as fields. Enter or focus leaving the pair saves,
 * Esc cancels; an emptied title keeps the old one. */
function TaskEditor({
  task,
  onSave,
  onCancel,
}: {
  task: Task;
  onSave: (title: string, description: string | null) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(task.title);
  const [description, setDescription] = useState(task.description ?? "");
  const save = () => onSave(title.trim() || task.title, description.trim() || null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      save();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget)) save();
  };
  return (
    <div className="task-text task-editor" onBlur={onBlur}>
      <TextInput
        className="task-edit-title"
        value={title}
        maxLength={200}
        aria-label="Title"
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by a click on the title
        autoFocus
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <TextInput
        className="task-edit-note"
        value={description}
        maxLength={4000}
        placeholder="Add a note"
        aria-label="Note"
        onChange={(e) => setDescription(e.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  );
}

/** Moods and energy as words, 1 to 5 (owner's call, 2026-12-14: words, not numbers). */
export const MOOD_WORDS = ["Awful", "Bad", "Meh", "Good", "Great"] as const;
export const ENERGY_WORDS = ["Drained", "Low", "Okay", "Good", "High"] as const;
const nearestLevel = (level: number) => Math.min(5, Math.max(1, Math.round(level)));
/** The word for a mood or energy level; an average takes the nearest. */
export const levelWord = (words: readonly string[], level: number) =>
  words[nearestLevel(level) - 1] ?? "";

const MOUTHS = [
  "M9.6 24c1.9-5.4 10.9-5.4 12.8 0",
  "M10.2 22.6c2.7-3 8.9-3 11.6 0",
  "M10.8 21h10.4",
  "M10.2 19.8c2.7 3 8.9 3 11.6 0",
  "M9.6 18.6h12.8c-.5 3.6-3 5.7-6.4 5.7s-5.9-2.1-6.4-5.7z",
];

/**
 * A mood's face (MoodPicker), inside an svg with a viewBox of 32: a filled circle, gray or in the
 * mood's color (`data-mood` on what's around it). A small one has thicker lines.
 */
export function FaceShape({ mood, small = false }: { mood: number; small?: boolean }) {
  return (
    <g
      fill="currentColor"
      stroke="currentColor"
      strokeWidth={small ? 2.6 : 2.2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle className="face-circle" cx="16" cy="16" r="16" />
      {mood === 1 ? (
        <path d="M9 14.3l3.8-2M23 14.3l-3.8-2" />
      ) : (
        <>
          <circle cx="10.9" cy="13" r="1.75" stroke="none" />
          <circle cx="21.1" cy="13" r="1.75" stroke="none" />
        </>
      )}
      <path d={MOUTHS[mood - 1]} fill={mood === 5 ? undefined : "none"} />
    </g>
  );
}

/**
 * A face where a mood is only shown. `gray` where nobody recorded it: at the ends of a scale, and
 * for the moods one could choose instead.
 */
export function MoodFace({ mood, gray = false }: { mood: number; gray?: boolean }) {
  const level = nearestLevel(mood);
  return (
    <span
      className="mood-face"
      data-mood={gray ? undefined : level}
      role="img"
      aria-label={levelWord(MOOD_WORDS, level)}
    >
      <svg viewBox="0 0 32 32" aria-hidden="true">
        <FaceShape mood={level} small />
      </svg>
    </span>
  );
}

/** The five faces to pick from. Gray, so asking never leads; the picked one gets its color. */
export function Faces({
  picked,
  onPick,
  size = "popup",
}: {
  picked: number | null;
  onPick: (mood: number) => void;
  size?: "popup" | "window";
}) {
  return (
    <div className={`faces faces-${size}`} role="group" aria-label="Mood">
      {MOOD_WORDS.map((word, i) => (
        <button
          key={word}
          type="button"
          className="face"
          data-mood={picked === i + 1 ? picked : undefined}
          aria-label={word}
          aria-pressed={picked === i + 1}
          onClick={() => onPick(i + 1)}
        >
          <svg viewBox="0 0 32 32" aria-hidden="true">
            <FaceShape mood={i + 1} />
          </svg>
        </button>
      ))}
    </div>
  );
}

const PC_CATEGORIES = [
  ["games", "Games"],
  ["youtube", "YouTube"],
  ["reddit", "Reddit"],
  ["other", "Other"],
] as const;

/** The phone's categories (SPEC 4.6c). Video and social share YouTube's and Reddit's colors. */
const PHONE_CATEGORIES = [
  ["games", "Games"],
  ["youtube", "YouTube"],
  ["twitch", "Twitch"],
  ["browser", "Browser"],
  ["social", "Social"],
  ["video", "Video"],
  ["other", "Other"],
] as const satisfies readonly (readonly [(typeof PHONE_CATEGORY_IDS)[number], string])[];

/** "2h 05m", "40m", "0m". */
export function minutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

const secondsSum = (day: Record<string, number> | null) =>
  day ? Object.values(day).reduce((a, b) => a + b, 0) : 0;

/** Minutes of PC and phone time together (either may be missing). */
export function screenTotal(pc: ScreenTimeDay | null, phone: PhoneScreenTimeDay | null): number {
  return (secondsSum(pc) + secondsSum(phone)) / 60;
}

/**
 * One device's line: its name, a thin bar split by category and its total, then only the
 * categories it used, each with its swatch.
 */
function DeviceRow({
  name,
  seconds,
  categories,
}: {
  name: string;
  seconds: Record<string, number>;
  categories: readonly (readonly [string, string])[];
}) {
  const used = categories.filter(([k]) => (seconds[k] ?? 0) >= 60);
  const minutes = (k: string) => (seconds[k] ?? 0) / 60;
  const label = used.map(([k, n]) => `${n} ${minutesText(minutes(k))}`).join(", ");
  return (
    <div className="screen-row" role="group" aria-label={name}>
      <span className="overline">{name}</span>
      <div className="screen-bar" role="img" aria-label={label || "None"}>
        {used.map(([k]) => (
          <span key={k} className={`cat-${k}`} style={{ flexGrow: minutes(k) }} />
        ))}
      </div>
      <span className="screen-row-total">{minutesText(secondsSum(seconds) / 60)}</span>
      {used.length > 0 && (
        <ul className="screen-legend">
          {used.map(([k, n]) => (
            <li key={k}>
              <span className={`swatch cat-${k}`} />
              {n} {minutesText(minutes(k))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Screen time by device (SPEC 4.6b, 4.6c), one line each: the PC, then the phone. Takes
 * seconds. Used by Glance and History.
 */
export function ScreenByDevice({
  pc,
  phone,
}: {
  pc: ScreenTimeDay | null;
  phone: PhoneScreenTimeDay | null;
}) {
  return (
    <div className="screen-devices">
      {pc && <DeviceRow name="PC" seconds={pc} categories={PC_CATEGORIES} />}
      {phone && <DeviceRow name="Phone" seconds={phone} categories={PHONE_CATEGORIES} />}
    </div>
  );
}

/**
 * A toggle pill for basics and tags (Chip). Ticked shows a leading ✓. `add`: one to choose rather
 * than tick off, a size up and with a + until it's chosen.
 */
export function Chip({
  label,
  on,
  onToggle,
  add = false,
}: {
  label: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  add?: boolean;
}) {
  return (
    <button
      type="button"
      className={cx("chip", add && "chip-add")}
      aria-label={add ? label : undefined}
      aria-pressed={on}
      onClick={() => onToggle(!on)}
    >
      {on ? `✓ ${label}` : add ? `+ ${label}` : label}
    </button>
  );
}

export function Chips({ children }: { children: ReactNode }) {
  return <div className="chips">{children}</div>;
}

/**
 * A choice from a short list (components/Select): the current label and a chevron; clicking opens
 * the options in Cairn's menu popover, never the native select list. Arrow keys move, Enter
 * picks, Esc or a click outside closes.
 */
export function Select<T extends string | number>({
  value,
  options,
  onChange,
  disabled,
  "aria-label": ariaLabel,
  asValue = false,
}: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (value: T) => void;
  disabled?: boolean;
  "aria-label"?: string;
  /** Shown as text in a value line (ValueButton), not a boxed field. */
  asValue?: boolean;
}) {
  const pop = usePopover({
    matchWidth: !asValue,
    onOpen: (panel) => panel.querySelector<HTMLButtonElement>('[aria-selected="true"]')?.focus(),
  });
  const current = options.find(([v]) => v === value);
  const pick = (next: T) => {
    if (next !== value) onChange(next);
    pop.close();
  };

  return (
    <span className={asValue ? undefined : "select"}>
      <button
        {...pop.anchorProps}
        type="button"
        className={asValue ? "value-btn" : "select-button"}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        onClick={pop.toggle}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.show();
          }
        }}
      >
        <span className="select-value">{current?.[1] ?? String(value)}</span>
      </button>
      <div
        {...pop.panelProps}
        role="listbox"
        aria-label={ariaLabel}
        className="menu select-menu"
        onKeyDown={(e) => {
          pop.panelProps.onKeyDown(e);
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            moveFocus(e.currentTarget, e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Tab") {
            pop.close();
          }
        }}
      >
        {options.map(([v, label]) => (
          <button
            key={String(v)}
            type="button"
            role="option"
            aria-selected={v === value}
            className="menu-option"
            onClick={() => pick(v)}
          >
            <span className="menu-option-label">{label}</span>
            {v === value && <CheckIcon />}
          </button>
        ))}
      </div>
    </span>
  );
}

const TIME_STEP = 15;
const TIMES = Array.from({ length: (24 * 60) / TIME_STEP }, (_, i) => fromMinutes(i * TIME_STEP));

/**
 * A time of day (components/TimeInput), typed ("9:30", "930", "9:30 pm", "21:30") or picked from
 * a list in 15-minute steps; never the native time picker. `value` is "HH:MM" or "" (only with
 * `optional`). Arrow keys step through the list; Enter or leaving the field keeps what was typed,
 * or puts back the last good time. `look`: "select" is as narrow as a time, with a chevron; "row"
 * is a PickRow's value.
 */
export function TimeInput({
  id,
  value,
  onChange,
  optional = false,
  chip = false,
  look,
  disabled,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  optional?: boolean;
  chip?: boolean;
  look?: "select" | "row";
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [active, setActive] = useState(-1);
  const pop = usePopover<HTMLInputElement>({
    matchWidth: true,
    onOpen: () => {
      // An arrow key can come before the list is open: that step stays.
      const at = active >= 0 ? active : nearest(value);
      setActive(at);
      scrollTo(at, "center");
    },
    onClose: () => {
      setDraft(null);
      setActive(-1);
    },
  });
  const nearest = (v: string) => {
    const m = toMinutes(v);
    return m === null ? -1 : Math.min(TIMES.length - 1, Math.round(m / TIME_STEP));
  };
  const scrollTo = (index: number, block: ScrollLogicalPosition = "nearest") =>
    pop.panelProps.ref.current?.children[index]?.scrollIntoView({ block });

  const commit = (next: string | null) => {
    if (next !== null && next !== value) onChange(next);
    setDraft(null);
  };
  const commitDraft = () => {
    if (draft === null) return;
    if (draft.trim() === "") commit(optional ? "" : null);
    else commit(parseTime(draft));
  };
  const step = (by: number) => {
    const start = active >= 0 ? active : nearest(value);
    const next = Math.max(0, Math.min(TIMES.length - 1, (start < 0 ? 36 : start) + by));
    setActive(next);
    setDraft(null);
    scrollTo(next);
  };

  return (
    <span
      className={cx(
        "time-input",
        chip && "time-input-chip",
        look === "select" && "select time-input-select",
        look === "row" && "pick-row-value",
      )}
    >
      <input
        {...pop.anchorProps}
        id={id}
        disabled={disabled}
        type="text"
        inputMode="numeric"
        className={cx("text-input", chip && "text-input-chip")}
        aria-label={ariaLabel}
        role="combobox"
        aria-autocomplete="list"
        aria-activedescendant={
          active >= 0 && pop.open ? `${ariaLabel ?? "time"}-${active}` : undefined
        }
        placeholder={optional ? "—" : undefined}
        value={draft ?? (value ? showTime(value) : "")}
        onFocus={(e) => {
          e.currentTarget.select();
          pop.show();
        }}
        onClick={() => pop.show()}
        onChange={(e) => {
          setDraft(e.target.value);
          const parsed = parseTime(e.target.value);
          if (parsed) {
            const at = nearest(parsed);
            setActive(at);
            scrollTo(at);
          }
        }}
        onBlur={() => {
          commitDraft();
          pop.close(false);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            pop.show();
            step(e.key === "ArrowDown" ? 1 : -1);
          } else if (e.key === "Enter") {
            e.preventDefault();
            if (draft !== null) commitDraft();
            else if (active >= 0) commit(TIMES[active] ?? null);
            pop.close();
          } else if (e.key === "Escape" && pop.open) {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
            pop.close();
          }
        }}
      />
      <div
        {...pop.panelProps}
        role="listbox"
        aria-label={ariaLabel}
        className="menu time-menu"
        // A list that scrolls is a Tab stop by itself; Tab goes on to the next field.
        tabIndex={-1}
        // Clicking an option mustn't blur the field first.
        onPointerDown={(e) => e.preventDefault()}
      >
        {TIMES.map((t, i) => (
          <div
            key={t}
            id={`${ariaLabel ?? "time"}-${i}`}
            role="option"
            aria-selected={t === value}
            className={cx("menu-option", i === active && "active")}
            onClick={() => {
              commit(t);
              pop.close();
            }}
          >
            <span className="menu-option-label">{showTime(t)}</span>
            {t === value && <CheckIcon />}
          </div>
        ))}
      </div>
    </span>
  );
}

/** An option of a SearchSelect. `detail` is said more quietly after the label. */
export type SearchOption = { value: string; label: string; detail: string };

/**
 * The options with every word typed in them: first the ones whose label starts with it, then those
 * whose detail is just that ("Central Time" before "Central European Time"), or starts with it.
 */
function search(options: SearchOption[], text: string): SearchOption[] {
  const typed = text.trim().toLowerCase();
  const words = typed.split(/\s+/);
  const found = options.filter((o) => {
    const all = `${o.label} ${o.detail} ${o.value}`.toLowerCase();
    return words.every((w) => all.includes(w));
  });
  const rank = (o: SearchOption) => {
    const detail = o.detail.toLowerCase();
    if (o.label.toLowerCase().startsWith(typed)) return 0;
    return detail === typed ? 1 : detail.startsWith(typed) ? 2 : 3;
  };
  return found.toSorted((a, b) => rank(a) - rank(b));
}

/**
 * A choice from a list too long to look through (components/Select): the field shows the current
 * one, and typing in it finds others. Arrow keys move, Enter picks, Esc or leaving the field
 * keeps it as it was. `look="row"`: a PickRow's value.
 */
export function SearchSelect({
  id: inputId,
  label,
  options,
  onChange,
  look,
  "aria-label": ariaLabel,
}: {
  id?: string;
  /** The current option's label. */
  label: string;
  /** Asked for only once the list opens. */
  options: () => SearchOption[];
  onChange: (value: string) => void;
  look?: "row";
  "aria-label": string;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const id = useId();
  const pop = usePopover<HTMLInputElement>({
    matchWidth: true,
    onOpen: () => {
      if (typed === null) move(Math.max(0, current), "center");
    },
    onClose: () => setTyped(null),
  });
  const found = pop.open ? search(options(), typed ?? "") : [];
  const current = found.findIndex((o) => o.label === label);

  const move = (to: number, block: ScrollLogicalPosition = "nearest") => {
    setActive(to);
    pop.panelProps.ref.current?.children[to]?.scrollIntoView({ block });
  };
  const pick = (o: SearchOption | undefined) => {
    if (!o) return;
    if (o.label !== label) onChange(o.value);
    pop.close();
  };

  return (
    <span className={look === "row" ? "pick-row-value is-wide" : "select search-select"}>
      <input
        {...pop.anchorProps}
        id={inputId}
        type="text"
        className="text-input"
        aria-label={ariaLabel}
        role="combobox"
        aria-autocomplete="list"
        aria-controls={id}
        aria-activedescendant={found.length > 0 ? `${id}-${active}` : undefined}
        spellCheck={false}
        value={typed ?? label}
        onFocus={(e) => {
          e.currentTarget.select();
          pop.show();
        }}
        onClick={() => pop.show()}
        onChange={(e) => {
          setTyped(e.target.value);
          move(0);
          pop.show();
        }}
        onBlur={() => pop.close(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (!pop.open) pop.show();
            else if (found.length > 0) {
              move(
                Math.max(0, Math.min(found.length - 1, active + (e.key === "ArrowUp" ? -1 : 1))),
              );
            }
          } else if (e.key === "Enter") {
            e.preventDefault();
            pick(found[active]);
          } else if (e.key === "Escape" && pop.open) {
            e.preventDefault();
            e.stopPropagation();
            pop.close();
          }
        }}
      />
      <div
        {...pop.panelProps}
        id={id}
        role="listbox"
        aria-label={ariaLabel}
        className="menu select-menu search-menu"
        // A list that scrolls is a Tab stop by itself; Tab goes on to the next field.
        tabIndex={-1}
        // Clicking an option mustn't blur the field first.
        onPointerDown={(e) => e.preventDefault()}
      >
        {found.map((o, i) => (
          <div
            key={o.value}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === current}
            className={cx("menu-option", i === active && "active")}
            onClick={() => pick(o)}
          >
            <span className="menu-option-label">{o.label}</span>
            <span className="menu-option-detail">{o.detail}</span>
            {i === current && <CheckIcon />}
          </div>
        ))}
        {pop.open && found.length === 0 && <p className="menu-empty">No match</p>}
      </div>
    </span>
  );
}
