package app.cairn.android.today

import android.content.Context
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.checkin.QueueWorker
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp
import app.cairn.android.widget.Widgets
import java.time.Instant
import java.time.LocalDate

/** One day of the widget's upcoming events. */
data class AgendaDay(val date: LocalDate, val events: List<CalendarEvent>)

/**
 * What the widgets show of the coming days (SPEC 4.11), and the writes the widgets and the app make
 * to tasks, queued like check-in answers.
 */
object Today {
    /** How many days of events the widget shows, today included. */
    const val UPCOMING_DAYS = 14

    /**
     * Days from [today] on that still have events, in the server's order (all day first). Today
     * drops what is over at [now], and [hideWork] the events of work calendars.
     */
    fun agenda(days: DaysResponse, today: String, now: Instant, hideWork: Boolean = false): List<AgendaDay> =
        days.days
            .filter { it.logicalDate >= today }
            .map { day ->
                val shown = if (hideWork) day.events.filterNot { it.work } else day.events
                val events = if (day.logicalDate == today) {
                    shown.filter { it.allDay || Instant.parse(it.end).isAfter(now) }
                } else {
                    shown
                }
                AgendaDay(LocalDate.parse(day.logicalDate), events)
            }
            .filter { it.events.isNotEmpty() }

    /** [seen]: the day a repeating task had. */
    suspend fun setDone(context: Context, taskId: String, done: Boolean, seen: String? = null) =
        save(
            context,
            listOf(TaskEdits.tick(taskId, done, on = LocalStore.schedule(context)?.let { CheckinEngine.currentLogicalDate(it, System.currentTimeMillis()) }, seen = seen)),
        )

    /** What was changed or added here: it shows at once, and is sent in this order when it can be. */
    suspend fun save(context: Context, changes: List<QueuedOp>) {
        if (changes.isEmpty()) return
        LocalStore.enqueue(context, changes)
        QueueWorker.kick(context)
        Widgets.update(context)
    }
}
