package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.settings.LocalExtras
import app.cairn.android.today.NewItem
import app.cairn.android.today.writable
import app.cairn.android.ui.CairnTokens as T
import java.time.LocalDate

private val kinds = listOf(CaptureItemType.TASK to "Task", CaptureItemType.EVENT to "Event", CaptureItemType.NOTE to "Note")

/**
 * Adds a task, event or note (SPEC 4.11): the same sheet from Today and from the widget. [onAdd]
 * gets each one, and whether it was the last.
 */
@Composable
fun AddSheet(
    blank: NewItem,
    today: LocalDate,
    calendars: List<CalendarSource>,
    onAdd: (NewItem, last: Boolean) -> Unit,
    onClose: () -> Unit,
) = BottomSheet(onClose) { leave ->
    var item by rememberSaveable { mutableStateOf(blank) }
    var choosing by rememberSaveable { mutableStateOf<Choosing?>(null) }
    var added by rememberSaveable { mutableStateOf(false) }
    var repeating by rememberSaveable { mutableStateOf(false) }
    var typing by rememberSaveable { mutableStateOf(false) }
    val event = item.type == CaptureItemType.EVENT
    val writable = calendars.writable()
    val calendar = writable.named(item.calendarId)

    if (repeating) {
        RepeatPage(
            item.repeat,
            item.day,
            today,
            onSet = { rule, day ->
                item = item.repeating(rule).let { if (rule == null) it else it.copy(day = day) }
                repeating = false
            },
            onBack = { repeating = false },
        )
        return@BottomSheet
    }

    choosing?.let { what ->
        fun chose(next: NewItem) {
            item = next
            choosing = null
        }
        BackHandler { choosing = null }
        if (event) {
            EventPicker(what, item.span, calendar, writable, today, from = today, { chose(item.copy(span = it)) }, { chose(item.copy(calendarId = it.id)) }) { choosing = null }
        } else {
            DayPicker(item.day, today) { chose(item.copy(day = it)) }
        }
        return@BottomSheet
    }

    val ready = item.title.isNotBlank()
    val finish = { if (ready) leave { onAdd(item, true) } }

    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = T.Space2)) {
        Segments(if (LocalExtras.current.calendar) kinds else kinds.filter { (type) -> type != CaptureItemType.EVENT }, item.type, Modifier.weight(1f)) { item = item.of(it, today) }
        Box(Modifier.offset(x = T.Space3)) { QuietIconButton(Icons.X, "Cancel", { leave(onClose) }) }
    }

    // Once only: coming back from a picker leaves the keyboard down.
    val focus = rememberFocus(ask = !typing) { typing = true }
    Box(contentAlignment = Alignment.CenterEnd) {
        OutlinedTextField(
            value = item.title,
            onValueChange = { text ->
                if (text.length <= TITLE_MAX) item = item.copy(title = text)
                if (text.isNotEmpty()) added = false
            },
            placeholder = { Text("Title", style = MaterialTheme.typography.bodyLarge) },
            textStyle = MaterialTheme.typography.bodyLarge,
            singleLine = true,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { finish() }),
            modifier = Modifier.fillMaxWidth().focusRequester(focus).semantics { contentDescription = "Title" },
        )
        // In the field it emptied, until the next one is typed there.
        Text(
            if (added) "Added" else "",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            modifier = Modifier.padding(end = T.Space4).semantics { liveRegion = LiveRegionMode.Polite },
        )
    }

    when (item.type) {
        CaptureItemType.TASK -> Column(Modifier.padding(top = T.Space4), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
            Labeled("For") {
                // Without a day it doesn't repeat.
                DayChoice(item.day, today, { item = item.copy(day = it).repeating(item.repeat.takeIf { _ -> it != null }) }) { choosing = Choosing.DAY }
            }
            RepeatRow(item.repeat, item.day) { repeating = true }
        }
        CaptureItemType.EVENT -> Column(Modifier.padding(top = T.Space2)) {
            EventRows(item.span, calendar, writable, today, onAllDay = { item = item.copy(span = item.span.copy(allDay = it)) }) { choosing = it }
        }
        CaptureItemType.NOTE -> Unit
    }

    BoxWithConstraints(Modifier.padding(top = if (event) T.Space2 else T.Space5)) {
        val half = (maxWidth - T.Space2) / 2
        Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
            SecondaryButton(
                "Add another",
                {
                    onAdd(item, false)
                    item = item.another()
                    added = true
                },
                enabled = ready,
                // Wider where the text is large.
                modifier = Modifier.widthIn(min = half),
            )
            PrimaryButton("Add", finish, enabled = ready, modifier = Modifier.weight(1f))
        }
    }
}

/** When a task is for. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayChoice(day: LocalDate?, today: LocalDate, onChange: (LocalDate?) -> Unit, onChoose: () -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        val tomorrow = today.plusDays(1)
        Chip("Backlog", day == null) { onChange(null) }
        Chip("Today", day == today) { onChange(today) }
        Chip("Tomorrow", day == tomorrow) { onChange(tomorrow) }
        if (day == null || day == today || day == tomorrow) IconChip(Icons.Calendar, "Pick a day", onChoose) else Chip(shortDay(day, today), true) { onChoose() }
    }
}
