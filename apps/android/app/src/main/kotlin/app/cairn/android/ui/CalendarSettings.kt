package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.ui.CairnTokens as T

/**
 * Which Google calendars show, and which of them are for work. They're connected on the [server]'s
 * PC (SPEC 4.10): Google sends the sign-in back to the PC it was made on.
 */
@Composable
fun CalendarSettings(status: CalendarStatus, server: String, onChange: (id: String, changes: CalendarChanges) -> Unit) = SettingsList {
    val expired = status.connected && status.needsReauth
    if (!status.connected || expired) {
        item {
            Panel(Modifier.padding(bottom = T.Space5)) {
                StatusHead(Icons.Calendar, "Google Calendar", accent = false) {
                    if (expired) Problem("Google sign-in expired") else StatusLine("Not connected")
                    StatusLine(if (expired) "Reconnect it on $server." else "Connect it on $server.")
                }
            }
        }
    }
    if (!status.connected || status.calendars.isEmpty()) return@SettingsList
    item {
        Group("Show events from") {
            Panel {
                status.calendars.forEachIndexed { n, calendar ->
                    if (n > 0) RowDivider()
                    CalendarRow(calendar) { onChange(calendar.id, it) }
                }
            }
            if (status.calendars.any { it.selected }) FieldLabel("Hide work hides the calendars marked Work.")
        }
    }
}

@Composable
private fun CalendarRow(calendar: CalendarSource, onChange: (CalendarChanges) -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
    modifier = Modifier
        .fillMaxWidth()
        .toggleable(calendar.selected, role = Role.Checkbox) { onChange(CalendarChanges(selected = it)) }
        .heightIn(min = 60.dp)
        .padding(start = T.Space4, end = T.Space3, top = T.Space2, bottom = T.Space2),
) {
    Tickbox(calendar.selected)
    Column(Modifier.weight(1f)) {
        Text(calendar.name, style = MaterialTheme.typography.titleMedium)
        if (calendar.busyOnly) FieldLabel("Busy times only")
    }
    if (calendar.selected) Chip("Work", calendar.work) { onChange(CalendarChanges(work = it)) }
}
