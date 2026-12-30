package app.cairn.android.today

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.os.Bundle
import android.widget.Toast as SystemToast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.lifecycleScope
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.Task
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.data.QueuedOp
import app.cairn.android.settings.EVERYTHING
import app.cairn.android.settings.LocalExtras
import app.cairn.android.settings.extras
import app.cairn.android.ui.AddSheet
import app.cairn.android.ui.BottomSheet
import app.cairn.android.ui.CairnTheme
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.ui.DeletedTask
import app.cairn.android.ui.EventSheet
import app.cairn.android.ui.OpenTask
import app.cairn.android.ui.Place
import app.cairn.android.ui.RolledItem
import app.cairn.android.ui.SheetActions
import app.cairn.android.ui.TaskMove
import app.cairn.android.ui.TaskSheet
import app.cairn.android.ui.Toast
import app.cairn.android.ui.opens
import app.cairn.android.ui.rolledAnswer
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/** A sheet over the home screen, opened from a widget (SPEC 4.11). */
abstract class SheetActivity : ComponentActivity() {
    /** Empty until what's on the phone is read. */
    private var sheet: (@Composable () -> Unit)? by mutableStateOf(null)

    private var extras by mutableStateOf(EVERYTHING)

    /** Changes are saved in the order they were made, all before this closes. */
    private val saving = Mutex()

    /** The sheet for today, or null when there's nothing to show. */
    protected abstract fun sheetFor(source: DaySource?, today: LocalDate): (@Composable () -> Unit)?

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        lifecycleScope.launch {
            val source = DaySource.load(this@SheetActivity)
            val today = source?.let { LocalDate.parse(CheckinEngine.currentLogicalDate(it.schedule, System.currentTimeMillis())) } ?: LocalDate.now()
            extras = extras(this@SheetActivity)
            sheet = sheetFor(source, today)
            if (sheet == null) finish()
        }
        setContent {
            CairnTheme { CompositionLocalProvider(LocalExtras provides extras) { sheet?.invoke() } }
        }
    }

    protected fun save(changes: List<QueuedOp>, then: () -> Unit) {
        lifecycleScope.launch {
            saving.withLock { Today.save(this@SheetActivity, changes) }
            then()
        }
    }
}

/** The add sheet, from a widget's +. */
class AddActivity : SheetActivity() {
    override fun sheetFor(source: DaySource?, today: LocalDate): @Composable () -> Unit {
        val now = LocalDateTime.now()
        val blank = if (intent.getBooleanExtra(EVENT, false)) NewItem.event(now, today, today) else NewItem.blank(now)
        return { AddSheet(blank, today, source?.calendars.orEmpty(), { item, last -> add(item, last, today) }, ::finish) }
    }

    private fun add(item: NewItem, last: Boolean, today: LocalDate) = save(item.changes(today, ZoneId.systemDefault())) {
        if (last) {
            SystemToast.makeText(this, "Added", SystemToast.LENGTH_SHORT).show()
            finish()
        }
    }

    companion object {
        private const val EVENT = "event"

        /** Starts as an [event], or as a task. */
        fun intent(context: Context, event: Boolean): Intent = Intent(context, AddActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            .putExtra(EVENT, event)
    }
}

/** A task's sheet, from the Today widget. What the app then shows on Today comes here after it: the rolled-over question, and Undo. */
class TaskActivity : SheetActivity() {
    private var asking: Task? by mutableStateOf(null)
    private var deleted: DeletedTask? by mutableStateOf(null)

    override fun sheetFor(source: DaySource?, today: LocalDate): (@Composable () -> Unit)? {
        val date = today.toString()
        val tasks = source?.tasks(date) ?: return null
        val id = intent.getStringExtra(TASK)
        // It can be gone since the widget was drawn.
        val (task, place) = tasks.picks.firstOrNull { it.id == id }?.let { it to Place.PICK }
            ?: tasks.backlog.firstOrNull { it.id == id }?.let { it to Place.BACKLOG }
            ?: return null
        fun delete() {
            val gone = DeletedTask.of(task, tasks.picks)
            save(listOfNotNull(TaskEdits.delete(task))) { deleted = gone }
        }
        fun skip(skipped: Task, changes: List<QueuedOp>) {
            val gone = DeletedTask.of(skipped, tasks.picks).copy(skipped = true)
            save(changes) { deleted = gone }
        }
        return {
            val gone = deleted
            val rolled = asking
            when {
                gone != null -> Undo(gone) { save(gone.restored(date), ::finish) }
                rolled != null -> BottomSheet(::finish) { leave ->
                    RolledItem(rolled) { _, move ->
                        leave {
                            when (move) {
                                TaskMove.DELETE -> delete()
                                TaskMove.SKIP -> skip(rolled, rolledAnswer(rolled, move, date))
                                else -> save(rolledAnswer(rolled, move, date), ::finish)
                            }
                        }
                    }
                }
                else -> OpenSheet(task, place, today, ::delete, ::skip)
            }
        }
    }

    @Composable
    private fun OpenSheet(task: Task, place: Place, today: LocalDate, delete: () -> Unit, skip: (Task, List<QueuedOp>) -> Unit) {
        var open by rememberSaveable(stateSaver = OpenTask.saver(task, place)) { mutableStateOf(OpenTask(task, place)) }
        TaskSheet(
            open,
            today,
            SheetActions(
                onChange = { change -> open = change(open) },
                onClose = { move ->
                    val asks = open.asks && (move == null || move == TaskMove.PIN)
                    when (move) {
                        TaskMove.DELETE -> delete()
                        TaskMove.SKIP -> skip(open.skipping(), open.changes(move, today.toString()))
                        else -> save(open.changes(move, today.toString())) { if (asks) asking = task else finish() }
                    }
                },
                onCancel = ::finish,
            ),
        )
    }

    /** As in the app, at the bottom of the home screen. A tap anywhere else ends it. */
    @Composable
    private fun Undo(gone: DeletedTask, undo: () -> Unit) = Box(
        contentAlignment = Alignment.BottomCenter,
        modifier = Modifier
            .fillMaxSize()
            .clickable(interactionSource = null, indication = null, onClick = ::finish)
            .navigationBarsPadding()
            .padding(T.Space4),
    ) {
        Toast(gone, gone.said, onGone = ::finish, action = "Undo", onAction = undo)
    }

    companion object {
        private const val TASK = "task"

        /** Opens the task [id], in place of one that was left open. */
        fun intent(context: Context, id: String): Intent = Intent(context, TaskActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            .putExtra(TASK, id)
    }
}

/** An event's sheet, from the Agenda widget. */
class EventActivity : SheetActivity() {
    override fun sheetFor(source: DaySource?, today: LocalDate): (@Composable () -> Unit)? {
        // It can be gone since the widget was drawn.
        val event = source?.event(intent.getStringExtra(CALENDAR).orEmpty(), intent.getStringExtra(EVENT).orEmpty())
        if (event?.opens != true) return null
        return { EventSheet(event, source.calendars, today) { change -> save(listOfNotNull(change), ::finish) } }
    }

    companion object {
        private const val CALENDAR = "calendar"
        private const val EVENT = "event"

        /** Opens [event], in place of one that was left open. */
        fun intent(context: Context, event: CalendarEvent): Intent = Intent(context, EventActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)
            .putExtra(CALENDAR, event.calendarId)
            .putExtra(EVENT, event.id)
    }
}
