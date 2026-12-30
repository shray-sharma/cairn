package app.cairn.android

import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.LogicalDay
import app.cairn.android.api.model.Slot
import app.cairn.android.data.LocalState
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import app.cairn.android.today.DaySource
import app.cairn.android.today.DayView
import app.cairn.android.today.EventEdits
import app.cairn.android.today.EventForm
import app.cairn.android.today.EventSpan
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.done
import app.cairn.android.today.timeOn
import app.cairn.android.ui.OpenCard
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import java.util.TimeZone
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

class DayViewTest {
    private val sample = Sample()
    private val now = sample.now
    private val zone = TimeZone.getDefault()

    @Before
    fun newYork() = TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"))

    @After
    fun back() = TimeZone.setDefault(zone)

    /** Spaces that keep words on one line read as spaces. */
    private val String.plain get() = replace('\u00A0', ' ')

    private fun later(minutes: Long) = now.plus(Duration.ofMinutes(minutes))
    private fun phase(slot: Slot, phase: SlotPhase, reached: Long? = null) =
        LocalState(slots = mapOf(slotKey(slot.value, sample.date) to SlotState(phase)), lastReachedAt = reached)

    /** An event is listed on each day it's on. After the first, its start would read as that day's. */
    @Test
    fun saysWhenAnEventOfSeveralDaysEnds() {
        val train = sample.events[1].copy(start = "2026-12-14T03:00:00Z", end = "2026-12-15T22:30:00Z")
        fun on(event: CalendarEvent, day: Int) = event.timeOn(LocalDate.of(2026, 12, day)).plain
        assertEquals(listOf("10:00 PM", "All day", "to 5:30 PM"), listOf(13, 14, 15).map { on(train, it) })
        assertEquals("a day ends in the night", "1:30 AM", on(train.copy(start = "2026-12-15T06:30:00Z"), 14))
        assertEquals("that whole day", "All day", on(train.copy(end = "2026-12-16T05:00:00Z"), 15))
        assertEquals("All day", on(train.copy(allDay = true, start = "2026-12-13", end = "2026-12-16"), 14))

        val row = DayView.eventRows(listOf(train.copy(end = "2026-12-14T22:30:00Z")), LocalDate.of(2026, 12, 14), now).single()
        assertEquals("its time says until when already", "now", row.timing)
    }

    @Test
    fun putsUnsentTicksOnTopOfTheLastSync() {
        val state = sample.state.copy(
            basicsOverrides = mapOf(sample.date to mapOf("teeth" to false, "water" to true)),
        )
        val ticks = listOf(TaskEdits.tick("haircut", done = true), TaskEdits.tick("passport", done = false))
        val day = DayView.of(sample.source.copy(state = state, queue = ticks), now)
        assertEquals("done ones last", listOf("passport", "plumber", "haircut"), day.picks.map { it.id })
        assertEquals(listOf(false, false, true), day.picks.map { it.done })
        assertEquals(setOf("water"), day.doneBasics)
        assertEquals("2 events · 1 of 3 picks done", day.summary.plain)
        assertEquals(listOf(true, false), day.steps.getValue("plumber").map { it.done })
    }

    /** Folded for the day it was folded on, which ends at 5:00 AM. */
    @Test
    fun theBacklogIsFoldedForADay() {
        val folded = LocalState(backlogFoldedOn = sample.date)
        fun at(time: String) = folded.backlogFolded(DayView.of(sample.source, Instant.parse(time)).date)
        assertTrue(at("2026-12-14T20:00:00Z"))
        assertTrue("4:59 AM", at("2026-12-15T09:59:59Z"))
        assertFalse("5:00 AM", at("2026-12-15T10:00:00Z"))
        assertFalse(LocalState().backlogFolded(LocalDate.parse(sample.date)))
    }

    @Test
    fun anEventAddedHereShowsUntilTheServerListsIt() {
        val next = EventSpan.next(LocalDateTime.parse("2026-12-14T15:20"))
        val tomorrow = LocalDate.parse("2026-12-15")
        fun op(title: String, span: EventSpan) = EventEdits.create(title, span.time(ZoneId.systemDefault()), calendarId = null)
        val tea = op("Tea", next)
        val late = op("Late film", next.on(tomorrow).startingAt(LocalTime.of(1, 0)))
        val fair = op("Fair", next.on(tomorrow).copy(allDay = true, lastDay = tomorrow.plusDays(1)))

        val source = sample.source.copy(queue = listOf(tea, late, fair))
        val events = DayView.of(source, now).events
        assertEquals(listOf("Standup", "Tea", "Dentist", "Late film"), events.map { it.event.title })
        assertEquals("the next one", "in 1h · until 5:00 PM", events[1].timing?.plain)
        assertEquals("its day starts at 5 AM", listOf("Fair", "Lunch"), source.events("2026-12-15").map { it.title })
        assertEquals(listOf("Fair", "Lunch"), source.upcoming("2026-12-14")!!.days.first { it.logicalDate == "2026-12-15" }.events.map { it.title })
        assertEquals("on both of its days", listOf(listOf("Fair"), listOf("Busy", "Dinner with Sam")), listOf("2026-12-16", "2026-12-17").map { day -> source.events(day).map { it.title } })

        // Sent, but today hasn't been fetched since.
        assertEquals(4, DayView.of(sample.source.copy(state = sample.state.copy(sentOps = listOf(tea)), queue = listOf(late)), now).events.size)
        // Fetched while it was on its way, and renamed on the PC already: the server's own copy counts.
        val listed = tea.event!!.copy(calendarId = "me", title = "Tea with Sam")
        val fetched = source.copy(today = sample.today.copy(events = sample.events + listed), queue = listOf(tea))
        assertEquals(listOf("Standup", "Tea with Sam", "Dentist"), DayView.of(fetched, now).events.map { it.event.title })
    }

