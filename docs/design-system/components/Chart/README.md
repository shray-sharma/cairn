# Chart

History's chart: mood as a line, and one other measure as bars under it on the same days. One point per day, or per week over 45 days. Built with Recharts; every color comes from the tokens (read with `getComputedStyle`, since SVG attributes can't read CSS variables).

- **Mood line:** `accent`, 2 px, small dots on days with an answer. A day without one breaks the line: it's never bridged. Behind it, the day's range as a band in `accent` at 14%; a day with no neighbor shows its range as a 14 px bar. The y axis shows three small mood faces (1, 3, 5) in their mood colors (`mood-1`, `mood-3`, `mood-5`), never numbers: they're the line's key.
- **Alignment:** both charts give each day an equal slot, with the dot, the bar and the label in its middle.
- **Bars:** `border-strong` fill, the hovered bar `text-subtle`, `radius` 3 px on top, at most 14 px wide. One measure at a time, picked with a segmented control (Screen time, Basics, Tasks done, Events).
- **Grid:** horizontal lines only, in `divider`. Axis labels are `caption` in `text-subtle`, about eight dates across.
- **Hover:** a `divider` cursor line through both charts (they share the days), and a tooltip drawn like a Tip (`surface-raised`, `border-strong`, `radius-sm`, `caption`): the date, the mood ("Good · Bad to Great · 3 check-ins" or "No check-ins") and the measure (no line where there's no data, never 0). By week: "Nov 9 – 15", "Meh · days from Bad to Great · 18 check-ins", "6h 17m a day".
- **Click** a day to open it in the list below; a week scrolls to its days.
- **Motion:** series draw in over `duration-slow` with `ease-out`; nothing under reduce-motion.
- **Phone** (`MoodChart.kt`, drawn with the same tokens): three dates across, and the measure in a menu at the card's top right. There's no hover, so a tap picks a day and a finger moved across picks each one it passes: a `border-strong` cursor line, an 8 dp `accent` dot with a 2 dp `surface` ring, and its bar in `text-subtle`. What the tooltip says is a row at the foot of the card, which opens the day. The row unfolds over `duration-slow`; the chart itself doesn't draw in.

## What goes with mood

History's card under the chart: one row per basic or day fact, its name, the mood scale and the day counts ("57 with · 22 without", `secondary`, `text-muted`).

- **Scale:** a `divider` hairline between the Awful and Great faces (16 px, gray: in color they'd stand out more than the marks between them); no numbers.
- **Marks:** 10 px dots, 2 px `text-soft` ring: filled for days with it, hollow (`surface`) for days without, joined by a 2 px `text-soft` line. One neutral color for both, told apart by their fill. The hint above draws the same two marks as its key.
- **Phone** (`Patterns.kt`): the key is the line under the card's title. A row's name and day counts are above its scale, which takes the card's whole width.
