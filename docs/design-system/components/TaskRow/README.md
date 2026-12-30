# TaskRow

One task in a list: a checkbox, the title, an optional note and one trailing slot.

- **Title** in `item`/`body` type; **note** (the user's own) on a second line in `caption`, `text-muted`.
- **Done:** `text-subtle` with a strikethrough. Never removed straight away; it settles out at the day boundary.
- **Editing:** click the title or note to edit them in place: two small TextInputs (title in `item` type, then "Add a note" in `caption`). Enter or clicking away saves, Esc cancels; an emptied title keeps the old one. The text shows a text cursor on hover, nothing more. Finished tasks, past days' picks and calendar chips aren't editable.
- **Trailing slot:** the row's tools, shown on hover or focus: the usual move as a button (Pick, an IconButton with the list-plus icon, in the backlog; To backlog in Goals), then a **⋯** IconButton opening a menu with the rest (Pin or Unpin, Move to backlog or Move to Goals, and last **Delete**). The slot keeps its width when hidden, so the title wraps before it, never under it, but has no height of its own: the buttons sit in the row's padding, so a row is as tall as its text. The Start timer that once lived here was dropped.
- **Pinned:** a pinned backlog or Goals task has a faint fill, `accent-soft` mixed 30% into `surface`: the next pick's highlight without its outline, bar or accent title; screen readers hear "Pinned". Picks don't show it: they follow drag order.
- **Delete:** the row leaves (motion pattern 3: it fades, then closes up) and a **Deleted** Toast offers **Undo** for 6 s. No confirmation: Undo is the way back.
- **Goals in the Glance window** are quieter rows: the title in `secondary` type and `text-muted`, `space-1` above and below, and every tool in the ⋯ menu.
- **Checkbox:** a round check, quieter than a square box. Unchecked: a `border-control` ring on no fill. Checked: `accent-soft` fill, `accent-border` ring, an `accent-strong` tick. Hover tints the ring `accent-border`.
- **Hover:** `surface` fill, `radius-md`.
- **In Today**, the row may also offer **Make it smaller** on hover (M8). Generated first steps appear as nested rows in Today only, never in the Glance window.
- **Overdue tasks look the same as any other task:** no red, no "late" label.
- **On the phone** there is no hover: a tap on the row opens the task sheet (`TaskSheet.kt`), which has the name, note, day and moves. Backlog rows keep Pick as a visible button. A long press lifts a pick to drag it: `surface-raised` with a `border-strong` outline, following the finger while the others slide.
