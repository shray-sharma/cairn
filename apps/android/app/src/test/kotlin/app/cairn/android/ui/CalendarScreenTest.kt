package app.cairn.android.ui

import android.content.Intent
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.Sample
import app.cairn.android.Updating
import app.cairn.android.data.QueuedOp
import app.cairn.android.today.CalendarPart
import app.cairn.android.today.CalendarSpot
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DaySource
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class CalendarScreenTest : ScreenTest() {
    private val sample = Sample()
    private val today = LocalDate.parse(sample.date)
    private val did = mutableListOf<String>()
    private var spot by mutableStateOf(CalendarSpot())
    private var source by mutableStateOf(sample.source)
    private var editing by mutableStateOf(TaskEditing())

    /** What came out of an event's sheet. */
    private var changed: QueuedOp? = null

    private val tasks = TaskActions(
        onTick = { task, place, done -> did += "tick ${task.id} $place $done" },
        onOpen = { task, place -> editing = TaskEditing(open = OpenTask(task, place)) },
        onRolled = { task, move -> did += "rolled ${task.id} $move" },
        onUndo = {},
        onDeleted = {},
        onStartAdding = {},
        onAdd = { _, _ -> },
        onStopAdding = { editing = TaskEditing() },
        onAdded = {},
        sheet = SheetActions(onChange = {}, onClose = { editing = TaskEditing() }, onCancel = { editing = TaskEditing() }),
        onOpenEvent = { editing = TaskEditing(event = it) },
        onCloseEvent = {
            changed = it
            editing = TaskEditing()
        },
    )
    private val actions = CalendarActions(
        onGo = { spot = it },
        onHideWork = { source = source.copy(state = source.state.copy(hideWork = it)) },
        onSettings = { did += "settings" },
        tasks = tasks,
    )

    /** Goes up as the tab is tapped again. */
    private var toTop by mutableIntStateOf(0)
    private var tab by mutableStateOf(Tab.CALENDAR)

    private fun go(to: Tab) {
        did += "tab $to"
        tab = to
    }

    private val update = UpdateActions({ did += "update" }, { did += "later" }, { did += "security" })

    private fun calendar(from: DaySource = sample.source, status: TodayStatus = TodayStatus(), failed: Boolean = false, newer: NewVersion? = null) {
        source = from
        show {
            MainScreen(tab, ::go, today, sample.calendars, editing, tasks, onJournal = {}, news = newer?.let { { UpdateLine(it, update) } }) { tab, bottom ->
                if (tab != Tab.CALENDAR) return@MainScreen Text("The other tabs")
                CalendarScreen(CalendarView.of(source, spot, sample.now), status, editing.asking, actions, bottom, failed, toTop)
            }
        }
    }

    /** One day, as it is after choosing it. */
    private fun day(date: String) = CalendarSpot(CalendarPart.DAY, LocalDate.parse(date))

    @Test
    fun theAgenda() {
        calendar()
        picture("calendar-agenda")
        assertTrue("it opens with it", selected("Agenda") && shows("December"))
        assertFalse("no strip, and no past days", shows("Tuesday, December 15, 1 event") || shows("Physio") || shows("Earlier month"))
        assertTrue(shows("Christmas") && shows("JAN 2027") && shows("Up to Sat, Apr 3."))
        tap("Settings")
        back()
        assertEquals(listOf("settings", "tab TODAY"), did)
    }

    /** Over the tab bar, so it's on every tab and moves nothing. */
    @Test
    fun aNewVersion() {
        calendar()
        tap("Month")
        val before = bounds("Later month")
        val bar = bounds("Add")
        calendar(newer = NewVersion("1.10.0"))
        assertEquals(before to bar, bounds("Later month") to bounds("Add"))
        picture("update-ready")
        tap("Later")
        tap("Update")
        tap("History")
        assertTrue(canTap("Update"))
        assertEquals(listOf("later", "update", "tab HISTORY"), did)
        tap("Calendar")
        calendar(newer = NewVersion("1.10.0", Updating.Downloading(40)))
        picture("update-download")
        assertFalse(canTap("40%") || shows("Later"))
    }

    @Test
    fun aNewVersionThatDidntCome() {
        calendar(newer = NewVersion("1.10.0", Updating.Failed("Couldn't download it. Try again on your home Wi-Fi.")))
        picture("update-failed")
        assertTrue(canTap("Update"))
        RuntimeEnvironment.setFontScale(2f)
        calendar(newer = NewVersion("1.10.0", Updating.Failed("Couldn't install it. If Auto Blocker is on, turn it off.", blocked = true)))
        picture("update-failed-largest-text")
        tap("Open")
        assertEquals(listOf("security"), did)
    }

    @Test
    fun aNewVersionWithLargeText() {
        RuntimeEnvironment.setFontScale(1.3f)
        calendar(newer = NewVersion("1.10.0"))
        picture("update-large-text")
    }

    @Test
    @Config(qualifiers = "w360dp-h500dp-xhdpi")
    fun theAgendasMonthFollows() {
        val days = sample.days.days.map { if (it.logicalDate >= "2027-01-05") it.copy(tasks = listOf(sample.task(it.logicalDate, "Water the plants", day = it.logicalDate))) else it }
        calendar(sample.source.copy(days = sample.days.copy(days = days)))
        assertTrue(shows("December"))
        scroll("Order printer ink", dp = 180)
        assertTrue("still in December", shows("December"))
        scroll("Christmas", dp = 180)
        scroll("Pick up the bike", dp = 100)
        assertTrue(texts().toString(), shows("Jan 2027") && !shows("December"))
        toTop++
        settle()
        assertTrue("today again", shows("December") && shows("Dentist"))
    }

    @Test
    fun hidingWork() {
        spot = day("2026-12-17")
        calendar()
        assertTrue(!isOn("Hide work") && shows("Busy"))
        tap("Hide work")
        picture("calendar-work-hidden")
        assertTrue("the dots too", isOn("Show work") && !shows("Busy") && shows("Thursday, December 17, 1 event"))
        tap("Show work")
        assertTrue(shows("Busy"))
        calendar(sample.source.copy(calendars = sample.calendars.filter { !it.work }))
        assertFalse("no calendar is for work", shows("Hide work") || shows("Show work"))
    }

    @Test
    fun aDay() {
        calendar()
        tap("Day")
        assertEquals(CalendarSpot(CalendarPart.DAY), spot)
        assertTrue(selected("Monday, December 14, today, 2 events") && shows("Mon, Dec 14"))
        tap("Thursday, December 17, 2 events")
        assertEquals(day("2026-12-17"), spot)
        picture("calendar-day")
        assertTrue("only that day", shows("Thu, Dec 17") && shows("Dinner with Sam") && !shows("Dentist"))
        assertFalse(shows("Earlier month") || shows("Up to Sat, Apr 3."))

        slide("Dinner with Sam", dp = -250)
        assertEquals(day("2026-12-18"), spot)
        assertTrue("an empty day says so", selected("Friday, December 18") && shows("Fri, Dec 18") && shows("Nothing scheduled"))
        slide("Nothing scheduled", dp = 250)
        slide("Busy", dp = 250)
        assertEquals(day("2026-12-16"), spot)
        assertTrue(shows("Order printer ink"))
        toTop++
        spot = spot.copy(day = null)
        settle()
        assertTrue("the tab was tapped again", selected("Monday, December 14, today, 2 events") && shows("Dentist"))
    }

    /** The strip turns with the day, and the other way round. */
    @Test
    fun overAWeeksEnd() {
        spot = day("2026-12-20")
        calendar()
        assertFalse(shows("Monday, December 21"))
        slide("Nothing scheduled", dp = -250)
        assertEquals(day("2026-12-21"), spot)
        assertTrue("the next seven days", selected("Monday, December 21") && shows("Friday, December 25, 1 event"))
        slide("Nothing scheduled", dp = 250)
        assertTrue("and back", spot == day("2026-12-20") && selected("Sunday, December 20"))

        slide("Thursday, December 17, 2 events", dp = -250)
        assertEquals("a week on", day("2026-12-21"), spot)
        slide("Friday, December 25, 1 event", dp = 250)
        assertEquals("at today", CalendarSpot(CalendarPart.DAY), spot)
        assertTrue(shows("Dentist"))
        slide("Dentist", dp = 250)
        assertEquals("days that are over", day("2026-12-13"), spot)
        slide("Sunday, December 13", dp = 250)
        assertEquals(LocalDate.parse("2026-11-30"), spot.day)
        spot = day("2027-01-04")
        settle()
        assertTrue("the year, once it isn't this one", shows("Mon, Jan 4, 2027") && shows("Pick up the bike"))
    }

    /** A day with more than the screen holds. */
    @Test
    @Config(qualifiers = "w360dp-h500dp-xhdpi")
    fun eachDayStartsAtItsTop() {
        val many = ('A'..'L').map { sample.task("errand-$it", "Errand $it", day = "2026-12-16") }
        val days = sample.days.days.map { if (it.logicalDate == "2026-12-16") it.copy(tasks = many) else it }
        spot = day("2026-12-16")
        calendar(sample.source.copy(days = sample.days.copy(days = days)))
        scroll("Errand B", dp = 150)
        assertFalse(inView("Errand A"))
        slide("Errand E", dp = -250)
        slide("Busy", dp = 250)
        assertTrue(inView("Errand A"))
        scroll("Errand B", dp = 150)
        assertFalse(inView("Errand A"))
        toTop++
        settle()
        assertTrue("the tab was tapped again", inView("Errand A"))
    }

    @Test
    fun theMonth() {
        calendar()
        tap("Month")
        assertEquals(CalendarSpot(CalendarPart.MONTH), spot)
        tap("Thursday, December 17, 2 events")
        picture("calendar-month")
        assertTrue(shows("THU, DEC 17") && shows("Dinner with Sam"))
        assertFalse("only that day", shows("Christmas"))
        tap("Day")
        assertTrue("the same day", selected("Thursday, December 17, 2 events") && shows("Thu, Dec 17"))
        tap("Agenda")
        assertTrue("from today all the same", shows("Dentist"))
        tap("Month")
        assertTrue("and it's kept", shows("THU, DEC 17"))

        tap("Thursday, December 10, 1 event, 1 task")
        tap("Read the lease")
        assertEquals(listOf("tick lease BACKLOG true"), did)
        openTask("Read the lease")
        assertTrue("the same sheet as on Today", shows("Move to Goals"))
        back()

        slide("Wednesday, December 16, 1 task", dp = -250)
        assertEquals(CalendarSpot(CalendarPart.MONTH, LocalDate.parse("2027-01-01")), spot)
        assertTrue(shows("Jan 2027") && shows("Monday, January 4, 1 event"))
        tap("Earlier month")
        assertEquals("this month opens at today", CalendarSpot(CalendarPart.MONTH), spot)
        assertTrue(shows("Dentist"))
        tap("Later month")
        assertEquals(LocalDate.parse("2027-01-01"), spot.day)
        tap("Earlier month")
        tap("Friday, January 1")
        assertTrue("a day of the next month goes there", shows("Jan 2027") && selected("Friday, January 1"))
        spot = CalendarSpot(CalendarPart.MONTH)
        toTop++
        settle()
        assertTrue("the tab was tapped again", shows("December") && selected("Monday, December 14, today, 2 events"))
    }

    /** From view to view, and at both ends on to the next tab. */
    @Test
    fun swipingFromPartToPart() {
        calendar()
        slide("Dentist", dp = -250)
        assertEquals(CalendarSpot(CalendarPart.DAY), spot)
        assertTrue(selected("Day") && selected("Monday, December 14, today, 2 events") && !shows("Up to Sat, Apr 3."))
        slide("Dentist", dp = -250)
        assertEquals("in Day it's the next day", day("2026-12-15"), spot)
        slide("Agenda", dp = 250)
        assertEquals("from the segments it's the tab", listOf("tab TODAY"), did)
        assertTrue(selected("Today") && shows("The other tabs"))

        slide("The other tabs", dp = -250)
        assertTrue("where it was left", selected("Calendar") && shows("Tue, Dec 15"))
        slide("Tue, Dec 15", dp = -250)
        assertEquals("from the title too", Tab.JOURNAL, tab)
        slide("The other tabs", dp = 250)
        tap("Month")
        slide("December", dp = -250)
        assertEquals(Tab.JOURNAL, tab)
        slide("The other tabs", dp = 250)
        tap("Agenda")
        slide("Dentist", dp = 250)
        assertEquals("nothing before the agenda", Tab.TODAY, tab)
        assertEquals(CalendarPart.AGENDA, spot.part)
    }

    /** What a swipe does depends on how far it goes, or how fast. */
    @Test
    fun aSwipeThatIsntOne() {
        calendar()
        slide("Dentist", dp = 100, slowly = true)
        assertTrue("less than half of it, and slow", did.isEmpty() && inView("Dentist"))
        slide("Dentist", dp = 100)
        assertEquals("fast is enough, also from what's inside a tab", listOf("tab TODAY"), did)
        slide("The other tabs", dp = -100)
        slide("Dentist", dp = -100, slowly = true)
        assertEquals(CalendarPart.AGENDA, spot.part)
        slide("Dentist", dp = -170) { picture("calendar-swiping") }
        assertEquals("half that way, half another", CalendarPart.AGENDA, spot.part)
        slide("Dentist", dp = -220) { assertEquals("past half it counts at once", CalendarPart.DAY, spot.part) }
        slide("Dentist", dp = -100, slowly = true)
        assertEquals(CalendarSpot(CalendarPart.DAY), spot)
    }

    /** All of it: the weeks and the list under them. */
    @Test
    fun swipingTheMonth() {
        spot = CalendarSpot(CalendarPart.MONTH)
        calendar()
        slide("Dentist", dp = -250)
        assertEquals(CalendarSpot(CalendarPart.MONTH, LocalDate.parse("2027-01-01")), spot)
        assertTrue(shows("Jan 2027") && shows("Monday, January 4, 1 event"))
        slide("FRI, JAN 1", dp = 100, slowly = true)
        assertTrue("less than half", shows("Jan 2027"))
        slide("FRI, JAN 1", dp = 100)
        assertEquals("fast", CalendarSpot(CalendarPart.MONTH), spot)
        slide("Dentist", dp = 200, slowly = true)
        assertTrue("more than half", shows("November"))
        slide("SUN, NOV 1", dp = -100)
        slide("Wednesday, December 16, 1 task", dp = 250)
        // The other way round, after a swipe on the weeks.
        slide("SUN, NOV 1", dp = -100, slowly = true)
        assertTrue(texts().toString(), shows("November"))
        assertTrue(did.isEmpty())
    }

    /** The list is so long that the weeks above it are out of view. */
    @Test
    @Config(qualifiers = "w360dp-h500dp-xhdpi")
    fun swipingTheMonthsList() {
        val many = ('A'..'Z').map { sample.task("errand-$it", "Errand $it", day = "2026-12-16") }
        val days = sample.days.days.map { if (it.logicalDate == "2026-12-16") it.copy(tasks = many) else it }
        spot = CalendarSpot(CalendarPart.MONTH, LocalDate.parse("2026-12-16"))

        /** The first that shows. */
        fun errand() = ('A'..'Z').map { "Errand $it" }.first(::inView)
        calendar(sample.source.copy(days = sample.days.copy(days = days)))
        scroll("Wednesday, December 16, 27 tasks", dp = 200)
        repeat(2) { scroll(errand(), dp = 150) }
        assertFalse("the weeks are out of view", inView("Wednesday, December 30"))
        slide(errand(), dp = -250)
        assertEquals(LocalDate.parse("2027-01-01"), spot.day)
        assertTrue(texts().toString(), shows("Jan 2027") && inView("FRI, JAN 1"))
        toTop++
        settle()
        assertTrue(inView("Monday, January 4, 1 event"))
    }

    @Test
    fun changingAnEvent() {
        spot = day("2026-12-17")
        calendar()
        assertFalse("nothing to say about one", opens("Busy"))
        openEvent("Dinner with Sam")
        picture("event")
        tap("Save")
        assertNull("nothing was changed", changed)

        openEvent("Dinner with Sam")
        tap("Calendar")
        tap("Personal")
        tap("Save")
        assertNull("the one it's on already", changed)

        openEvent("Dinner with Sam")
        type("Title", "")
        tap("Save")
        assertTrue("it needs a title", shows("Edit event"))
        type("Title", "Dinner\nwith everyone")
        tap("Day")
        tap("Friday, December 18")
        tap("Starts")
        turn("Hour", 8)
        tap("Set")
        assertTrue("as long as before", texts().containsAll(listOf("Dinner with everyone", "Fri, Dec 18", "8:00 PM", "10:00 PM")))
        tap("Calendar")
        tap("Family")
        picture("event-changed")
        tap("Save")
        assertEquals("event-edit", changed?.kind)
        assertEquals(
            """{"calendar_id":"home","title":"Dinner with everyone","all_day":false,"start":"2026-12-18T20:00:00-05:00","end":"2026-12-18T22:00:00-05:00",""",
            changed?.body?.substringBefore("\"seen\""),
        )

        openEvent("Dinner with Sam")
        type("Title", "Lunch")
        tap("Cancel")
        assertNull("only Save saves", changed)
    }

    @Test
    fun anAllDayEvent() {
        spot = day("2026-12-25")
        calendar()
        openEvent("Christmas")
        assertTrue("a day each", texts().count { it == "Fri, Dec 25" } == 2 && !shows("Day"))
        tap("Ends")
        tap("Sunday, December 27")
        tap("Starts")
        tap("Thursday, December 24")
        assertTrue("its days move along", shows("Thu, Dec 24") && shows("Sat, Dec 26"))
        tap("All day")
        assertTrue("times instead", shows("Day") && !shows("Sat, Dec 26"))
        tap("All day")
        tap("Save")
        assertTrue(changed!!.body, changed!!.body.startsWith("""{"all_day":true,"start":"2026-12-24","end":"2026-12-27","seen":"""))
    }

    /** Two days and a half, with a title that takes more than a line. */
    @Test
    fun aLongEvent() {
        val title = "Cabin with Sam, Alex and the kids, bring the sleeping bags and the good lamp"
        val dinner = sample.days.days.first { it.logicalDate == "2026-12-17" }.events.last()
        editing = TaskEditing(event = dinner.copy(title = title, end = "2026-12-20T15:00:00Z"))
        calendar()
        assertTrue("which day it ends on", shows("Sun, Dec 20, 10:00 AM"))
        picture("event-long", typed = title)
        tap("Day")
        tap("Friday, December 18")
        tap("Save")
        assertEquals("""{"all_day":false,"start":"2026-12-18T19:00:00-05:00","end":"2026-12-21T10:00:00-05:00",""", changed?.body?.substringBefore("\"seen\""))
    }

    @Test
    fun oneOfARepeatingEvent() {
        spot = day("2026-12-09")
        calendar()
        openEvent("Gym")
        picture("event-repeating")
        assertTrue(shows("Changes this event only."))
        assertFalse("it stays on its calendar", opens("Calendar"))
        tap("Day")
        assertTrue("one that's over can be put right", shows("December 2026"))
        tap("Tuesday, December 8")
        assertTrue(shows("Tue, Dec 8"))
    }

    @Test
    fun deletingAnEvent() {
        spot = day("2026-12-17")
        calendar()
        openEvent("Dinner with Sam")
        tap("Delete")
        assertTrue(shows("Delete the event?") && !shows("Save"))
        picture("event-delete")
        tap("No")
        assertTrue("back to the event", shows("Save") && changed == null)
        tap("Delete")
        tap("Yes")
        assertEquals("event-delete" to "dinner", changed?.run { kind to event?.id })
    }

    /** With guests, or on a calendar you only read: it's changed in Google Calendar. */
    @Test
    fun anEventThatsOnlyShown() {
        calendar()
        openEvent("Standup")
        assertTrue(texts().toString(), shows("Mon, Dec 14 · 10:00 – 10:15 AM · Personal"))
        assertFalse(shows("Save") || shows("Delete"))
        picture("event-details")
        tap("Open in Google Calendar")
        val opened = shadowOf(RuntimeEnvironment.getApplication()).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW to "https://www.google.com/calendar/event?eid=standup", opened.action to opened.dataString)
        assertFalse("done here", shows("Open in Google Calendar"))
    }

    @Test
    fun aMonthThatIsntOnThePhone() {
        spot = CalendarSpot(CalendarPart.MONTH, LocalDate.parse("2026-10-01"))
        calendar()
        assertTrue(shows("Loading…"))
        calendar(failed = true)
        assertTrue(shows("Can't reach Cairn") && shows("Not on this phone"))
        spot = CalendarSpot()
        settle()
        assertFalse("what is there still shows", shows("Not on this phone") || shows("Can't reach Cairn"))
        val sync = "Can't reach Cairn. Last synced 8:40 AM."
        spot = day("2026-10-01")
        calendar(status = TodayStatus(sync = sync), failed = true)
        assertTrue(shows(sync) && shows("Not on this phone") && !shows("Can't reach Cairn"))
        picture("calendar-away")
    }

    @Test
    fun aTaskThatKeepsRollingOver() {
        editing = TaskEditing(asking = "ink")
        spot = day("2026-12-16")
        val rolled = sample.today.copy(backlog = sample.today.backlog.map { if (it.id == "ink") it.copy(rolledCount = 5) else it })
        calendar(sample.source.copy(today = rolled))
        assertTrue(shows("Rolled over 5 times."))
        tap("Keep")
        assertEquals(listOf("rolled ink null"), did)
    }

    @Test
    fun nothingFromTheFirstSyncYet() {
        val empty = sample.days.copy(days = sample.days.days.map { it.copy(events = emptyList(), tasks = emptyList()) })
        calendar(sample.source.copy(today = sample.today.copy(events = emptyList(), picks = emptyList(), backlog = emptyList(), goals = emptyList()), days = empty))
        assertTrue(shows("Nothing scheduled") && shows("Up to Sat, Apr 3."))
        picture("calendar-empty")
    }

    /** Friends' phones are wider. */
    @Test
    @Config(qualifiers = "w393dp-h852dp-xhdpi")
    fun onAWiderPhone() {
        calendar()
        picture("calendar-agenda-393")
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun onTheWidestPhone() {
        calendar()
        picture("calendar-agenda-412")
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        calendar()
        picture("calendar-agenda-large-text")
        spot = day("2026-12-17")
        settle()
        picture("calendar-day-large-text")
        openEvent("Dinner with Sam")
        picture("event-large-text")
        tap("Delete")
        picture("event-delete-large-text")
        tap("Cancel")
        tap("Month")
        picture("calendar-month-large-text")
    }

    @Test
    fun largestText() {
        RuntimeEnvironment.setFontScale(2f)
        spot = CalendarSpot(CalendarPart.MONTH)
        calendar()
        picture("calendar-month-largest-text")
        tap("Day")
        picture("calendar-day-largest-text")
    }
}
