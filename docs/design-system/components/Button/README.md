# Button

Three kinds of button, used with one accent action per surface.

- **Primary:** `accent` fill, `on-accent` text, weight 600. The one action you most likely want: Save, Add 2 items, Done.
- **Secondary:** `surface-raised` fill, 1 px `border-strong`, `text` label. Everything else that is a real choice: Snooze 10m, Make it smaller.
- **Quiet:** no fill or border, `text-muted` label. Ways out: Skip, Discard, Close.
- **Back** (Settings, History) is a quiet button with a leading chevron-left, its chevron aligned with the content edge. It's a way out, so it never gets a fill that competes with the page title.

Sizes: 36 px high (`size-control`) on desktop, 44 px (`size-touch`) for popup choices and on phone. Radius `radius-md` at every height. Labels are a word or two in sentence case; never an icon alone without an accessible name. Disabled: 50% opacity, and say why nearby ("Pick a face first").
- **Place:** at the right, a quiet one beside the main one. On the phone, a button with a line to itself fills it; when several share a line, the bordered ones fill it and the quiet one is at the right end. At the left is only what opens something right below it (Show transcript, Goals), or what goes with a main button at the right of the same row (Add a note, Google).
- **Icon buttons** (`IconButton`): a 28 px square, `text-muted`, the label as a Tip. One that toggles (Keep on top) shows its on state in `accent-strong` on `accent-soft`.
- **In a card** (phone, `QuietButton(small = true)`): `secondary` type at weight 500 with 8 dp at the sides, still 44 dp to touch. Used for Edit, Try again and Show all.
- **Add** (phone): the middle place of the tab bar (platforms.md).
