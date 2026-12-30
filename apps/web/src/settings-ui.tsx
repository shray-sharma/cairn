// Pieces every Settings page is made of (docs/design-system/components/Settings): groups, each a
// small title over one card, and the rows in it.
import { useId, useState, type ReactNode } from "react";
import { useSlide } from "./motion.tsx";
import { placeAt } from "./tasks.ts";
import {
  CheckIcon,
  AddIcon,
  Button,
  ChevronRightIcon,
  GripIcon,
  SectionTitle,
  Switch,
  TextInput,
} from "./ui.tsx";

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

/** A small title over one card of rows, with what's to know about them (`hint` before, `note` after). */
export function SettingsGroup({
  title,
  label = title,
  hint,
  note,
  error,
  bare = false,
  children,
}: {
  title?: string;
  /** Its name for screen readers, where it has no title. */
  label?: string;
  hint?: string;
  note?: string;
  error?: string | null;
  /** What's in it brings its own cards. */
  bare?: boolean;
  children: ReactNode;
}) {
  return (
    <section className="settings-group" aria-label={label}>
      {title && <SectionTitle>{title}</SectionTitle>}
      {hint && <p className="hint">{hint}</p>}
      {bare ? children : <div className="settings-card">{children}</div>}
      {note && <p className="hint">{note}</p>}
      {error && <p className="error">{error}</p>}
    </section>
  );
}

/**
 * A row of a group's card: its name, with `detail` under it, and its control at the right
 * (`children`). `below` takes the full width.
 */
export function SettingsRow({
  as: Tag = "div",
  icon,
  label,
  detail,
  below,
  className,
  children,
}: {
  /** "li" for one of a list of like things. */
  as?: "div" | "li";
  icon?: ReactNode;
  label: ReactNode;
  detail?: ReactNode;
  below?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <Tag className={cx("settings-row", className)}>
      <div className="settings-row-main">
        {icon}
        <div className="settings-row-text">
          <span className="settings-row-label">{label}</span>
          {detail && <span className="settings-row-detail">{detail}</span>}
        </div>
        {children}
      </div>
      {below}
    </Tag>
  );
}

/** How something stands, in a word or two beside its name. Not a Chip: it's no toggle. */
function StatusPill({ on, children }: { on: boolean; children: ReactNode }) {
  return (
    <span className={cx("status-pill", on && "is-on")}>
      {on && <CheckIcon />}
      {children}
    </span>
  );
}

/**
 * The top of a card about one thing (the server, Google Calendar): its icon in a box, its name, and
 * how it stands under that. What's done with it is at the right. `muted`: without the accent. `pill`,
 * for what can be turned on: how it stands, beside the name. `state` is then for what needs a sentence.
 */
export function StatusHead({
  icon,
  name,
  state,
  pill,
  muted = false,
  children,
}: {
  icon: ReactNode;
  name: string;
  state: ReactNode;
  pill?: string;
  muted?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={cx("status-head", muted && "is-muted")}>
      <span className="status-icon">{icon}</span>
      <div className="status-about">
        <div className="status-title">
          <h3 className="status-name">{name}</h3>
          {pill && (
            <span aria-live="polite">
              <StatusPill on={!muted}>{pill}</StatusPill>
            </span>
          )}
        </div>
        <div className="status-state">{state}</div>
      </div>
      {children}
    </div>
  );
}

/** What a card says over its full width, between its rows. */
export const SettingsText = ({ children }: { children: ReactNode }) => (
  <div className="settings-text">{children}</div>
);

