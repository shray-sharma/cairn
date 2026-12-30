package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.maxLengthTrim
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import app.cairn.android.CairnJson
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.TaskRepeat
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.data.QueuedOp
import app.cairn.android.today.NewItem
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.done
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import app.cairn.android.ui.CairnTokens as T

/** Which list a task was tapped in. */
enum class Place { PICK, BACKLOG, GOAL, STEP, REPEATING }

enum class TaskMove { PIN, BACKLOG, GOALS, SKIP, DELETE }

/** Picked again after rolling over this often, a task asks first (SPEC 4.8). */
const val ROLLED_ASK_AT = 3

const val TITLE_MAX = 200
const val NOTE_MAX = 4000

/** The task sheet: [task] as it was opened, and what's been changed in it since. */
data class OpenTask(
    val task: Task,
    val place: Place,
    val title: String = task.title,
    val note: String = task.description.orEmpty(),
    /** One of today's picks. */
    val picked: Boolean = place == Place.PICK,
    /** The day it's planned for. */
    val day: LocalDate? = task.scheduledDate?.let(LocalDate::parse),
    val repeat: TaskRepeat? = task.repeat,
) {
    /** A finished task only has its name and note left to change. */
    val movable get() = place != Place.STEP && !task.done

    /** Picking it again asks Keep, Move to Goals or Delete first. */
    val asks get() = picked && place == Place.BACKLOG && task.rolledCount >= ROLLED_ASK_AT

    /** The task with its name and note as typed. An emptied name keeps the old one. */
    fun edited() = task.copy(
        title = if (title == task.title) title else title.trim().ifEmpty { task.title },
        description = if (note == task.description.orEmpty()) task.description else note.trim().ifEmpty { null },
    )

    /** The task as Skip this time saves it, before it skips. */
    fun skipping() = edited().copy(scheduledDate = day?.toString(), repeat = repeat)

    /** What Done (no [move]) or one of the moves changes. Deleting isn't here: it has an Undo. */
    fun changes(move: TaskMove?, today: String): List<QueuedOp> {
        val unpick = TaskEdits.unpick(task.id, today).takeIf { place == Place.PICK }
        return when (move) {
            TaskMove.BACKLOG -> listOfNotNull(
                // Out of today means no day at all, as on the desktop. A repeating one
                // keeps its day, or it would never be due again.
                TaskEdits.change(
                    task,
                    edited().copy(
                        status = TaskStatus.OPEN,
                        scheduledDate = task.scheduledDate?.takeIf { place != Place.PICK || repeat != null },
                        repeat = repeat,
                    ),
                ),
                unpick,
            )
            TaskMove.GOALS -> listOfNotNull(TaskEdits.change(task, edited().copy(status = TaskStatus.SOMEDAY)))
            TaskMove.DELETE -> emptyList()
            TaskMove.SKIP -> skipping().let { listOfNotNull(TaskEdits.change(task, it), TaskEdits.skip(task.id, it.scheduledDate, today)) }
            TaskMove.PIN, null -> {
                val dated = day != null && day.toString() != task.scheduledDate
                val after = edited().copy(
                    scheduledDate = if (asks) task.scheduledDate else day?.toString(),
                    starred = task.starred != (move == TaskMove.PIN),
                    // A goal given a day isn't one any more.
                    status = if (place == Place.GOAL && (picked || dated)) TaskStatus.OPEN else task.status,
                    repeat = repeat,
                )
                listOfNotNull(
                    TaskEdits.change(task, after),
                    if (picked) TaskEdits.pick(task.id, today).takeIf { place != Place.PICK && !asks } else unpick,
                )
            }
        }
    }

    companion object {
        /** Keeps what was changed when the phone is turned, for a sheet over the home screen. */
        fun saver(task: Task, place: Place) = listSaver<OpenTask, Any>(
            save = {
                listOf(it.title, it.note, it.picked, it.day?.toString().orEmpty(), it.repeat?.let { r -> CairnJson.encodeToString(TaskRepeat.serializer(), r) }.orEmpty())
            },
            restore = { (title, note, picked, day, repeat) ->
                OpenTask(
                    task,
                    place,
                    title as String,
                    note as String,
                    picked as Boolean,
                    (day as String).ifEmpty { null }?.let(LocalDate::parse),
                    (repeat as String).ifEmpty { null }?.let { CairnJson.decodeFromString(TaskRepeat.serializer(), it) },
                )
            },
        )
    }
}

