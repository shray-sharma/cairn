# Value line

How a list row shows values you can change (capture's day and time): a line of muted text under the title, parts separated by a `text-subtle` "·", with no boxes.

- **Each part is a ValueButton:** `secondary` type in `text-soft`, borderless; on hover a `surface-raised` fill with `radius-sm`. Clicking it opens its picker in a popover under it (DatePicker for a day, start and end fields for a time), so the line never changes width.
- **Unset** ("No date", "Add time"): `text-subtle`.
- **Guessed** ("Sun, Dec 6?"): `attention`, with a "?" after the day and a "Guessed. Check it." tooltip. No explanation text.
- Pills stay for toggles (Chip). A value is text you click, not a pill.
- **Phone** (`EventRows` in `EventFields.kt`): a sheet has the room to name each value, so they're rows with a rule between: the label in `text-muted` at the left, the value and a chevron at the right, 48 dp high in `body` type. A tap swaps the sheet's contents for the picker. A row without a chevron can't be changed.
