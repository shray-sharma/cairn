# IconMenu

A choice shown as its current value's icon at the start of a row (capture's item type: calendar for an event, circle for a task, page for a note). Lucide icons, 18 px, `text-muted`; on hover `text` with a `surface-raised` fill.

- **The menu:** a popover in `surface-raised` with a `border-strong` outline, `radius-md` and `shadow-popup`, at least 148 px wide. Options are 32 px rows with icon and label in `secondary` type; the current one has an `accent` check.
- Opens under the icon, or above it when there's no room. Arrow keys move, Enter picks, Esc or a click outside closes (Esc never closes the window behind it).
- Never the native select menu: the system draws it and it can't take Cairn's styling.
- **⋯ on the phone** (`Menu` in `Dropdown.kt`): a card's less common actions, behind a quiet 48 dp icon button at the end of its last line. The list is drawn like Select's on a page, without a check, since these are things to do.
