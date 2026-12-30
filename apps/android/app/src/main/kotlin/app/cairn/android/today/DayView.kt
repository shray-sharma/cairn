package app.cairn.android.today

import android.content.Context
import app.cairn.android.Clock
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.Extras
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.data.LocalState
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp
import app.cairn.android.history.dotted
import app.cairn.android.history.minutesText
import app.cairn.android.settings.EVERYTHING
import app.cairn.android.settings.extras
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt

/** An event as [date] lists it. [timing] is set on the one that's on now or comes next. */
data class EventRow(val event: CalendarEvent, val date: LocalDate, val past: Boolean, val timing: String?)

/**
 * When an event is, as [date] lists it. One since an earlier day only has its end left to say, "to
 * 11:00 AM": its start would read as that day's.
 */
fun CalendarEvent.timeOn(date: LocalDate): String {
    fun day(iso: String) = Instant.parse(iso).atZone(ZoneId.systemDefault()).toLocalDate()
    return when {
        allDay -> "All day"
        day(start) >= date -> Clock.time(start)
        day(end) > date -> "All day"
        else -> "to ${Clock.time(end)}"
    }
}

/** On since a day before [date]. */
private fun CalendarEvent.goesOnInto(date: LocalDate) =
    !allDay && Instant.parse(start).atZone(ZoneId.systemDefault()).toLocalDate() < date

/** What the phone last synced, and what was done here since. */
data class DaySource(
    val schedule: ScheduleResponse,
    val today: TodayResponse?,
    val days: DaysResponse?,
    val state: LocalState,
    val queue: List<QueuedOp> = emptyList(),
    val calendars: List<CalendarSource> = emptyList(),
    /** What the server has set up. */
    val extras: Extras = EVERYTHING,
) {
    /** What was done here that [today] and [days] may not have yet, in order. */
    private val ops get() = (state.sentOps + queue).distinctBy { it.id }

    /** The tasks of the logical day [date], or null before a first sync. */
    fun tasks(date: String): DayTasks? = today?.let {
        DayTasks.of(it, ops.filter { op -> op.taskId != null }, date, schedule.days.firstOrNull { day -> day.logicalDate == date }?.let { day -> Instant.parse(day.startsAt) })
    }

    /** The events of the logical day [date], with what was changed here. */
    fun events(date: String): List<CalendarEvent> =
        eventsOn(date, today?.takeIf { it.logicalDate == date }?.events ?: days?.days?.firstOrNull { it.logicalDate == date }?.events.orEmpty())

    /** The days the Agenda widget covers, from the logical day [today], with what was changed here. */
    fun upcoming(today: String): DaysResponse? = days?.let { all ->
        val coming = all.days.filter { it.logicalDate >= today }.take(Today.UPCOMING_DAYS)
        all.copy(days = coming.map { it.copy(events = eventsOn(it.logicalDate, it.events)) })
    }

    /** Every day known here, and the ones in [far], with what was changed here. */
    fun calendar(far: Map<String, CalendarDay> = emptyMap()): List<CalendarDay> {
        // The ones kept here are fetched with every sync.
        val all = far + days?.days.orEmpty().associateBy { it.logicalDate }
        val tasks = DayTasks.dated(today, all.values, ops.filter { it.taskId != null })
        val changed = if (far.isEmpty()) changed else changedEvents(far.values)
        return all.values.map { it.copy(events = eventsOn(it.logicalDate, it.events, changed), tasks = tasks[it.logicalDate].orEmpty()) }
    }

    /** An event as it is now, from the days kept here. */
    fun event(calendarId: String, id: String): CalendarEvent? =
        (listOfNotNull(today?.logicalDate) + days?.days.orEmpty().map { it.logicalDate }).firstNotNullOfOrNull { date ->
            events(date).firstOrNull { it.id == id && it.calendarId == calendarId }
        }

    private val changed by lazy { changedEvents() }

    /** The events changed or added here as they are now, by id: null for a deleted one. [far]: days beyond the ones kept here. */
    private fun changedEvents(far: Collection<CalendarDay> = emptyList()): Map<String, CalendarEvent?> {
        val ops = ops.filter { it.event != null }
        if (ops.isEmpty()) return emptyMap()
        val listed = today?.events.orEmpty() + (days?.days.orEmpty() + far).flatMap { it.events }
        return EventEdits.changed(ops) { id -> listed.firstOrNull { it.id == id } }.mapValues { (_, event) ->
            // Added here, or moved to another calendar: it's for work if that one is.
            event?.copy(work = calendars.firstOrNull { it.id == event.calendarId || (it.primary && event.calendarId == MAIN_CALENDAR) }?.work ?: event.work)
        }
    }

    /** [listed], the server's events for the logical day [date], with the ones in [changed] on top. */
    private fun eventsOn(date: String, listed: List<CalendarEvent>, changed: Map<String, CalendarEvent?> = this.changed): List<CalendarEvent> {
        // Whatever is left from when it had a calendar.
        if (!extras.calendar) return emptyList()
        if (changed.isEmpty()) return listed
        return (listed.filter { it.id !in changed } + changed.values.filterNotNull().filter { it.isOn(date) }).sortedWith(eventOrder)
    }

    private fun CalendarEvent.isOn(date: String): Boolean {
        if (allDay) return start <= date && end > date
        fun day(at: Instant) = CheckinEngine.logicalDate(schedule, at)
        return date in day(Instant.parse(start))..day(Instant.parse(end).minusMillis(1))
    }

    companion object {
        private val CalendarEvent.at get() = if (allDay) start else Instant.parse(start).toString()

        /** As the server sorts them: all day first. */
        private val eventOrder = compareBy<CalendarEvent>({ !it.allDay }, { it.at }, { it.title })

        /** Null before a first sync. Read in the order a change moves, so none is missed on its way. */
        suspend fun load(context: Context): DaySource? {
            val queue = LocalStore.queue(context)
            val state = LocalStore.state(context)
            val schedule = LocalStore.schedule(context) ?: return null
            return DaySource(schedule, LocalStore.today(context), LocalStore.days(context), state, queue, LocalStore.calendars(context)?.calendars.orEmpty(), extras(context))
        }
    }
}