/** What an answer to Keep, Move to Goals or Delete changes. Deleting isn't here: it has an Undo. */
fun rolledAnswer(task: Task, move: TaskMove?, today: String): List<QueuedOp> = when (move) {
    TaskMove.DELETE -> emptyList()
    TaskMove.SKIP -> listOf(TaskEdits.skip(task.id, task.scheduledDate, today))
    TaskMove.GOALS -> listOfNotNull(TaskEdits.change(task, task.copy(status = TaskStatus.SOMEDAY)))
    else -> listOf(TaskEdits.keep(task.id), TaskEdits.pick(task.id, today))
}

/** A task just deleted or [skipped], and where it was: Undo puts it back. */
data class DeletedTask(val task: Task, val picked: Boolean, val before: String?, val skipped: Boolean = false) {
    val said get() = if (skipped) "Skipped" else "Deleted"

    fun restored(today: String) = if (skipped) {
        // Its day back, and its place among the picks.
        listOfNotNull(TaskEdits.change(task.copy(scheduledDate = null), task), TaskEdits.pick(task.id, today, before).takeIf { picked })
    } else {
        TaskEdits.restore(task, today, picked, before)
    }

    companion object {
        /** [picks]: today's, before it was deleted. */
        fun of(task: Task, picks: List<Task>): DeletedTask {
            val at = picks.indexOfFirst { it.id == task.id }
            val next = picks.getOrNull(at + 1)?.takeIf { at >= 0 && it.done == task.done }
            return DeletedTask(task, picked = at >= 0, before = next?.id)
        }
    }
}

/** What's being done to a task or an event. */
data class TaskEditing(
    val open: OpenTask? = null,
    /** The event whose sheet is open, as it was when it was tapped. */
    val event: CalendarEvent? = null,
    /** The task whose Keep, Move to Goals or Delete question is showing. */
    val asking: String? = null,
    val deleted: DeletedTask? = null,
    /** The add sheet is open, starting from this. */
    val adding: NewItem? = null,
    /** Just added, and not on the screen. */
    val added: NewItem? = null,
)

class SheetActions(
    val onChange: ((OpenTask) -> OpenTask) -> Unit,
    /** Saves and closes: Done, a move, or swiping the sheet away. */
    val onClose: (TaskMove?) -> Unit,
    /** Closes without saving. */
    val onCancel: () -> Unit,
)

/** A sheet from the bottom, over the screen. [content] gets a way to slide it out before acting. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BottomSheet(onDismiss: () -> Unit, content: @Composable ColumnScope.(leave: (() -> Unit) -> Unit) -> Unit) {
    val state = rememberBottomSheetState(SheetValue.Hidden, enabledValues = setOf(SheetValue.Hidden, SheetValue.Expanded))
    val scope = rememberCoroutineScope()
    val shape = RoundedCornerShape(topStart = T.RadiusXl, topEnd = T.RadiusXl)
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = state,
        shape = shape,
        containerColor = MaterialTheme.colorScheme.surfaceContainer,
        contentColor = MaterialTheme.colorScheme.onSurface,
        scrimColor = T.BgSunken.copy(alpha = 0.62f),
        dragHandle = { SheetTop() },
    ) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(start = T.Space5, end = T.Space5, bottom = T.Space5)) {
            content { then -> scope.launch { state.hide() }.invokeOnCompletion { then() } }
        }
    }
}

/** The handle, under a line along the sheet's rounded top edge. */
@Composable
private fun SheetTop() {
    val line = CairnTheme.colors.borderStrong
    Box(
        contentAlignment = Alignment.TopCenter,
        modifier = Modifier.fillMaxWidth().drawBehind {
            val width = 1.dp.toPx()
            val radius = T.RadiusXl.toPx()
            clipRect(bottom = radius) {
                drawRoundRect(
                    line,
                    topLeft = Offset(width / 2, width / 2),
                    size = Size(size.width - width, radius * 3),
                    cornerRadius = CornerRadius(radius - width / 2),
                    style = Stroke(width),
                )
            }
        },
    ) {
        Box(Modifier.padding(top = 10.dp, bottom = T.Space3).size(36.dp, 4.dp).background(line, CircleShape))
    }
}

