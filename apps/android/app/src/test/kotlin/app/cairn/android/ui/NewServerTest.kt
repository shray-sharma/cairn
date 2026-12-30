package app.cairn.android.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.AppVersion
import app.cairn.android.Connection
import app.cairn.android.Home
import app.cairn.android.Pairing
import app.cairn.android.Sample
import app.cairn.android.SampleHistory
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.KeptHistory
import app.cairn.android.data.LocalStore
import app.cairn.android.entry
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.HistoryView
import app.cairn.android.history.PastDays
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.pastDay
import app.cairn.android.settings.LocalExtras
import app.cairn.android.settings.ServerAnswer
import app.cairn.android.settings.SettingsPage
import app.cairn.android.settings.SettingsView
import app.cairn.android.today.CalendarSpot
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DaySource
import app.cairn.android.today.DayView
import app.cairn.android.today.NewItem
import app.cairn.android.typed
import app.cairn.android.widget.TodayWidget
import app.cairn.android.widget.UpcomingWidget
import java.time.LocalDate
import java.time.LocalDateTime
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment

/** A server where nothing that's optional is set up: no calendar, no voice, no key points. */
class NewServerTest : ScreenTest() {
    private val sample = Sample()
    private val today = LocalDate.parse(sample.date)

    /** As it was with everything, so whatever still shows is left from then. */
    private val before = sample.source.copy(extras = sample.noExtras)