    @Test
    fun anEventChangedHereShowsWhereItIsNow() {
        val dentist = sample.events[1]
        val zone = ZoneId.systemDefault()
        val before = EventForm.of(dentist, LocalDateTime.parse("2026-12-14T15:20"), zone)
        fun change(after: EventForm.() -> EventForm) = EventEdits.change(dentist, before, before.after(), zone)!!
        fun DaySource.titles(day: String) = events(day).map { it.title }
        val thursday = LocalDate.parse("2026-12-17")
        val moved = change { copy(span = span.on(thursday)) }

        val source = sample.source.copy(queue = listOf(moved))
        assertEquals(listOf("Standup"), source.titles("2026-12-14"))
        assertEquals("by its time", listOf("Busy", "Dentist", "Dinner with Sam"), source.titles("2026-12-17"))
        assertEquals("until everything is fetched again", listOf("Standup"), sample.source.copy(state = sample.state.copy(sentOps = listOf(moved))).titles("2026-12-14"))
        assertEquals("as it is now", "2026-12-17T21:30:00Z", source.event("me", "dentist")?.start)

        // Only the day was changed here, so a title changed on the PC meanwhile shows.
        val renamed = sample.today.copy(events = listOf(dentist.copy(title = "Dentist, 2nd floor")))
        assertEquals("Dentist, 2nd floor", source.copy(today = renamed).event("me", "dentist")?.title)
        // One after the other, on top of each other.
        val twice = source.copy(queue = listOf(moved, change { copy(title = "Checkup", calendarId = "home") }))
        assertEquals("2026-12-17T21:30:00Z" to "Checkup", twice.event("home", "dentist")?.run { start to title })

        val weekend = change { copy(span = span.on(thursday).copy(minutes = 3 * 24 * 60)) }
        val long = sample.source.copy(queue = listOf(weekend))
        assertEquals("on every day it's on", listOf(true, true, true, true, false), (17..21).map { "Dentist" in long.titles("2026-12-$it") })

        val gone = source.copy(queue = listOf(moved, EventEdits.delete(dentist)))
        assertEquals(listOf(listOf("Standup"), listOf("Busy", "Dinner with Sam")), listOf("2026-12-14", "2026-12-17").map(gone::titles))
        assertNull(gone.event("me", "dentist"))
    }

    @Test
    fun aNewDayStartsWithoutASync() {
        // Offline since yesterday: unfinished picks are back in the backlog, and nothing done stays.
        val source = sample.source.copy(queue = listOf(TaskEdits.tick("haircut", done = true).copy(at = now.toString())))
        val lastMinute = DayView.of(source, later(839))
        assertEquals(3, lastMinute.picks.size)
        val day = DayView.of(source, later(840))
        assertEquals("2026-12-15", day.date.toString())
        assertTrue(day.picks.isEmpty())
        assertEquals(listOf("shelf", "ink", "landlord", "plumber"), day.backlog.map { it.id })
        assertEquals(listOf("Lunch"), day.events.map { it.event.title })
        assertTrue(day.doneBasics.isEmpty())
        assertEquals("1 event", day.summary.plain)
    }

    @Test
    fun theDayChangesAtFiveOnTheNightTheClocksChange() {
        // Mar 13, 2027 ends at 05:00 EDT, an hour sooner than 24 h after it began at 05:00 EST.
        val schedule = sample.schedule.copy(
            days = listOf(
                LogicalDay("2027-03-13", "2027-03-13T10:00:00.000Z", "2027-03-14T09:00:00.000Z"),
                LogicalDay("2027-03-14", "2027-03-14T09:00:00.000Z", "2027-03-15T09:00:00.000Z"),
            ),
        )
        fun dateAt(iso: String) = DayView.of(sample.source.copy(schedule = schedule), Instant.parse(iso)).date.toString()
        assertEquals("2027-03-13", dateAt("2027-03-14T08:59:59Z"))
        assertEquals("2027-03-14", dateAt("2027-03-14T09:00:00Z"))
    }