/** A picker's name in the sheet, and the way back. */
@Composable
fun SheetTitle(title: String, cancel: String, onCancel: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).semantics { heading() })
        Box(Modifier.offset(x = T.Space3)) { QuietIconButton(Icons.X, cancel, onCancel) }
    }
}

/** Opens the keyboard for a field of the sheet, if [ask]. [onFocused]: it has, so it needn't be asked for again. */
@Composable
fun rememberFocus(ask: Boolean, onFocused: () -> Unit): FocusRequester {
    val focus = remember { FocusRequester() }
    val window = LocalWindowInfo.current
    LaunchedEffect(Unit) {
        if (!ask) return@LaunchedEffect
        // It doesn't open before the sheet's window has the focus.
        snapshotFlow { window.isWindowFocused }.first { it }
        focus.requestFocus()
        onFocused()
    }
    return focus
}

/** A task's name, note, day and moves (SPEC 4.13). */
@Composable
fun TaskSheet(open: OpenTask, today: LocalDate, actions: SheetActions) = BottomSheet({ actions.onClose(null) }) { leave ->
    var choosingDay by rememberSaveable { mutableStateOf(false) }
    var repeating by rememberSaveable { mutableStateOf(false) }
    if (repeating) {
        RepeatPage(
            open.repeat,
            open.day ?: today.takeIf { open.picked },
            today,
            onSet = { rule, next ->
                actions.onChange { if (rule == null) it.copy(repeat = null) else it.copy(repeat = rule, picked = next == today, day = next) }
                repeating = false
            },
            onBack = { repeating = false },
        )
        return@BottomSheet
    }
    if (choosingDay) {
        BackHandler { choosingDay = false }
        DayPicker(open.day.takeIf { !open.picked }, today) { day ->
            // A repeating task's rhythm counts from its day, so today is written too.
            actions.onChange { if (day == today) it.copy(picked = true, day = day.takeIf { _ -> it.repeat != null }) else it.copy(picked = false, day = day) }
            choosingDay = false
        }
        return@BottomSheet
    }

    Row(verticalAlignment = Alignment.CenterVertically) {
        TitleField(open.title, { text -> actions.onChange { it.copy(title = text) } }, Modifier.weight(1f))
        Box(Modifier.offset(x = T.Space3)) { QuietIconButton(Icons.X, "Cancel", { leave(actions.onCancel) }) }
    }
    Column(verticalArrangement = Arrangement.spacedBy(T.Space3), modifier = Modifier.padding(vertical = T.Space2)) {
        OutlinedTextField(
            value = open.note,
            onValueChange = { text -> if (text.length <= NOTE_MAX) actions.onChange { it.copy(note = text) } },
            placeholder = { Text("Add a note", style = MaterialTheme.typography.bodyLarge) },
            textStyle = MaterialTheme.typography.bodyLarge,
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
            minLines = 2,
            maxLines = 8,
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Note" },
        )
        if (open.movable) Labeled("Day") { DayChips(open, today, actions.onChange) { choosingDay = true } }
        if (open.movable && open.place != Place.GOAL) RepeatRow(open.repeat, open.day) { repeating = true }
    }

    HorizontalDivider(color = CairnTheme.colors.divider, modifier = Modifier.padding(vertical = T.Space2))
    val move = { to: TaskMove -> { leave { actions.onClose(to) } } }
    val place = open.place.takeIf { open.movable }
    val repeats = open.repeat != null && place != null && place != Place.GOAL
    if (repeats) ActionRow(Icons.SkipForward, "Skip this time", move(TaskMove.SKIP))
    // Picks keep the order they're dragged into, so a pin means nothing there.
    if (place == Place.BACKLOG || place == Place.GOAL) {
        if (open.task.starred) ActionRow(Icons.PinOff, "Unpin", move(TaskMove.PIN)) else ActionRow(Icons.Pin, "Pin", move(TaskMove.PIN))
    }
    if (place == Place.PICK || place == Place.GOAL) ActionRow(Icons.Undo, "Move to backlog", move(TaskMove.BACKLOG))
    if ((place == Place.PICK || place == Place.BACKLOG) && !repeats) ActionRow(Icons.Flag, "Move to Goals", move(TaskMove.GOALS))
    ActionRow(Icons.Trash, "Delete", move(TaskMove.DELETE))
    PrimaryButton("Done", { leave { actions.onClose(null) } }, modifier = Modifier.fillMaxWidth().padding(top = T.Space3))
}

