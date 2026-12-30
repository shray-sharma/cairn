# TimeInput

A time of day (check-in times, an event's start and end). Never the browser's time input: its clock icon and picker are drawn by the system.

- **Field:** a TextInput showing the time as `9:30 AM`, like every other time in Cairn. `chip` makes it 28 px in `secondary` type, 88 px wide, for the capture time popover. An optional time (an event's end) shows `—` when empty; clearing the field empties it.
- **Typing:** `9`, `930`, `9:30`, `9.30`, `9:30 pm` and `21:30` all work. Without AM/PM it's read as 24-hour. Enter or leaving the field keeps it; something that isn't a time puts back the last good one.
- **List:** focusing the field opens the IconMenu popover with times in 15-minute steps, scrolled to the current one, which has an `accent` check. Arrow keys step through it (the highlighted row uses the hover fill), Enter picks, Esc closes; typing highlights the nearest step.

**Phone** (`TimePicker.kt`): three wheels fill the sheet in place of its contents: hour, minutes in fives, AM or PM. Five rows of 44 dp, taller where the text is larger. The middle row is the picked one, in `numeric` type on a `surface-raised` band with a `border-strong` outline; the rows beside it are `text-muted`, then `text-subtle`. Hours and minutes go round. A wheel always stops on a row, and tapping a row picks it. **Set** is the primary button.
