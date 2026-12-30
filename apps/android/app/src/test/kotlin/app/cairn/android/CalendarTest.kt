package app.cairn.android

import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.today.CalendarPart
import app.cairn.android.today.CalendarSpot
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DaySource
import app.cairn.android.today.EventEdits
import app.cairn.android.today.EventForm
import app.cairn.android.today.FarDays
import app.cairn.android.today.NewItem
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.gridStart
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.YearMonth
import java.time.ZoneId
import java.util.TimeZone
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class CalendarTest {
    private val sample = Sample()
    private val today = LocalDate.parse(sample.date)
    private val zone = TimeZone.getDefault()

    @Before
    fun newYork() = TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"))

    @After
    fun back() = TimeZone.setDefault(zone)

    private fun date(text: String) = LocalDate.parse(text)
    private fun view(day: String? = null, part: CalendarPart = CalendarPart.AGENDA, source: DaySource = sample.source, far: Map<String, CalendarDay> = emptyMap()) =
        CalendarView.of(source, CalendarSpot(part, day?.let(::date)), sample.now, far)

    private fun CalendarView.titles(day: String) = on(date(day))?.let { d -> d.events.map { it.event.title } + d.tasks.map { it.title } }

    @Test
    fun aMonthStartsOnASunday() {
        assertEquals(date("2026-11-29"), gridStart(YearMonth.of(2026, 12)))
        assertEquals("on the 1st itself", date("2026-02-01"), gridStart(YearMonth.of(2026, 2)))
    }

    @Test
    fun theAgendaSkipsEmptyDaysButNotToday() {
        val coming = listOf("2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-25", "2027-01-04")
        assertEquals(coming, view().agenda.map { it.date.toString() })
        assertEquals("from today, whichever day is chosen", coming, view("2026-12-18").agenda.map { it.date.toString() })
        assertEquals(date("2027-04-03"), view().end)
        val quiet = sample.days.copy(days = sample.days.days.map { if (it.logicalDate == sample.date) it.copy(events = emptyList()) else it })
        val none = view(source = sample.source.copy(today = sample.today.copy(events = emptyList()), days = quiet))
        assertEquals("nothing on it", listOf(today, date("2026-12-15")), none.agenda.take(2).map { it.date })
    }

    @Test
    fun workToHide() {
        val hidden = view(source = sample.source.copy(state = sample.state.copy(hideWork = true)))
        assertEquals(listOf("Dinner with Sam"), hidden.titles("2026-12-17"))
        fun offered(hide: Boolean = false, calendars: List<CalendarSource>) =
            view(source = sample.source.copy(calendars = calendars, state = sample.state.copy(hideWork = hide))).anyWork
        assertTrue(offered(calendars = sample.calendars))
        val noWork = sample.calendars.filter { !it.work }
        assertFalse(offered(calendars = noWork))
        assertFalse("one that isn't shown", offered(calendars = sample.calendars.map { it.copy(selected = !it.work) }))
        assertTrue("there's still something to show again", offered(hide = true, calendars = noWork))
    }

    @Test
    fun onlyTodaySaysWhatsNext() {
        val days = view("2026-12-09").run { listOf("2026-12-09", "2026-12-10", "2026-12-14", "2026-12-15").mapNotNull { on(date(it)) } }
        val rows = days.flatMap { it.events }
        assertEquals(listOf("Dentist"), rows.filter { it.timing != null }.map { it.event.title })
        assertEquals(listOf("Gym", "Physio", "Standup"), rows.filter { it.past }.map { it.event.title })
        // After Christmas: an all-day event is over with its day.
        val later = sample.schedule.copy(days = listOf(sample.schedule.days[0].copy(logicalDate = "2026-12-26")))
        assertTrue(view(source = sample.source.copy(schedule = later)).on(date("2026-12-25"))!!.events.single().past)
    }

    @Test
    fun weeksRunFromToday() {
        assertEquals(listOf(-1, -1, 0, 0, 1), listOf("2026-12-07", "2026-12-13", "2026-12-14", "2026-12-20", "2026-12-21").map { view(it).week })
        assertEquals("another month opens at its first day", CalendarSpot(CalendarPart.MONTH, date("2027-01-01")), view(part = CalendarPart.MONTH).spot(YearMonth.of(2027, 1)))
        assertEquals("this one at today", CalendarSpot(), view("2027-01-01").spot(YearMonth.of(2026, 12)))
    }

    @Test
    fun fetchesOnlyWhatIsntHere() {
        val held = sample.days.days.map { it.logicalDate }.toSet()
        fun missing(day: String, part: CalendarPart) = CalendarSpot(part, date(day)).missing(today, held)
        assertNull("three months are", CalendarSpot().missing(today, held))
        assertNull(missing("2027-02-28", CalendarPart.MONTH))
        assertEquals("up to the days that are", date("2026-11-01") to 28, missing("2026-11-03", CalendarPart.MONTH))
        assertEquals("the strip's week and on", date("2027-04-04") to 36, missing("2027-04-02", CalendarPart.DAY))
        assertEquals(date("2027-04-25") to 42, missing("2027-05-01", CalendarPart.MONTH))
        assertNull("the agenda starts today, whichever day is chosen", missing("2027-05-01", CalendarPart.AGENDA))
        assertEquals("nothing synced yet", today to 42, CalendarSpot().missing(today, emptySet()))
    }

    /** What's done offline shows on the days it's for. */
    @Test
    fun putsUnsentChangesOnTop() {
        val ink = sample.today.backlog.first { it.id == "ink" }
        val shelf = sample.today.backlog.first { it.id == "shelf" }
        val lease = sample.days.days.first { it.logicalDate == "2026-12-10" }.tasks.single()
        val item = NewItem.event(LocalDateTime.parse("2026-12-14T15:20"), date("2027-01-20"), today)
        val made = listOf(
            item.copy(title = "Viewing"),
            item.of(CaptureItemType.TASK, today).copy(title = "Pay the deposit"),
        ).flatMap { it.changes(today, ZoneId.systemDefault()) }
        val queue = made + listOfNotNull(
            TaskEdits.change(ink, ink.copy(scheduledDate = "2026-12-18")),
            TaskEdits.change(shelf, shelf.copy(scheduledDate = "2026-12-18")),
            TaskEdits.delete(lease),
        )
        val view = view(source = sample.source.copy(queue = queue))
        assertEquals(emptyList<String>(), view.titles("2026-12-16"))
        assertEquals("the pinned one first", listOf("Fix the shelf", "Order printer ink"), view.titles("2026-12-18"))
        assertEquals(listOf("Physio"), view.titles("2026-12-10"))
        assertEquals(listOf("Viewing", "Pay the deposit"), view.titles("2027-01-20"))

        val ticked = view(source = sample.source.copy(queue = listOf(TaskEdits.tick("ink", done = true)))).on(date("2026-12-16"))!!
        assertEquals("a finished one stays", TaskStatus.DONE, ticked.tasks.single().status)
        val goal = view(source = sample.source.copy(queue = listOfNotNull(TaskEdits.change(ink, ink.copy(status = TaskStatus.SOMEDAY)))))
        assertEquals(emptyList<String>(), goal.titles("2026-12-16"))
    }

    @Test
    fun daysFurtherAwayDontGetInTheWay() {
        val ink = sample.today.backlog.first { it.id == "ink" }
        val far = listOf(
            // Loaded before the ink was given a nearer day on the PC.
            CalendarDay("2027-05-04", emptyList(), listOf(ink.copy(scheduledDate = "2027-05-04"), sample.task("tyres", "Change the tyres", day = "2027-05-04"))),
            CalendarDay("2026-12-15", emptyList(), emptyList()),
        ).associateBy { it.logicalDate }
        val view = view("2027-05-04", source = sample.source, far = far)
        assertEquals(listOf("Change the tyres"), view.titles("2027-05-04"))
        assertEquals(listOf("Order printer ink"), view.titles("2026-12-16"))
        assertEquals("the newer copy", listOf("Lunch"), view.titles("2026-12-15"))
        assertEquals("the agenda stops where nothing's known", date("2027-04-03"), view.end)
        assertNull(view.titles("2027-05-05"))
    }

    /** They aren't fetched with every sync, so what was changed here has to stay in them. */
    @Test
    fun daysFurtherAwayKeepWhatWasChanged() {
        val far = FarDays(listOf("2027-05-04", "2027-05-05").associateWith { CalendarDay(it, emptyList(), emptyList()) })
        val dinner = sample.days.days.first { it.logicalDate == "2026-12-17" }.events.last()
        val before = EventForm.of(dinner, LocalDateTime.parse("2026-12-14T15:20"), ZoneId.systemDefault())
        val moved = EventEdits.change(dinner, before, before.copy(span = before.span.on(date("2027-05-04"))), ZoneId.systemDefault())!!
        val kept = far.keeping(sample.source.copy(queue = listOf(moved))).days
        assertEquals(listOf(listOf("Dinner with Sam"), emptyList()), kept.values.map { day -> day.events.map { it.title } })
        assertEquals("the days themselves, no others", far.days.keys, kept.keys)
    }

    @Test
    fun theWidgetStillHasTwoWeeks() {
        val days = sample.source.upcoming("2026-12-15")!!.days
        assertEquals(listOf("2026-12-15", "2026-12-28", "14"), listOf(days.first().logicalDate, days.last().logicalDate, days.size.toString()))
    }

    @Test
    fun whatIsOnTheScreen() {
        fun lists(view: CalendarView, day: String) = view.lists(date(day))
        assertTrue("whichever day is chosen", lists(view("2026-12-25"), "2026-12-20"))
        assertFalse("before it starts", lists(view(), "2026-12-13"))
        assertFalse("not loaded", lists(view(), "2027-05-04"))
        for (part in listOf(CalendarPart.DAY, CalendarPart.MONTH)) {
            assertTrue(lists(view("2026-12-18", part), "2026-12-18"))
            assertFalse("another day", lists(view("2026-12-18", part), "2026-12-19"))
        }
        assertFalse("nothing with a day", view().lists(null))
        assertEquals("what Add is for", listOf(today, date("2026-12-18"), date("2026-12-18")), CalendarPart.entries.map { view("2026-12-18", it).listed })
    }

    @Test
    fun aNewEventIsForTheDayShown() {
        fun event(now: String, day: String) = NewItem.event(LocalDateTime.parse(now), date(day), today)
        val dinner = event("2026-12-14T15:20", "2026-12-17")
        assertEquals(CaptureItemType.EVENT to date("2026-12-17"), dinner.type to dinner.span.day)
        assertEquals(LocalTime.of(16, 0) to LocalDateTime.parse("2026-12-17T17:00"), dinner.span.start to dinner.span.endsAt)
        val late = event("2026-12-14T23:10", "2026-12-17")
        assertEquals("not midnight", LocalTime.of(9, 0) to LocalDateTime.parse("2026-12-17T10:00"), late.span.start to late.span.endsAt)
        assertEquals("today, it's the next hour", LocalDateTime.parse("2026-12-15T00:00"), event("2026-12-14T23:10", "2026-12-14").span.run { day.atTime(start) })
        assertEquals("a day that's gone", today to today, event("2026-12-14T15:20", "2026-12-10").run { day to span.day })
        assertEquals("as a task, that day too", date("2026-12-17"), dinner.of(CaptureItemType.TASK, today).calendarDay(today))
    }
}
