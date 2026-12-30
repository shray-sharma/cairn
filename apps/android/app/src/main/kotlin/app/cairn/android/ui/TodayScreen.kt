package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.Task
import app.cairn.android.today.DayView
import app.cairn.android.today.done
import app.cairn.android.today.monthAndDay
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

/** What sits around the day on Today: the line about syncing, alerts, and what needs setting up. */
data class TodayStatus(
    /** "Can't reach Cairn. …", or null while it can be reached. */
    val sync: String? = null,
    /** It only syncs at home, so not reaching the server is no news. */
    val homeOnly: Boolean = false,
    val alerts: List<String> = emptyList(),
    /** Check-ins can't arrive on time until a phone setting is changed. */
    val setupNeeded: Boolean = false,
    /** Journal entries still on the phone. */
    val entriesWaiting: Int = 0,
    val goalsFolded: Boolean = false,
    /** For today only: it's open again tomorrow, to pick from. */
    val backlogFolded: Boolean = false,
    /** Repeating starts folded. */
    val repeatingOpen: Boolean = false,
)

class TodayActions(
    val onSettings: () -> Unit,
    /** To what the phone has to allow. */
    val onSetup: () -> Unit,
    val onBasic: (String, Boolean) -> Unit,
    /** From the backlog to today's picks. */
    val onPick: (Task) -> Unit,
    /** A pick dragged to before another, or last. */
    val onMove: (id: String, before: String?) -> Unit,
    val onFoldGoals: (Boolean) -> Unit,
    val onFoldBacklog: (Boolean) -> Unit,
    val onFoldRepeating: (Boolean) -> Unit,
    /** The scratch note as typed, and the field left. */
    val onNote: (String) -> Unit,
    val onNoteLeft: () -> Unit,
    val tasks: TaskActions,
    val card: CardActions,
)

/** Today (SPEC 4.13): the whole day in one scroll, over [MainScreen]'s tab bar. */
@Composable
fun TodayScreen(
    day: DayView,
    card: OpenCard?,
    status: TodayStatus,
    /** The task whose rolled-over question is showing. */
    asking: String?,
    actions: TodayActions,
    /** The scratch note. */
    note: String,
    /** What the tab bar covers. */
    bottom: Dp,
    /** Changes when a check-in's notification is tapped: its card is at the top. */
    toTop: Int = 0,
) {
    val list = rememberLazyListState()
    LaunchedEffect(toTop) { if (toTop > 0) list.scrollToItem(0) }
    // Finished picks stay below the open ones, which are the ones to put in order.
    val reorder = rememberReorder(list, Place.PICK.key, day.picks.filter { !it.done }.map { it.id })
    val picks = reorder.shown(day.picks) { it.id }

    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize().statusBarsPadding().imePadding(),
        contentPadding = PaddingValues(start = T.Space4, end = T.Space4, top = T.Space2, bottom = bottom),
        verticalArrangement = Arrangement.spacedBy(T.Space2),
    ) {
        item("header") { Header(day, actions) }
        status.sync?.let { item("sync") { FieldLabel(it) } }
        if (status.entriesWaiting > 0) {
            item("entries") {
                FieldLabel(if (status.entriesWaiting == 1) "1 journal entry waiting to upload." else "${status.entriesWaiting} journal entries waiting to upload.")
            }
        }
        if (status.setupNeeded) item("setup") { SetupNeeded(actions.onSetup) }
        items(status.alerts) { Problem(it) }

        if (card != null) {
            item("checkin") {
                Box(Modifier.padding(vertical = T.Space1)) { CheckinCard(card, day.doneBasics, actions.onBasic, actions.card) }
            }
        }
        items(day.events, key = { "event-${it.event.calendarId}-${it.event.id}-${it.event.start}" }) { EventItem(it, actions.tasks.onOpenEvent) }

        if (!day.loaded) {
            item("empty") { FieldLabel("Nothing synced yet") }
            return@LazyColumn
        }
        section("Picks · ${day.picks.size}")
        if (picks.isEmpty()) item("no-picks") { FieldLabel("No picks") }
        val next = picks.firstOrNull { !it.done }?.id
        tasks(Place.PICK, picks) { task ->
            TaskItem(
                task,
                Place.PICK,
                day.date,
                actions,
                next = task.id == next,
                steps = day.steps[task.id].orEmpty(),
                reorder = reorder.takeIf { !task.done },
                order = picks.filter { !it.done }.map { it.id },
            )
        }

        // Right under the picks, which come from it.
        if (day.backlog.isEmpty()) {
            section("Backlog · 0")
            item("no-backlog") { FieldLabel("Nothing in the backlog") }
        } else {
            fun asks(task: Task) = task.id == asking && !task.done
            // A question isn't folded away.
            val folded = status.backlogFolded && day.backlog.none(::asks)
            item("backlog") { FoldTitle("Backlog · ${day.backlog.count { !it.done }}", folded, actions.onFoldBacklog) }
            if (!folded) {
                tasks(Place.BACKLOG, day.backlog) { task ->
                    if (asks(task)) RolledItem(task, actions.tasks.onRolled) else TaskItem(task, Place.BACKLOG, day.date, actions)
                }
            }
        }

        if (day.basics.isNotEmpty()) {
            section("Basics")
            item("basics") { BasicChips(day.basics, day.doneBasics, actions.onBasic) }
        }

        if (day.goals.isNotEmpty()) {
            item("goals") { FoldTitle("Goals · ${day.goals.count { !it.done }}", status.goalsFolded, actions.onFoldGoals) }
            if (!status.goalsFolded) tasks(Place.GOAL, day.goals) { TaskItem(it, Place.GOAL, day.date, actions) }
        }

        if (day.repeating.isNotEmpty()) {
            item("repeating") { FoldTitle("Repeating · ${day.repeating.size}", !status.repeatingOpen, actions.onFoldRepeating) }
            if (status.repeatingOpen) tasks(Place.REPEATING, day.repeating) { TaskItem(it, Place.REPEATING, day.date, actions) }
        }

        section("Note")
        item("note") { ScratchNote(note, actions) }
    }
}