    /** Set up a moment ago. */
    private val new = before.copy(
        today = sample.today.copy(events = emptyList(), picks = emptyList(), backlog = emptyList(), goals = emptyList(), subtasks = emptyList(), doneBasicIds = emptyList()),
        schedule = sample.schedule.copy(today = sample.schedule.today.copy(doneBasicIds = emptyList())),
        days = sample.days.copy(days = sample.days.days.map { it.copy(events = emptyList(), tasks = emptyList()) }),
    )
    private var editing by mutableStateOf(TaskEditing())
    private var card: OpenCard? by mutableStateOf(null)
    private val tasks = TaskActions({ _, _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, { _, _ -> }, { editing = TaskEditing() }, {}, SheetActions({}, {}, {}), {}, {})

    private fun bare(screen: @Composable () -> Unit) = show { CompositionLocalProvider(LocalExtras provides sample.noExtras, content = screen) }

    private fun tabs(tab: Tab, content: @Composable (androidx.compose.ui.unit.Dp) -> Unit) =
        bare { MainScreen(tab, {}, today, emptyList(), editing, tasks, onJournal = {}) { _, bottom -> content(bottom) } }

    private fun showToday(source: DaySource) = tabs(Tab.TODAY) { bottom ->
        val actions = TodayActions(
            {}, {}, { _, _ -> }, {}, { _, _ -> }, {}, {}, {}, {}, {}, tasks,
            CardActions({ card = card?.copy(mood = it) }, {}, {}, { change -> card = card?.let(change) }, {}, {}, VoiceHooks({ _, _ -> error("not used") }, {})),
        )
        TodayScreen(DayView.of(source, sample.now), card, TodayStatus(), null, actions, "", bottom)
    }

    @Test
    fun theDay() {
        showToday(new)
        picture("new-server-today")
        assertTrue(shows("Journal"))
        editing = TaskEditing(adding = NewItem.blank(LocalDateTime.parse("2026-12-14T15:00")))
        settle()
        picture("new-server-add")
        assertTrue(shows("Task") && shows("Note") && !shows("Event"))
    }

    @Test
    fun whatWasThereBefore() {
        card = OpenCard(sample.slot(Slot.EVENING, -10), past = false, basics = emptyList())
        showToday(before)
        assertTrue("no events", shows("1 of 3 picks done") && !shows("Dentist"))
        assertTrue(shows("Write about it") && !shows("Talk about it"))
        tap("Good")
        picture("new-server-checkin-evening")
        assertTrue(shows("Write about it"))
        tap("Add a note")
        assertFalse(shows("Talk about it") || shows("Record"))
        assertNull(before.event("me", "dentist"))
    }

    private fun showCalendar(source: DaySource, spot: CalendarSpot = CalendarSpot()) = tabs(Tab.CALENDAR) { bottom ->
        CalendarScreen(CalendarView.of(source, spot, sample.now), TodayStatus(), null, CalendarActions({}, {}, {}, tasks), bottom)
    }

    @Test
    fun theCalendar() {
        showCalendar(new)
        picture("new-server-calendar")
        assertTrue(shows("No tasks"))
    }

    @Test
    fun theCalendarFromBefore() {
        showCalendar(before.copy(state = sample.state.copy(hideWork = true)))
        assertTrue("tasks stay on their days", shows("Order printer ink"))
        assertFalse(shows("Dentist") || shows("Lunch") || shows("Show work") || shows("Hide work"))
    }

    private var spot by mutableStateOf(HistorySpot())
    private val listening = JournalActions({}, { _, _ -> }, {}, {}, {}, {}, { _, _ -> }, {}, {}, {})

    private fun showHistory(source: DaySource, past: PastDays, journal: List<JournalEntry> = emptyList()) = tabs(Tab.HISTORY) { bottom ->
        HistoryScreen(HistoryView.of(past, journal, source, spot, today), JournalState(), TodayStatus(), HistoryActions({ spot = it }, {}, { _, _, _ -> }, { _, _, _ -> }, {}, listening), bottom)
    }

    @Test
    fun history() {
        showHistory(new, PastDays().with(KeptHistory(1, List(30) { pastDay(today.minusDays(29L - it).toString()) }), whole = true))
        picture("new-server-history")
        assertTrue(shows("Nothing recorded yet"))
        tap("Patterns")
        assertTrue(shows("Not enough days yet"))
    }

    /** The first check-in is in. */
    @Test
    fun historyOnItsFirstDay() {
        val first = pastDay(sample.date, checkins = listOf(app.cairn.android.checkin(sample.date, 4)), basics = listOf("teeth"), done = listOf("teeth"))
        showHistory(new, PastDays().with(KeptHistory(1, List(29) { pastDay(today.minusDays(29L - it).toString()) } + first)))
        picture("new-server-history-first-day")
        tap("Basics")
        assertFalse("nothing to compare with", shows("Screen time") || shows("Events"))
    }

    /** What was recorded with everything there. */
    @Test
    fun historyFromBefore() {
        showHistory(before, PastDays().with(SampleHistory.kept()), SampleHistory.journal)
        assertTrue(shows("Mood"))
        assertFalse(texts().any { "event" in it })
        spot = HistorySpot(open = today.minusDays(2))
        settle()
        assertTrue(shows("CHECK-INS") && shows("JOURNAL") && !shows("EVENTS"))
    }

    /** What was said while there was voice still plays, but it can't be transcribed again. */
    @Test
    fun theJournal() {
        val entries = listOf(
            typed("heron", "2026-12-14", "2026-12-14T18:30:00Z", "Saw a heron by the canal."),
            entry("failed", "2026-12-14", "2026-12-14T16:00:00Z", 40.0, "", status = JournalEntry.Status.FAILED),
        ) + SampleHistory.journal
        val journal = JournalState(waiting = listOf(WaitingEntry("w", "2026-12-14T19:30:00Z", 0.0, "The bread rose this time.")))
        val view = HistoryView.of(PastDays(), entries, before, HistorySpot(), today)
        tabs(Tab.JOURNAL) { bottom -> EntriesScreen(view, journal, null, listening, {}, { error("not offered") }, bottom) }
        picture("new-server-journal")
        assertTrue(texts().toString(), texts().containsAll(listOf(SEARCH, "The bread rose this time.", "Saw a heron by the canal.", "Voice is off, so there's no text yet", "Play")))
        assertFalse(shows("Couldn't transcribe it") || shows("Try again") || shows("Record"))
        assertFalse("there are entries, and it can't be turned on here", shows("Turn on voice"))
        assertEquals("only in the tab bar", 1, texts().count { it == "Write" })
        type(SEARCH, "slept")
        tap("More")
        assertTrue(shows("Delete") && !shows("Re-transcribe"))
    }

    @Test
    fun settings() {
        var page by mutableStateOf(SettingsPage.LIST)
        val nothing = PhoneActions({}, {}, {}, {}, {}, {}, {}, {}, {})
        val actions = SettingsActions({ page = it }, {}, {}, {}, { _, _ -> }, {}, { _, _ -> }, {}, {}, {}, {}, {}, {}, nothing, {}, {}, {}, {})
        val server = sample.server.copy(info = sample.server.info.copy(extras = sample.noExtras), leaves = emptyList())
        val view = SettingsView(sample.settings, sample.schedule.basics, null, sample.devices, server = ServerAnswer(server))
        val home = Home(Pairing("https://pc.local:8443", "d", "t"), Connection.Ok("Phone", atHome = true), extras = sample.noExtras, app = AppVersion("1.0.0"))
        bare { SettingsScreen(page, home, view, sample.now, unsent = false, actions) }
        picture("new-server-settings")
        assertFalse("none can be connected", shows("Calendar"))
        page = SettingsPage.PHONE
        settle()
        assertTrue(shows("Picks, the backlog and basics.") && !shows("Agenda"))
        page = SettingsPage.SERVER
        settle()
        assertTrue(opensAs("Nothing", "Open"))
        page = SettingsPage.LEAVES
        settle()
        picture("new-server-settings-leaves")
        assertTrue(texts().any { "journal entries" in it })
    }

    private fun saved(extras: Boolean, today: TodayResponse) = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        LocalStore.saveSchedule(app, sample.schedule)
        LocalStore.saveToday(app, today)
        LocalStore.saveDays(app, sample.days)
        LocalStore.saveServerInfo(app, sample.server.info.let { if (extras) it else it.copy(extras = sample.noExtras) })
    }

    @Test
    fun theTodayWidget() {
        saved(extras = false, sample.today)
        widget(TodayWidget { sample.now }, "new-server-widget-today")
    }

    @Test
    fun theAgendaWidget() {
        saved(extras = false, sample.today)
        widget(UpcomingWidget { sample.now }, "new-server-widget-agenda")
    }
}