/** A name wraps, but it's one line of text: a pasted line break becomes a space. */
private val OneLine = InputTransformation {
    for (i in 0 until length) if (charAt(i) == '\n') replace(i, i + 1, " ")
}

/** The sheet's title is the task's name, edited in place. */
@Composable
private fun TitleField(title: String, onChange: (String) -> Unit, modifier: Modifier) {
    val focus = LocalFocusManager.current
    val text = rememberTextFieldState(title)
    LaunchedEffect(text) { snapshotFlow { text.text.toString() }.collect(onChange) }
    BasicTextField(
        text,
        inputTransformation = OneLine.maxLengthTrim(TITLE_MAX),
        textStyle = MaterialTheme.typography.titleLarge.copy(color = MaterialTheme.colorScheme.onSurface),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
        onKeyboardAction = { focus.clearFocus() },
        lineLimits = TextFieldLineLimits.MultiLine(maxHeightInLines = 4),
        modifier = modifier.padding(vertical = T.Space2).semantics { contentDescription = "Name" },
    )
}

/** Where the task goes. Tapping the chosen one again leaves it without a day. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayChips(open: OpenTask, today: LocalDate, onChange: ((OpenTask) -> OpenTask) -> Unit, onChoose: () -> Unit) {
    val tomorrow = today.plusDays(1)
    val day = open.day.takeIf { !open.picked }
    fun set(picked: Boolean, day: LocalDate?) = onChange {
        it.copy(
            picked = picked,
            day = day ?: today.takeIf { _ -> picked && it.repeat != null },
            // Left without a day, it stops repeating.
            repeat = it.repeat.takeIf { _ -> picked || day != null },
        )
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        Chip("Today", open.picked) { set(picked = it, day = null) }
        Chip("Tomorrow", day == tomorrow) { on -> set(picked = false, day = tomorrow.takeIf { on }) }
        val other = day?.takeIf { it != tomorrow }
        Chip(other?.let { shortDay(it, today) } ?: "Pick a day", other != null) { on -> if (on) onChoose() else set(picked = false, day = null) }
    }
}

/** "Wed Dec 16" */
private val dayOfYear = DateTimeFormatter.ofPattern("EEE MMM d", Locale.US)
private val dayAndYear = DateTimeFormatter.ofPattern("EEE MMM d yyyy", Locale.US)

/** "Fri Dec 18", with the year when it isn't this one: next December's would look like this week's. */
fun shortDay(day: LocalDate, today: LocalDate): String = day.format(if (day.year == today.year) dayOfYear else dayAndYear)

@Composable
private fun ActionRow(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp),
    ) {
        Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.Space5))
        Text(label, style = MaterialTheme.typography.bodyLarge)
    }
}