/** The one note every device shares, kept until it's cleared (SPEC 4.9). */
@Composable
private fun ScratchNote(text: String, actions: TodayActions) = OutlinedTextField(
    value = text,
    onValueChange = actions.onNote,
    placeholder = { Text("Anything to keep in mind", style = MaterialTheme.typography.bodyLarge) },
    textStyle = MaterialTheme.typography.bodyLarge,
    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
    minLines = 3,
    modifier = Modifier.fillMaxWidth().onFocusChanged { if (!it.isFocused) actions.onNoteLeft() }.semantics { contentDescription = "Note" },
)

private fun LazyListScope.section(title: String) = item("section-${title.substringBefore(" ·")}") {
    Box(Modifier.padding(top = T.Space3).semantics { heading() }) { Overline(title) }
}

/** Before a task's id in its key in the list. */
private val Place.key get() = "$name-"

private fun LazyListScope.tasks(place: Place, tasks: List<Task>, row: @Composable LazyItemScope.(Task) -> Unit) =
    items(tasks, key = { place.key + it.id }) { row(it) }

@Composable
private fun Header(day: DayView, actions: TodayActions) {
    Row(modifier = Modifier.fillMaxWidth().padding(bottom = T.Space1)) {
        Column(modifier = Modifier.weight(1f)) {
            Box(Modifier.heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
                Text(
                    day.date.format(headerDate),
                    style = MaterialTheme.typography.headlineSmall,
                    modifier = Modifier.semantics { heading() },
                )
            }
            day.summary.takeIf { it.isNotEmpty() }?.let { FieldLabel(it) }
        }
        HeaderIcons(actions.onSettings)
    }
}

/** "Thu, Dec 17" */
val headerDate: DateTimeFormatter = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)

@Composable
private fun SetupNeeded(onOpen: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            "Check-ins need a phone setting changed",
            style = MaterialTheme.typography.bodyMedium,
            color = CairnTheme.colors.attention,
            modifier = Modifier.weight(1f),
        )
        QuietButton("Open", onClick = onOpen)
    }
}

