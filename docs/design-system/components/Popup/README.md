# Popup

The small floating window Cairn uses on the desktop for check-ins, break reminders and capture.

- **Frame:** `surface`, 1 px `border`, `radius-xl`, `shadow-popup`, `space-5` (20 px) padding, 360 px wide. The 02:00 check-in uses `night-surface`.
- **Placement:** bottom-right of the work area, 16 px from the edges. Never steals focus. It waits for a game to end, except a break reminder in a game set to let them through (SPEC 4.6), where it's in the same place.
- **Anatomy, top to bottom:**
  1. context line (`caption`, `text-muted`) with an optional close button
  2. the question (`title`)
  3. the answer controls: MoodPicker and Chips, Yes / No buttons, or Done / Snooze 10m (equal halves). A break's Skip is an X IconButton beside its title, since it only dismisses.
  4. quiet secondary links at the bottom ("Add a note", "Skip")
- **The note** (after "Add a note"): a 3-line TextArea, then a row with the mic IconButton on the left and, once a clip is in, a "Keep recording" Checkbox on the right. While recording, the mic becomes a 6 px level meter (`accent` on `bg-sunken`, full radius), the time in `caption` / `text-muted` with tabular figures, a small secondary **Stop** and a quiet **Cancel**. When no sound comes in, a line under the row says so in `secondary` / `attention`; in the journal window it takes the meter's place, two lines at most. While transcribing, the row reads "Transcribing" in `caption`. Opening the note is the only time the popup takes focus, because you clicked into it to type.
- **After answering,** the picked face has its color and its word is beside the time, so a wrong tap shows and can be changed. The popup fades out (150 ms) on **Done** or once it's left alone (SPEC 4.4). No confirmation text.
- **The day start** (SPEC 4.9d) has the same top: the date in `caption` over the `title`, with an Open Cairn IconButton at the right. Events are one-line pills (`event` fill, `radius-md`, the time in `event-text` at the right). Tasks are Glance's TaskRows under `overline` labels, titles on one line; the backlog's quiet small **Pick** buttons always show. **Last week** is a table with a 30 px column per day: 20 px faces, then 12 px dots, `accent` when done and a `border-strong` outline when not, so they differ by shape as well as color. Its quiet and primary buttons are at the bottom right.
- **Taller than the screen,** the popup scrolls and its buttons stay at the bottom edge.
- **Yes / No in the 02:00 popup** are plain 44 px buttons. "No" gets the `night` fill because it leads somewhere (the stop-after-this-one offer), not because it's the right answer. That offer arrives in M4; until then No just ends the check-in, but keeps the fill so the popup doesn't change between milestones.
- **When the Glance window is open,** the same content appears inline at its top (`radius-lg` card, `surface` with an `accent-border` line, or a plain `border` once it was missed) instead of as a popup. Never on `accent-soft`: a ticked chip has that fill, and the faces' gray disappears on it.
