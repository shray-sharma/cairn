package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlexBox
import androidx.compose.foundation.layout.FlexJustifyContent
import androidx.compose.foundation.layout.FlexWrap
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.Task
import app.cairn.android.today.EventRow
import app.cairn.android.today.done
import app.cairn.android.today.timeOn
import app.cairn.android.ui.CairnTokens as T

// What the tabs share: their headers, and what Today and the calendar both list.

/** At the top right of a tab: what the tab adds, then Settings. */
@Composable
fun HeaderIcons(onSettings: () -> Unit, more: @Composable () -> Unit = {}) {
    // The gear's edge is on the margin.
    Row(Modifier.offset(x = T.Space3)) {
        more()
        QuietIconButton(Icons.Settings, "Settings", onSettings)
    }
}

/** The top of a tab that has only its name there, and [more] beside the gear. */
@Composable
fun TabHeader(title: String, onSettings: () -> Unit, modifier: Modifier = Modifier, more: @Composable () -> Unit = {}) =
    Row(verticalAlignment = Alignment.CenterVertically, modifier = modifier.padding(top = T.Space2).fillMaxWidth().heightIn(min = 48.dp)) {
        Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.weight(1f).semantics { heading() })
        HeaderIcons(onSettings, more)
    }

/** An event: past ones fade, and the current or next one is outlined with its timing. A tap opens its sheet. */
@Composable
fun EventItem(row: EventRow, onOpen: (CalendarEvent) -> Unit) {
    val shape = MaterialTheme.shapes.medium
    val colors = MaterialTheme.colorScheme
    Row(
        horizontalArrangement = Arrangement.spacedBy(T.Space3),
        modifier = Modifier
            .fillMaxWidth()
            .alpha(if (row.past) 0.5f else 1f)
            .background(colors.secondaryContainer, shape)
            .border(1.dp, if (row.timing != null) colors.onSecondaryContainer else Color.Transparent, shape)
            .clip(shape)
            .then(if (row.event.opens) Modifier.clickable(onClickLabel = "Open", role = Role.Button) { onOpen(row.event) } else Modifier)
            .padding(horizontal = T.Space3, vertical = 11.dp)
            .semantics(mergeDescendants = true) {},
    ) {
        Text(
            row.event.timeOn(row.date),
            style = MaterialTheme.typography.bodyMedium,
            color = colors.onSecondaryContainer,
            modifier = Modifier.widthIn(min = 68.dp).alignByBaseline(),
        )
        Column(modifier = Modifier.weight(1f).alignByBaseline()) {
            Text(row.event.title, style = MaterialTheme.typography.titleMedium)
            row.timing?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = colors.onSecondaryContainer) }
        }
    }
}

/** A task's circle and name: the circle ticks it, and a tap on the rest opens its sheet. */
@Composable
fun TaskLine(
    task: Task,
    onTick: (Boolean) -> Unit,
    onOpen: () -> Unit,
    onPick: (() -> Unit)? = null,
    pinned: Boolean = false,
    compact: Boolean = false,
    /** At the right of the name. */
    end: @Composable () -> Unit = { RepeatMark(task) },
    below: @Composable () -> Unit = {},
) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        TickCircle(task.done, task.title, onTick)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(T.Space2),
            modifier = Modifier
                .weight(1f)
                .clickable(onClickLabel = "Edit", role = Role.Button, onClick = onOpen)
                .semantics { if (pinned) stateDescription = "Pinned" }
                .padding(top = 13.dp, bottom = 13.dp, end = if (onPick == null) T.Space3 else 0.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(
                    task.title,
                    style = if (compact) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.titleMedium,
                    color = if (task.done) CairnTheme.colors.textSubtle else MaterialTheme.colorScheme.onSurface,
                    textDecoration = if (task.done) TextDecoration.LineThrough else null,
                )
                below()
            }
            end()
        }
        if (onPick != null) QuietIconButton(Icons.ListPlus, "Pick", onPick)
    }
}

/** A task that keeps rolling over, picked once more: is it one for today at all (SPEC 4.8)? */
@Composable
fun RolledItem(task: Task, onAnswer: (Task, TaskMove?) -> Unit) {
    Column(
        verticalArrangement = Arrangement.spacedBy(T.Space1),
        modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainer, MaterialTheme.shapes.medium)
            .padding(T.Space3),
    ) {
        Text(task.title, style = MaterialTheme.typography.titleMedium)
        FieldLabel("Rolled over ${task.rolledCount} times.")
        // The first two fill the line. Where the text is large, Delete goes below them.
        FlexBox(
            config = {
                wrap(FlexWrap.Wrap)
                justifyContent(FlexJustifyContent.End)
                gap(T.Space2)
            },
            modifier = Modifier.fillMaxWidth().padding(top = T.Space1),
        ) {
            SecondaryButton("Keep", { onAnswer(task, null) }, Modifier.flex { grow(1f) })
            if (task.repeat == null) {
                SecondaryButton("Move to Goals", { onAnswer(task, TaskMove.GOALS) }, Modifier.flex { grow(1f) })
            } else {
                SecondaryButton("Skip this time", { onAnswer(task, TaskMove.SKIP) }, Modifier.flex { grow(1f) })
            }
            QuietButton("Delete", { onAnswer(task, TaskMove.DELETE) }, tight = true)
        }
    }
}

@Composable
fun SecondaryLine(text: String) = Text(
    text,
    style = MaterialTheme.typography.bodyMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    maxLines = 2,
    overflow = TextOverflow.Ellipsis,
)

/** The circle that finishes a task: a 20 dp ring in a full touch target. */
@Composable
private fun TickCircle(done: Boolean, title: String, onChange: (Boolean) -> Unit) {
    val colors = CairnTheme.colors
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(48.dp)
            .clip(CircleShape)
            .toggleable(value = done, role = Role.Checkbox, onValueChange = onChange)
            .semantics { contentDescription = title },
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(T.Space5)
                .background(if (done) MaterialTheme.colorScheme.primaryContainer else Color.Transparent, CircleShape)
                .border(1.5.dp, if (done) colors.accentBorder else MaterialTheme.colorScheme.outline, CircleShape),
        ) {
            if (done) Icon(Icons.Check, contentDescription = null, tint = colors.accentStrong, modifier = Modifier.size(T.Space3))
        }
    }
}