/**
 * A task: its circle ticks it, a tap on the rest opens its sheet, and a long press lifts a pick to
 * move it. The next pick is outlined; a pinned task has a faint fill.
 */
@Composable
private fun LazyItemScope.TaskItem(
    task: Task,
    place: Place,
    today: LocalDate,
    actions: TodayActions,
    next: Boolean = false,
    steps: List<Task> = emptyList(),
    /** Set on the picks that can be moved, whose ids are [order]. */
    reorder: Reorder? = null,
    order: List<String> = emptyList(),
) {
    val shape = MaterialTheme.shapes.medium
    val surface = MaterialTheme.colorScheme.surfaceContainer
    val listed = place == Place.BACKLOG || place == Place.GOAL
    // Picks are in their own order, so a pin means nothing there (SPEC 4.2a).
    val pinned = listed && task.starred && !task.done
    val lifted = reorder?.lifted == task.id
    // A finger resting on a row to lift it isn't also a tap.
    fun ifStill(then: () -> Unit) {
        if (reorder?.lifted == null) then()
    }
    Column(
        modifier = slides(lifted)
            .then(if (reorder != null) Modifier.reorders(reorder, task.id, order, actions.onMove).moves(task.id, order, actions.onMove) else Modifier)
            .fillMaxWidth()
            .background(
                when {
                    lifted -> CairnTheme.colors.surfaceRaised
                    pinned -> lerp(surface, MaterialTheme.colorScheme.primaryContainer, 0.3f)
                    else -> surface
                },
                shape,
            )
            .border(1.dp, if (lifted) CairnTheme.colors.borderStrong else if (next) CairnTheme.colors.accentBorder else Color.Transparent, shape)
            .clip(shape)
            .padding(bottom = if (steps.isEmpty()) 0.dp else T.Space1),
    ) {
        TaskLine(
            task,
            onTick = { ifStill { actions.tasks.onTick(task, place, it) } },
            onOpen = { ifStill { actions.tasks.onOpen(task, place) } },
            onPick = if (place == Place.BACKLOG && !task.done) ({ actions.onPick(task) }) else null,
            pinned = pinned,
            end = {
                when {
                    // When it's next, where the others have their mark.
                    place == Place.REPEATING -> task.scheduledDate?.let {
                        Text(LocalDate.parse(it).format(monthAndDay), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    // In the backlog the mark is by the date.
                    place != Place.BACKLOG || task.done -> RepeatMark(task)
                }
            },
        ) {
            task.description?.takeIf { it.isNotBlank() }?.let { SecondaryLine(it) }
            val date = task.scheduledDate?.takeIf { listed }?.let { shortDay(LocalDate.parse(it), today) }
            if (place == Place.BACKLOG && !task.done && task.repeat != null) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    RepeatIcon("Repeats")
                    date?.let { SecondaryLine(it) }
                }
            } else {
                date?.let { SecondaryLine(it) }
            }
        }
        for (step in steps) {
            Box(Modifier.padding(start = T.Space8)) {
                TaskLine(
                    step,
                    onTick = { ifStill { actions.tasks.onTick(step, Place.STEP, it) } },
                    onOpen = { ifStill { actions.tasks.onOpen(step, Place.STEP) } },
                    compact = true,
                )
            }
        }
    }
}

/** A section's title that folds it away. */
@Composable
private fun FoldTitle(title: String, folded: Boolean, onFold: (Boolean) -> Unit) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(T.Space1),
        modifier = Modifier
            .clip(MaterialTheme.shapes.small)
            .clickable(role = Role.Button) { onFold(!folded) }
            .semantics {
                heading()
                stateDescription = if (folded) "Closed" else "Open"
            }
            // As far from what's above and below it as the other titles. A touch reaches past it.
            .padding(top = T.Space3),
    ) {
        Overline(title)
        Icon(
            if (folded) Icons.ChevronRight else Icons.ChevronDown,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(T.SizeIcon),
        )
    }
}
