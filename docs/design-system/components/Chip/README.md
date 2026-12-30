# Chip

A pill-shaped toggle for daily basics, check-in tags and capture options.

- **Open:** transparent, 1 px `border-strong`, `text-soft` label.
- **On (ticked):** `accent-soft` fill, `accent-border` outline, `accent-strong` label with a leading ✓.
- `size-control-sm` (32 px) high in the Glance window and popups, `size-control` (36 px) in full views, `size-touch` (44 px) on phone. `radius-full`, 12 px side padding, `secondary` type.
- It's a toggle: use `aria-pressed` (desktop) or `Role.Checkbox` semantics (Compose).
- Chips are toggles only. A value you can change (a date, a time) is plain text in a ValueLine, and a choice that leads a row is an IconMenu.
- In check-ins, unticked basics can be phrased as questions ("Been outside yet?"); in lists, as plain names ("Outside").
