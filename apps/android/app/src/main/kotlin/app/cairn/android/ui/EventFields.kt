package app.cairn.android.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.cairn.android.Clock
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.today.EventSpan
import app.cairn.android.today.MAIN_CALENDAR
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

private val fullDay = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)
private val fullDayAndYear = DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.US)
private val weekday = DateTimeFormatter.ofPattern("EEE", Locale.US)

/** "Thu, Dec 17", with the year when it isn't this one. */
fun longDay(day: LocalDate, today: LocalDate): String = day.format(if (day.year == today.year) fullDay else fullDayAndYear)

/** What a picker, shown in place of a sheet's fields, is for. */
enum class Choosing { DAY, STARTS, ENDS, CALENDAR }

/** What's written for an event's end: with its day when that's another one. */
private fun EventSpan.endText(today: LocalDate): String {
    val time = endsAt.format(Clock.format)
    val last = endsAt.toLocalDate()
    return when {
        last == day -> time
        last == day.plusDays(1) -> "${last.format(weekday)}, $time"
        else -> "${longDay(last, today)}, $time"
    }
}

/** "Tue, Dec 15 · 3:00 – 4:00 PM", as the desktop writes it, or "Tue, Dec 15 · 11:00 PM – Wed, 1:00 AM". */
fun EventSpan.text(today: LocalDate): String {
    val first = longDay(day, today)
    if (allDay) return if (lastDay > day) "$first – ${longDay(lastDay, today)}" else first
    val from = start.format(Clock.format)
    val to = endText(today)
    // One AM or PM when both share it.
    val shared = !Clock.is24Hour && endsAt.toLocalDate() == day && from.takeLast(2) == to.takeLast(2)
    return "$first · ${if (shared) from.dropLast(3) else from} – $to"
}

/**
 * An event's day, times and calendar in rows, each opening its picker. [calendars]: the ones to choose
 * from; with a single one there's nothing to say.
 */
@Composable
fun EventRows(
    span: EventSpan,
    calendar: CalendarSource?,
    calendars: List<CalendarSource>,
    today: LocalDate,
    onAllDay: (Boolean) -> Unit,
    /** A repeating event stays on its calendar. */
    movable: Boolean = true,
    onChoose: (Choosing) -> Unit,
) = Column {
    if (span.allDay) {
        ValueRow("Starts", longDay(span.day, today)) { onChoose(Choosing.DAY) }
        RowDivider()
        ValueRow("Ends", longDay(span.lastDay, today)) { onChoose(Choosing.ENDS) }
    } else {
        ValueRow("Day", longDay(span.day, today)) { onChoose(Choosing.DAY) }
        RowDivider()
        ValueRow("Starts", span.start.format(Clock.format)) { onChoose(Choosing.STARTS) }
        RowDivider()
        ValueRow("Ends", span.endText(today)) { onChoose(Choosing.ENDS) }
    }
    RowDivider()
    SwitchRow("All day", span.allDay, onAllDay)
    if (calendar != null && (calendars.size > 1 || !movable)) {
        RowDivider()
        ValueRow("Calendar", calendar.name, if (movable) ({ onChoose(Choosing.CALENDAR) }) else null)
    }
}

/** The picker for one of [EventRows]. */
@Composable
fun EventPicker(
    what: Choosing,
    span: EventSpan,
    calendar: CalendarSource?,
    calendars: List<CalendarSource>,
    today: LocalDate,
    /** The first day it can be moved to. */
    from: LocalDate,
    onSpan: (EventSpan) -> Unit,
    onCalendar: (CalendarSource) -> Unit,
    onCancel: () -> Unit,
) = when (what) {
    Choosing.DAY -> DayPicker(span.day, today, from) { onSpan(span.on(it)) }
    Choosing.STARTS -> TimePicker("Starts", span.start, { onSpan(span.startingAt(it)) }, onCancel)
    Choosing.ENDS ->
        if (span.allDay) {
            DayPicker(span.lastDay, today, from = span.day) { onSpan(span.copy(lastDay = it)) }
        } else {
            TimePicker("Ends", span.endsAt.toLocalTime(), { onSpan(span.endingAt(it)) }, onCancel)
        }
    Choosing.CALENDAR -> CalendarPicker(calendar, calendars, { if (it.id == calendar?.id) onCancel() else onCalendar(it) }, onCancel)
}

/** The one with [id]. Until its id is known here, the main one is the first. */
fun List<CalendarSource>.named(id: String?) = if (id == null || id == MAIN_CALENDAR) firstOrNull() else firstOrNull { it.id == id }

@Composable
private fun CalendarPicker(picked: CalendarSource?, calendars: List<CalendarSource>, onPick: (CalendarSource) -> Unit, onCancel: () -> Unit) {
    SheetTitle("Calendar", "Cancel", onCancel)
    Column(Modifier.selectableGroup()) {
        for (calendar in calendars) PickRow(calendar.name, calendar.id == picked?.id) { onPick(calendar) }
    }
}

/** One of a list that fills the sheet, checked when it's the [chosen] one. */
@Composable
fun PickRow(text: String, chosen: Boolean, onPick: () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
    modifier = Modifier
        .fillMaxWidth()
        .selectable(selected = chosen, role = Role.RadioButton, onClick = onPick)
        .heightIn(min = 48.dp),
) {
    Text(
        text,
        style = MaterialTheme.typography.bodyLarge,
        color = if (chosen) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
    )
    if (chosen) Icon(Icons.Check, contentDescription = null, tint = CairnTheme.colors.accentStrong, modifier = Modifier.size(T.SizeIcon))
}

/** A value, and the picker it opens if it can be changed. */
@Composable
fun ValueRow(label: String, value: String, onClick: (() -> Unit)?) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier
            .fillMaxWidth()
            .then(if (onClick == null) Modifier else Modifier.clickable(role = Role.Button, onClick = onClick))
            .heightIn(min = 48.dp),
    ) {
        Text(label, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(value, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
        if (onClick != null) {
            Icon(Icons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.SizeIcon))
        }
    }
}
