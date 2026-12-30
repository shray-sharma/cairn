package app.cairn.android.ui

import android.content.Context
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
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
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.core.net.toUri
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.data.QueuedOp
import app.cairn.android.today.EventEdits
import app.cairn.android.today.EventForm
import app.cairn.android.today.EventSpan
import app.cairn.android.today.writable
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import app.cairn.android.ui.CairnTokens as T

private const val EVENT_TITLE_MAX = 500

/** Busy blocks have nothing more to show, and nothing to open. */
val CalendarEvent.opens get() = !busyOnly || htmlLink != null

/**
 * An event (SPEC 4.13): its title, day, times and calendar to change, or what's known of one that's
 * only changed in Google Calendar. [onClose] gets what was changed, if anything.
 */
@Composable
fun EventSheet(event: CalendarEvent, calendars: List<CalendarSource>, today: LocalDate, onClose: (QueuedOp?) -> Unit) =
    BottomSheet({ onClose(null) }) { leave ->
        val close = { change: QueuedOp? -> leave { onClose(change) } }
        if (event.editable) Edit(event, calendars.writable(), today, close) else Details(event, calendars, today, close)
    }

@Composable
private fun Head(title: String, onClose: () -> Unit) = Row(verticalAlignment = Alignment.CenterVertically) {
    Text(
        title,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.weight(1f).semantics { heading() },
    )
    Box(Modifier.offset(x = T.Space3)) { QuietIconButton(Icons.X, "Cancel", onClose) }
}

@Composable
private fun ColumnScope.Edit(event: CalendarEvent, calendars: List<CalendarSource>, today: LocalDate, close: (QueuedOp?) -> Unit) {
    val zone = ZoneId.systemDefault()
    val before = rememberSaveable { EventForm.of(event, LocalDateTime.now(), zone) }
    var form by rememberSaveable { mutableStateOf(before) }
    var choosing by rememberSaveable { mutableStateOf<Choosing?>(null) }
    var deleting by rememberSaveable { mutableStateOf(false) }
    val calendar = calendars.named(form.calendarId)

    choosing?.let { what ->
        BackHandler { choosing = null }
        fun chose(next: EventForm) {
            form = next
            choosing = null
        }
        // An event that's over can be put right too.
        EventPicker(what, form.span, calendar, calendars, today, from = LocalDate.ofEpochDay(0), { chose(form.copy(span = it)) }, { chose(form.copy(calendarId = it.id)) }) { choosing = null }
        return
    }

    Head("Edit event") { close(null) }
    val focus = LocalFocusManager.current
    OutlinedTextField(
        value = form.title,
        onValueChange = { text -> if (text.length <= EVENT_TITLE_MAX) form = form.copy(title = text.replace('\n', ' ')) },
        placeholder = { Text("Title", style = MaterialTheme.typography.titleMedium) },
        textStyle = MaterialTheme.typography.titleMedium,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
        maxLines = 4,
        modifier = Modifier.fillMaxWidth().padding(bottom = T.Space2).semantics { contentDescription = "Title" },
    )
    EventRows(form.span, calendar, calendars, today, onAllDay = { form = form.copy(span = form.span.copy(allDay = it)) }, movable = !event.recurring) { choosing = it }
    if (event.recurring) Box(Modifier.padding(top = T.Space2)) { FieldLabel("Changes this event only.") }

    val below = Modifier.padding(top = T.Space4)
    if (deleting) {
        Ask("Delete the event?", { close(EventEdits.delete(event)) }, { deleting = false }, below)
    } else {
        Footer({ OpenInGoogle(event, close) }, below) {
            QuietButton("Delete", { deleting = true }, tight = true)
            PrimaryButton("Save", { close(EventEdits.change(event, before, form, zone)) }, enabled = form.title.isNotBlank())
        }
    }
}

@Composable
private fun Details(event: CalendarEvent, calendars: List<CalendarSource>, today: LocalDate, close: (QueuedOp?) -> Unit) {
    val span = EventSpan.of(event, LocalDateTime.now(), ZoneId.systemDefault())
    Head("Event") { close(null) }
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        Text(event.title, style = MaterialTheme.typography.titleLarge)
        FieldLabel(listOfNotNull(span.text(today), calendars.firstOrNull { it.id == event.calendarId }?.name).joinToString(" · "))
    }
    Footer({ OpenInGoogle(event, close) }, Modifier.padding(top = T.Space4))
}

/** An event that was just added has no page there yet. */
@Composable
private fun OpenInGoogle(event: CalendarEvent, close: (QueuedOp?) -> Unit) {
    val context = LocalContext.current
    val link = event.htmlLink?.takeIf(::isCalendarLink) ?: return
    QuietButton(
        "Google",
        {
            context.open(link)
            close(null)
        },
        Modifier.offset(x = -T.Space3).semantics { contentDescription = "Open in Google Calendar" },
        tight = true,
        icon = Icons.ExternalLink,
    )
}

/** As the desktop's, apps/desktop/src-tauri/src/main.rs: nothing else is opened. */
private fun isCalendarLink(link: String) = listOf("https://www.google.com/calendar/", "https://calendar.google.com/").any { link.startsWith(it) }

/** In the Google Calendar app, or the browser. A phone with neither stays here. */
private fun Context.open(link: String) {
    runCatching { startActivity(Intent(Intent.ACTION_VIEW, link.toUri())) }
}
