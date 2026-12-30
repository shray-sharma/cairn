# DatePicker

A popover for picking a day (capture's day value), in the same panel as IconMenu: `surface-raised`, `border-strong`, `radius-md`, `shadow-popup`, 12 px padding.

- **Quick picks first:** Today, Tomorrow, This weekend, Next week (and No date where a day is optional), as quiet buttons in two columns above a `border` rule. Most captured dates are a few days out, so most picks are one click. "Today" is the logical date (the day ends at 05:00), which the caller gets from the server.
- **Month calendar:** title in `secondary` 600 with ‹ › to change month; weekday initials in `caption` `text-subtle`; days 32 × 30 px in `secondary` with tabular figures. Days outside the month in `text-subtle`. Today is underlined, not filled. The picked day uses the accent-soft pair (`accent-soft` fill, `accent-border` inset outline, `accent-strong` number).
- **Range** (an all-day event): a caption says "Pick the first day." then "Pick the last day."; the days between get `accent-soft` with square corners. This weekend picks Saturday to Sunday.
- **Only some days** (a repeating task's Next time): the others are dimmed and can't be picked, and there are no quick picks.
- Arrow keys move by day and week, Page Up/Down by month, Enter picks, Esc closes. Picking closes it.
- Never the browser's own date picker: the system draws it.

**Phone** (`DayPicker.kt`): the month fills the task, event or add sheet in place of its contents, and Back returns to them. Weeks start on Sunday, as on the desktop. Six 44 dp rows of 38 dp circles, always six so the arrows don't move. The picked day is filled with `accent`; today has an `accent-border` ring. Days before today can't be picked, except to correct an event that's over; an all-day event can't end before it starts. Months swipe sideways, or ‹ › turns them. The month's name has a chevron and swaps the days for the year's twelve months, four rows of three at the same height: the open month is filled, this month has the ring, and ‹ › turns the year. The quick picks are the sheet's chips.

**Time** uses the same popover with start and end fields (`TimeInput chip`) and an "All day" quiet button; Enter or Esc closes it.