/** Today as the app shows it (SPEC 4.13). */
data class DayView(
    val date: LocalDate,
    /** False until the first sync has brought any tasks. */
    val loaded: Boolean,
    val events: List<EventRow>,
    val picks: List<Task>,
    /** A pick's steps (Make it smaller), by the pick's id. */
    val steps: Map<String, List<Task>>,
    val basics: List<Basic>,
    val doneBasics: Set<String>,
    val backlog: List<Task>,
    val goals: List<Task>,
    /** Repeating tasks whose day is still to come. */
    val repeating: List<Task>,
    /** The check-in to offer at the top. */
    val checkin: ScheduleSlot?,
) {
    /** "2 events · 1 of 3 picks done", leaving out what there's none of. */
    val summary: String = listOfNotNull(
        events.size.takeIf { it > 0 }?.let { if (it == 1) "1 event" else "$it events" },
        picks.size.takeIf { it > 0 }?.let { n -> "${picks.count { it.done }} of $n ${if (n == 1) "pick" else "picks"} done" },
    ).dotted()

    companion object {
        /**
         * Today at [now]: the last sync with local changes on top. When that sync was on an earlier
         * day, today starts as the server would start it: no picks, and what wasn't finished back in
         * the backlog.
         */
        fun of(source: DaySource, now: Instant): DayView {
            val (schedule, cached, _, state) = source
            val date = CheckinEngine.currentLogicalDate(schedule, now.toEpochMilli())
            val today = cached?.takeIf { it.logicalDate == date }
            val tasks = source.tasks(date)

            return DayView(
                date = LocalDate.parse(date),
                loaded = tasks != null,
                events = eventRows(source.events(date), LocalDate.parse(date), now),
                picks = tasks?.picks.orEmpty(),
                steps = tasks?.steps.orEmpty().groupBy { it.parentId.orEmpty() },
                basics = schedule.basics,
                doneBasics = doneBasics(schedule, state, date),
                backlog = tasks?.backlog.orEmpty(),
                goals = tasks?.goals.orEmpty(),
                repeating = tasks?.repeating.orEmpty(),
                checkin = CheckinEngine.offer(schedule, today, state, date, now.toEpochMilli()),
            )
        }

        /** The day's done basics: the server's list with local changes on top. */
        fun doneBasics(schedule: ScheduleResponse, state: LocalState, date: String): Set<String> {
            val server = if (schedule.today.logicalDate == date) schedule.today.doneBasicIds.toSet() else emptySet()
            val overrides = state.basicsOverrides[date].orEmpty()
            return (server + overrides.filterValues { it }.keys) - overrides.filterValues { !it }.keys
        }

        /** [timed]: it's today's list, so the event that's on or next says so. */
        fun eventRows(events: List<CalendarEvent>, date: LocalDate, now: Instant, timed: Boolean = true): List<EventRow> {
            val current = if (timed) events.firstOrNull { !it.allDay && Instant.parse(it.end) > now } else null
            return events.map {
                EventRow(
                    it,
                    date,
                    past = !it.allDay && Instant.parse(it.end) <= now,
                    // Its time says until when already.
                    timing = if (it !== current) null else if (it.goesOnInto(date)) "now" else timing(it, now),
                )
            }
        }

        /** "now · until 4:45 PM", or "in 1h 30m · …" and "in 24 min · …" from two hours ahead. */
        fun timing(event: CalendarEvent, now: Instant): String? {
            val start = Instant.parse(event.start)
            val until = "until ${Clock.time(event.end)}"
            if (start <= now) return listOf("now", until).dotted()
            val minutes = ((start.toEpochMilli() - now.toEpochMilli()) / 60_000.0).roundToInt()
            val left = when {
                minutes > 120 -> return null
                minutes < 60 -> "$minutes min"
                minutes % 60 == 0 -> "${minutes / 60}h"
                else -> minutesText(minutes)
            }
            return listOf("in $left", until).dotted()
        }
    }
}
