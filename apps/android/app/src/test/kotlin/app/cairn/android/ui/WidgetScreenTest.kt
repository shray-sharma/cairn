package app.cairn.android.ui

import androidx.datastore.preferences.core.preferencesOf
import app.cairn.android.PairingStore
import app.cairn.android.Sample
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.data.LocalStore
import app.cairn.android.today.DaySource
import app.cairn.android.widget.TodayWidget
import app.cairn.android.widget.UpcomingWidget
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The widgets on the home screen (SPEC 4.11), at the size they're added in. Android 12 asks a
 * service for a list's rows, which isn't there in a test, so they're drawn as on the newest.
 */
@Config(sdk = [37])
class WidgetScreenTest : ScreenTest() {
    private val sample = Sample()
    private val onBasics = preferencesOf(TodayWidget.BASICS to true)

    private fun saved(source: DaySource) = runBlocking {
        val app = RuntimeEnvironment.getApplication()
        LocalStore.saveSchedule(app, source.schedule)
        LocalStore.saveToday(app, source.today!!)
        LocalStore.saveDays(app, source.days!!)
        LocalStore.saveServerInfo(app, sample.server.info)
        LocalStore.updateState(app) { source.state }
    }

    /** Nine of them, as many people have. */
    private val basics = listOf("Brush teeth", "Shower", "Eat breakfast", "Drink water", "Go outside", "Stretch", "Cook dinner", "Tidy up", "Read")
        .mapIndexed { order, label -> Basic(label, true, order, label) }
    private val withBasics = sample.source.copy(
        schedule = sample.schedule.copy(basics = basics, today = sample.schedule.today.copy(doneBasicIds = basics.take(6).map { it.id })),
    )

    private fun today(name: String, source: DaySource, basics: Boolean = false, width: Int = 316) =
        saved(source).let { widget(TodayWidget { sample.now }, name, if (basics) onBasics else preferencesOf(), width) }

    @Test
    fun theDay() {
        val tapped = today("widget-today", withBasics)
        assertEquals(listOf("Today", "Basics, 6 of 9", "Journal", "Add"), tapped.take(4))
        assertTrue("$tapped", tapped.containsAll(listOf("Renew passport, done", "Book a haircut, not done", "Book a haircut")))
    }

    @Test
    fun theBasics() {
        val tapped = today("widget-today-basics", withBasics, basics = true)
        assertTrue("$tapped", tapped.containsAll(listOf("Brush teeth, done", "Read, not done")) && "Book a haircut" !in tapped)
    }

    @Test
    fun withoutBasics() {
        val none = sample.source.copy(schedule = sample.schedule.copy(basics = emptyList()))
        val tapped = today("widget-today-no-basics", none, basics = true)
        assertTrue("$tapped", tapped.none { it.startsWith("Basics") } && "Book a haircut" in tapped)
    }

    @Test
    @Config(sdk = [31, 37])
    fun whileACheckinWaits() {
        val tapped = today("widget-today-checkin", sample.waiting(10))
        assertTrue("$tapped", tapped.containsAll(MoodWords))
    }

    /** On the narrowest a home screen gives it, and it's about earlier. */
    @Test
    fun aCheckinThatIsOver() {
        val tapped = today("widget-today-checkin-late", sample.waiting(200), width = 250)
        assertTrue("$tapped", tapped.containsAll(MoodWords))
    }

    @Test
    fun whenTheServerIsOutOfReach() {
        val source = sample.source.copy(state = sample.state.copy(lastReachedAt = sample.now.toEpochMilli() - 3 * 60 * 60_000))
        paired("https://pc.example.ts.net")
        today("widget-today-unreachable", source)
        agenda("widget-agenda-unreachable", source)
        // It only syncs at home, so nothing is wrong.
        paired(null)
        today("widget-today-home-only", source)
    }

    /** With a server at [address], or only at home. */
    private fun paired(address: String?) = runBlocking {
        PairingStore(RuntimeEnvironment.getApplication()).run {
            clear()
            learnTailscale(address)
        }
    }

    @Test
    fun withLargeText() {
        RuntimeEnvironment.setFontScale(1.5f)
        today("widget-today-large-text", sample.waiting(10))
    }

    private fun agenda(name: String, source: DaySource) = saved(source).let { widget(UpcomingWidget { sample.now }, name) }

    /** [event] on each of [dates], as the server lists one that goes past a day's end. */
    private fun with(event: CalendarEvent, vararg dates: String) = sample.source.copy(
        today = sample.today.copy(events = if (sample.date in dates) (sample.today.events + event).sortedBy { it.start } else sample.today.events),
        days = sample.days.copy(days = sample.days.days.map { if (it.logicalDate in dates) it.copy(events = (it.events + event).sortedBy { e -> e.start }) else it }),
    )

    private fun event(title: String, start: String, end: String) = sample.events[1].copy(id = title, title = title, start = start, end = end)

    @Test
    fun theAgenda() {
        val tapped = agenda("widget-agenda", sample.source)
        assertEquals(listOf("Agenda", "Hide work", "Add"), tapped.take(3))
        assertTrue("$tapped", tapped.any { "Dentist" in it } && tapped.none { "Standup" in it })
    }

    @Test
    fun theAgendaWithoutWork() {
        val tapped = agenda("widget-agenda-no-work", sample.source.copy(state = sample.state.copy(hideWork = true)))
        assertTrue("$tapped", "Show work" in tapped && tapped.none { "Busy" in it })
    }

    /** Since last night, and it only says when it ends. The night of the 15th is told once more on the 16th. */
    @Test
    fun anEventThatGoesOnIntoTheDay() {
        agenda("widget-agenda-overnight", with(event("Night train", "2026-12-14T03:00:00Z", "2026-12-14T22:30:00Z"), "2026-12-13", "2026-12-14"))
        val tapped = agenda("widget-agenda-overnight-later", with(event("Night train", "2026-12-16T03:00:00Z", "2026-12-16T16:00:00Z"), "2026-12-15", "2026-12-16"))
        assertEquals(listOf("10:00 PM Night train", "to 11:00 AM Night train"), tapped.filter { "Night train" in it })
    }

    /** A widget's row holds ten things at most, so each event is a row. */
    @Test
    fun aDayWithManyEvents() {
        val many = List(12) { event("Call ${it + 1}", "2026-12-15T%02d:00:00Z".format(it + 11), "2026-12-15T%02d:30:00Z".format(it + 11)) }
        val source = sample.source.copy(days = sample.days.copy(days = sample.days.days.map { if (it.logicalDate == "2026-12-15") it.copy(events = many) else it }))
        saved(source)
        val tapped = widget(UpcomingWidget { sample.now }, "widget-agenda-many", height = 620)
        assertEquals(12, tapped.count { "Call " in it })
    }

    @Test
    fun theAgendaWithLargeText() {
        RuntimeEnvironment.setFontScale(1.5f)
        agenda("widget-agenda-large-text", sample.source)
    }

    @Test
    fun nothingYet() {
        assertTrue("Open Cairn to load your tasks." in widget(TodayWidget { sample.now }, "widget-today-empty"))
        assertTrue("Open Cairn to load your events." in widget(UpcomingWidget { sample.now }, "widget-agenda-empty"))
    }
}