/** A setting that's on or off, saved as it's switched. Its other field (`children`) is before the switch. */
export function SwitchRow({
  label,
  detail,
  checked,
  disabled,
  onChange,
  children,
}: {
  label: string;
  detail?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const id = useId();
  return (
    <SettingsRow label={<label htmlFor={id}>{label}</label>} detail={detail}>
      {children}
      <Switch id={id} ariaLabel={label} checked={checked} disabled={disabled} onChange={onChange} />
    </SettingsRow>
  );
}

/** How something stands: "Last backup", then "Yesterday, 8:00 PM", in two columns down the card. */
export function FactRow({
  label,
  value,
  below,
  children,
}: {
  label: string;
  value?: ReactNode;
  below?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="settings-row fact-row">
      <div className="settings-row-main">
        <span className="fact-label">{label}</span>
        <span className="fact-value">{value}</span>
        {children}
      </div>
      {below}
    </div>
  );
}

/** A row that opens a page of its own, wherever it's clicked. */
export function LinkRow({
  label,
  detail,
  autoFocus,
  onClick,
}: {
  label: string;
  detail: string;
  autoFocus?: boolean;
  onClick: () => void;
}) {
  const id = useId();
  return (
    <button
      type="button"
      className="settings-row settings-row-button"
      aria-label={label}
      aria-describedby={id}
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- where its page came back to
      autoFocus={autoFocus}
      onClick={onClick}
    >
      <span className="settings-row-main">
        <span className="settings-row-text">
          <span className="settings-row-label">{label}</span>
          <span id={id} className="settings-row-detail">
            {detail}
          </span>
        </span>
        <ChevronRightIcon />
      </span>
    </button>
  );
}

/** The last row of a list, where adding to it takes more than typing a name. */
export function AddButtonRow({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="settings-row settings-row-button" onClick={onClick}>
      <span className="settings-row-main">
        <span className="row-lead">
          <AddIcon />
        </span>
        <span className="add-label">{label}</span>
      </span>
    </button>
  );
}

/** The last row of a list that's added to by typing. Enter or Add adds what was typed. */
export function AddTextRow({
  label,
  placeholder,
  maxLength,
  full = false,
  onAdd,
}: {
  label: string;
  placeholder: string;
  maxLength: number;
  /** The list can't get longer. */
  full?: boolean;
  /** Whether it was added; if not, it stays in the field. */
  onAdd: (text: string) => boolean;
}) {
  const [text, setText] = useState("");
  const typed = text.trim();
  return (
    <form
      className="settings-row"
      onSubmit={(e) => {
        e.preventDefault();
        if (typed && !full && onAdd(typed)) setText("");
      }}
    >
      <div className="settings-row-main">
        <label className="add-field">
          <span className="row-lead">
            <AddIcon />
          </span>
          <input
            type="text"
            className="add-row-input"
            aria-label={label}
            placeholder={placeholder}
            value={text}
            maxLength={maxLength}
            onChange={(e) => setText(e.target.value)}
          />
        </label>
        {typed && (
          <Button kind="secondary" size="sm" type="submit" disabled={full}>
            Add
          </Button>
        )}
      </div>
    </form>
  );
}

/** A name shown as plain text; a click turns it into a field. Enter or clicking away saves, Esc
 * cancels, and an empty name keeps the old one. */
export function InlineName({
  value,
  onSave,
  maxLength = 64,
}: {
  value: string;
  onSave: (next: string) => void;
  maxLength?: number;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  const finish = (keep: boolean) => {
    setEditing(false);
    const next = text.trim();
    if (keep && next && next !== value) onSave(next);
    else setText(value);
  };
  if (editing) {
    return (
      <TextInput
        className="inline-name-input"
        aria-label="Name"
        value={text}
        maxLength={maxLength}
        // oxlint-disable-next-line jsx-a11y/no-autofocus -- opened by a click on the name
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onBlur={() => finish(true)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(true);
          else if (e.key === "Escape") {
            e.stopPropagation();
            finish(false);
          }
        }}
      />
    );
  }
  return (
    <button
      type="button"
      className="inline-name"
      aria-label={`Rename: ${value}`}
      onClick={() => {
        // It may have been renamed on another device since.
        setText(value);
        setEditing(true);
      }}
    >
      {value}
    </button>
  );
}

/**
 * A list whose rows can be put in order: drag a row by its grip, or anywhere but its controls, or
 * press Alt+Up / Alt+Down with focus in it. The rows move out of the way as it's dragged, and the
 * order is saved once it's let go; let go outside the list (or Esc) and it goes back. Rows slide to
 * their new places (motion pattern 6).
 */
export function ReorderList({
  ids,
  label,
  onReorder,
  rowClass,
  children,
}: {
  ids: string[];
  /** The list's name, for screen readers ("Late-night reasons"). */
  label: string;
  onReorder: (order: string[]) => void;
  rowClass?: (id: string) => string | undefined;
  /** A row's own content, after the grip. */
  children: (id: string) => ReactNode;
}) {
  /** A drag under way: the row and the order it would leave, shown as it goes. */
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null);
  const shown = drag?.order ?? ids;
  const list = useSlide<HTMLUListElement>();
  const move = (id: string, by: -1 | 1) => {
    const at = ids.indexOf(id) + by;
    if (at >= 0 && at < ids.length) onReorder(placeAt(ids, id, at, ids.length));
  };
  return (
    <ul
      ref={list}
      className="plain-list"
      aria-label={label}
      // Dropping between rows lands where the drag already put it.
      onDragOver={(e) => drag && e.preventDefault()}
      onDrop={(e) => drag && e.preventDefault()}
    >
      {shown.map((id) => (
        <li
          key={id}
          data-slide={id}
          className={cx(
            "settings-row reorder-row",
            drag?.id === id && "is-dragging",
            rowClass?.(id),
          )}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", id);
            setDrag({ id, order: ids });
          }}
          onDragOver={(e) => {
            if (!drag) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (id === drag.id) return;
            const at = drag.order.indexOf(id);
            setDrag({ ...drag, order: placeAt(drag.order, drag.id, at, drag.order.length) });
          }}
          onDrop={(e) => e.preventDefault()}
          onDragEnd={(e) => {
            // Let go outside the list (or Esc): back where it was.
            const order = e.dataTransfer.dropEffect === "none" ? ids : shown;
            setDrag(null);
            if (order.join("\n") !== ids.join("\n")) onReorder(order);
          }}
          onKeyDown={(e) => {
            if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            move(id, e.key === "ArrowUp" ? -1 : 1);
          }}
        >
          <div className="settings-row-main">
            <span className="row-lead reorder-grip" data-tip="Drag to reorder">
              <GripIcon />
            </span>
            {children(id)}
          </div>
        </li>
      ))}
    </ul>
  );
}