    @Test
    fun onlyTheNextEventShowsItsTiming() {
        val rows = DayView.of(sample.source, now).events
        assertEquals(listOf(true, false), rows.map { it.past })
        assertEquals(listOf(null, "in 1h 30m · until 5:15 PM"), rows.map { it.timing?.plain })
        val dentist = sample.events[1]
        assertEquals("in 1h · until 5:15 PM", DayView.timing(dentist, later(30))?.plain)
        assertEquals("in 1h 05m · until 5:15 PM", DayView.timing(dentist, later(25))?.plain)
        assertEquals("in 24 min · until 5:15 PM", DayView.timing(dentist, later(66))?.plain)
        assertEquals("now · until 5:15 PM", DayView.timing(dentist, later(90))?.plain)
        assertNull("over two hours away", DayView.timing(dentist, later(-31)))
    }

    @Test
    fun offersTheLatestCheckinUntilItsAnswered() {
        val waiting = sample.waiting(ago = 60)
        fun offered(state: LocalState = sample.state, at: Instant = now, from: DaySource = waiting) =
            DayView.of(from.copy(state = state), at).checkin?.slot

        assertEquals(Slot.AFTERNOON, offered())
        assertEquals("after its window too", Slot.AFTERNOON, offered(at = later(120)))
        assertNull("answered here, not sent yet", offered(phase(Slot.AFTERNOON, SlotPhase.ANSWERED, later(-1).toEpochMilli())))
        assertNull("the evening one is due", offered(at = later(361)))
        val answeredOnThePc = waiting.copy(today = sample.today)
        assertNull(offered(phase(Slot.AFTERNOON, SlotPhase.SHOWN, later(-1).toEpochMilli()), from = answeredOnThePc))
    }

    @Test
    fun offlineItOffersWhatThisPhoneHasShown() {
        val source = sample.waiting(ago = 60).copy(today = sample.today)
        val before = later(-90).toEpochMilli()
        assertEquals(Slot.AFTERNOON, DayView.of(source.copy(state = phase(Slot.AFTERNOON, SlotPhase.SHOWN, before)), now).checkin?.slot)
        assertNull(DayView.of(source.copy(state = LocalState(lastReachedAt = before)), now).checkin)
    }

    @Test
    fun neverOffersTheLateNightOneOnToday() {
        val late = sample.slot(Slot.LATE_NIGHT, -10)
        val source = sample.source.copy(schedule = sample.schedule.copy(slots = listOf(late)), state = phase(Slot.LATE_NIGHT, SlotPhase.SHOWN))
        assertNull(DayView.of(source, now).checkin)
    }

    @Test
    fun theCardStaysOnceAnsweredAndAsksAboutThenAfterItsWindow() {
        val day = DayView.of(sample.waiting(ago = 60).copy(), now)
        val card = nextCard(null, day, now.toEpochMilli())!!
        assertEquals(false, card.past)
        assertEquals("what isn't done yet", listOf("stretch", "outside", "water"), card.basics.map { it.id })
        val none = DayView.of(sample.source, now)
        assertNull("answered elsewhere", nextCard(card, none, now.toEpochMilli()))
        val answered: OpenCard = card.copy(mood = 4)
        assertEquals(answered, nextCard(answered, none, now.toEpochMilli()))
        assertEquals(true, nextCard(null, DayView.of(sample.waiting(ago = 91), now), now.toEpochMilli())?.past)
    }

    @Test
    fun aSyncKeepsTicksMadeWhileItRan() {
        val sent = LocalState(basicsOverrides = mapOf("d" to mapOf("x" to true)))
        val since = LocalState(basicsOverrides = mapOf("d" to mapOf("x" to true, "y" to true)))
        val left = since.withoutSent(sent)
        assertEquals(mapOf("d" to mapOf("y" to true)), left.basicsOverrides)
        assertEquals(LocalState(), sent.withoutSent(sent))
    }

    @Test
    fun saysWhenItLastSyncedOnlyWhileCairnCantBeReached() {
        val ny = ZoneId.of("America/New_York")
        val home = Home(Pairing("https://pc", "d", "t"), source = sample.source, connection = Connection.Unreachable)
        assertEquals("Can't reach Cairn. Last synced 2:59 PM.", syncLine(home, now, ny))
        assertEquals("Last synced 2:59 PM. Changes are sent later.", syncLine(home.copy(unsent = 2), now, ny))
        assertEquals("Can't reach Cairn. Last synced Dec 14, 2:59 PM.", syncLine(home, later(1440), ny))
        assertNull(syncLine(home.copy(connection = Connection.Ok("Phone", atHome = true)), now, ny))
        assertNull(syncLine(home.copy(connection = Connection.Checking), now, ny))
    }
}
