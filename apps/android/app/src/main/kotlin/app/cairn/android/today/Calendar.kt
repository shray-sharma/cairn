package app.cairn.android.today

import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.Task
import app.cairn.android.checkin.CheckinEngine
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters

/** The six weeks a month is shown in, and the most days the server sends at once. */
const val GRID_DAYS = 42

/** What stays on the phone, from [gridStart] of this month: this month and the next two. */
const val KEPT_DAYS = 3 * GRID_DAYS

/** Weeks start on Sunday, as on the desktop. */
fun gridStart(month: YearMonth): LocalDate = month.atDay(1).with(TemporalAdjusters.previousOrSame(DayOfWeek.SUNDAY))

/** Days further away than the ones kept on the phone, loaded when they're opened. */
data class FarDays(
    val days: Map<String, CalendarDay> = emptyMap(),
    /** The last try didn't get through. */
    val failed: Boolean = false,
) {
    /** With the changes made here in them: they aren't fetched with every sync, as the other days are. */
    fun keeping(source: DaySource) =
        if (days.isEmpty()) this else copy(days = source.calendar(days).associateBy { it.logicalDate }.filterKeys { it in days })
}

/** What the Calendar tab shows: a list from today on, one day, or a month with a day's list. */
enum class CalendarPart(val label: String) {
    AGENDA("Agenda"),
    DAY("Day"),
    MONTH("Month"),
}

/** Where the Calendar tab stands. */
data class CalendarSpot(
    val part: CalendarPart = CalendarPart.AGENDA,
    /** The day chosen in Day or Month. Null: today, whichever day that is by then. */
    val day: LocalDate? = null,
) {
    /** The days it needs that aren't [held] yet: the first, and how many. */
    fun missing(today: LocalDate, held: Set<String>): Pair<LocalDate, Int>? {
        val at = day ?: today
        val first = when (part) {
            CalendarPart.AGENDA -> today
            CalendarPart.DAY -> today.plusWeeks(weekOf(at, today).toLong())
            CalendarPart.MONTH -> gridStart(YearMonth.from(at))
        }
        val gaps = (0L until GRID_DAYS).map(first::plusDays).filter { it.toString() !in held }
        return if (gaps.isEmpty()) null else gaps.first() to ChronoUnit.DAYS.between(gaps.first(), gaps.last()).toInt() + 1
    }
}

/** Weeks in the strip run from today, as the desktop's Week does: 0 is today and the six days after. */
private fun weekOf(day: LocalDate, today: LocalDate) = Math.floorDiv(ChronoUnit.DAYS.between(today, day), 7).toInt()

/** What a day of the calendar lists: its events, and the tasks that have its date. */
data class DayItems(val date: LocalDate, val events: List<EventRow>, val tasks: List<Task>)

/** The Calendar tab (SPEC 4.13). */
data class CalendarView(
    val today: LocalDate,
    /** The day chosen in Day or Month. */
    val day: LocalDate,
    val part: CalendarPart,
    /** The days known here. */
    private val days: Map<LocalDate, DayItems>,
    /** Whether a calendar that's shown is for work, so there's something to hide or to show again. */
    val anyWork: Boolean,
    val hideWork: Boolean,
) {
    /** The day that's listed, or the first of them. */
    val listed get() = if (part == CalendarPart.AGENDA) today else day

    /** Which week of the strip [day] is in, from today's. */
    val week get() = weekOf(day, today)

    /** Null when that day isn't on the phone. */
    fun on(date: LocalDate): DayItems? = days[date]

    /** The days from today on, as far as they're known. */
    private val coming by lazy {
        generateSequence(today) { it.plusDays(1) }.map(days::get).takeWhile { it != null }.filterNotNull().toList()
    }

    /** Those with something on them. Today is there either way. */
    val agenda: List<DayItems> by lazy { coming.filter { it.date == today || it.events.isNotEmpty() || it.tasks.isNotEmpty() } }

    /** The last day the agenda covers. Null when today isn't on the phone. */
    val end: LocalDate? get() = coming.lastOrNull()?.date

    /** Whether something on [date] is on the screen now. */
    fun lists(date: LocalDate?) = date != null && if (part == CalendarPart.AGENDA) date >= today && end.let { it != null && date <= it } else date == day

    fun spot(part: CalendarPart = this.part, day: LocalDate = this.day) = CalendarSpot(part, day.takeIf { it != today })

    /** Another month: today in this one, else the first. */
    fun spot(month: YearMonth) = spot(day = if (month == YearMonth.from(today)) today else month.atDay(1))

    companion object {
        /** [far]: days loaded beyond the ones kept on the phone. */
        fun of(source: DaySource, spot: CalendarSpot, now: Instant, far: Map<String, CalendarDay> = emptyMap()): CalendarView {
            val logical = CheckinEngine.currentLogicalDate(source.schedule, now.toEpochMilli())
            val today = LocalDate.parse(logical)
            val hide = source.state.hideWork && source.extras.calendar
            val days = source.calendar(far)
            return CalendarView(
                today = today,
                day = spot.day ?: today,
                part = spot.part,
                days = days.associate { day ->
                    val shown = if (hide) day.events.filterNot { it.work } else day.events
                    val date = LocalDate.parse(day.logicalDate)
                    val rows = DayView.eventRows(shown, date, now, timed = date == today)
                    date to DayItems(date, if (date < today) rows.map { it.copy(past = true) } else rows, day.tasks)
                },
                anyWork = hide || (source.extras.calendar && source.calendars.any { it.selected && it.work }),
                hideWork = hide,
            )
        }
    }
}
