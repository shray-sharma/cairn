package app.cairn.android

import android.content.Intent
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.HistoryCheckin
import app.cairn.android.api.model.PhoneApp
import app.cairn.android.api.model.Slot
import app.cairn.android.data.KeptHistory
import app.cairn.android.data.KeptJournal
import app.cairn.android.data.LocalStore
import app.cairn.android.journal.Journal
import app.cairn.android.journal.JournalQueue
import app.cairn.android.today.EventActivity
import app.cairn.android.ui.SEARCH
import java.io.File
import java.time.Instant
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The whole app without its server: the calendar, its events, History and the journal. */
class AppTabsTest : OfflineTest() {
    /** The calendar has three months on the phone. What's done in it shows at once and waits, as on Today. */
    @Test
    fun theCalendarWithoutTheServer() {
        saved(sample.source)
        val app = open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("Calendar")
        until("the agenda") { shows("Pick up the bike") }
        tap("Order printer ink")
        until("the tick") { shows("Wednesday, December 16") }

        tap("Day")
        tap("Thursday, December 17, 2 events")
        tap("Hide work")
        until("work is gone") { !shows("Busy") }
        assertTrue("from the widget too", runBlocking { LocalStore.state(this@AppTabsTest.app) }.hideWork)
        tap("Add")
        assertTrue("an event, for that day", shows("Thu, Dec 17"))
        tap("All day")
        type("Title", "Concert")
        tap("Add")
        until("it's there") { shows("Concert") && shows("Thursday, December 17, 2 events") }
        assertFalse("so it doesn't say so", shows("Added"))
        assertEquals(listOf("task", "event"), queue().map { it.kind })
        assertTrue(queue().last().body, "\"start\":\"2026-12-17\"" in queue().last().body)
        openEvent("Concert")
        type("Title", "Concert, doors at 7")
        tap("Save")
        until("it's changed before it's sent") { shows("Concert, doors at 7") }
        assertEquals(listOf("task", "event", "event-edit"), queue().map { it.kind })

        tap("Agenda")
        tap("Add")
        assertTrue("an event, but not for the day chosen in Day", shows("Starts") && !shows("Thu, Dec 17"))
        tap("Cancel")
        openTask("Order printer ink")
        tap("Delete")
        until("it's gone") { shows("Deleted") && !shows("Order printer ink") }
        tap("Undo")
        until("it's back") { shows("Order printer ink") }

        tap("Month")
        assertTrue("the day chosen in Day", shows("THU, DEC 17"))
        tap("Add")
        assertTrue("that day here too", shows("Thu, Dec 17") && shows("Starts"))
        tap("Cancel")
        tap("Earlier month")
        until("November isn't here") { shows("Not on this phone") && texts().any { it.startsWith("Can't reach Cairn") } }
        back()
        until("Today") { shows("Book a haircut") }
        tap("Calendar")
        until("where it was left") { shows("November") }
        tap("Calendar")
        until("a second tap goes to today") { shows("December") && shows("MON, DEC 14") }
        tap("Day")
        tap("Wednesday, December 16")
        tap("Calendar")
        until("in Day too") { shows("Mon, Dec 14") }
        // A check-in's notification opens Today.
        app.newIntent(Intent().putExtra(MainActivity.EXTRA_SLOT, "evening").putExtra(MainActivity.EXTRA_DATE, sample.date))
        until("Today again") { shows("Book a haircut") }
    }

    /** History has a month on the phone. What's changed in it shows at once and waits. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun historyWithoutTheServer() {
        saved(sample.source)
        runBlocking { LocalStore.saveHistory(app, SampleHistory.kept()) }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("History")
        until("the days") { shows("LAST WEEK") }
        until("it says so") { texts().any { it.startsWith("Can't reach Cairn. Last synced ") } }

        openRow("Sat, Dec 12", "Open")
        assertTrue(shows("11:05 AM · Bad") && !shows("Busy"))
        openRow("Morning", "Change mood")
        tap("Great")
        until("the right mood") { shows("11:05 AM · Great") }
        tap("Go outside")
        until("the tick") { shows("✓ Go outside") }
        tap("Show work")
        until("work too") { shows("Busy") }
        assertFalse("apart from the calendar's", runBlocking { LocalStore.state(app) }.hideWork)
        assertEquals(listOf("""mood {"mood":5}""", """basic outside{"logical_date":"2026-12-12","done":true}"""), sent())

        tap("History")
        until("back at the days, with both") { shows("4 of 4 basics") && shows("3 events") && shows("Great") }
        assertTrue(texts().any { it.endsWith("Changes are sent later.") })
        tap("Range")
        tap("90 days")
        until("those aren't here") { shows("Not on this phone") }

        tap("Add")
        type("Title", "Buy stamps")
        tap("Add")
        until("it isn't on this tab, so it says so") { shows("Added") }
        back()
        until("Today") { shows("Book a haircut") }
    }

    /** The journal is on the phone too, with what's still to be uploaded. Changing an entry needs the server. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun theJournalWithoutTheServer() {
        saved(sample.source)
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        val sound = File(app.cacheDir, "recording.ogg").apply { writeText("sound") }
        JournalQueue.add(app, sound, Instant.parse("2026-12-14T19:30:00Z").toEpochMilli(), 12.0)
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("Journal")
        until("the entries") { shows("Waiting to upload") && shows("Slept better after the walk.") }
        until("it says so") { texts().any { it.startsWith("Can't reach Cairn. Last synced ") } }

        tap("More")
        tap("Delete")
        tap("Yes")
        until("the one that's only here") { !shows("Waiting to upload") }
        assertTrue("is gone", JournalQueue.read(app).isEmpty() && File(app.filesDir, "journal-pending").list().isNullOrEmpty())
        tap("More")
        tap("Delete")
        tap("Yes")
        until("the rest can't be deleted now") { shows("Can't reach Cairn") && shows("Slept better after the walk.") }

        type(SEARCH, "soup half")
        tap("Edit")
        type("Transcript", "The stew worked with half the salt.")
        tap("Save")
        until("nor saved") { shows("Can't reach Cairn") && canTap("Save") }
        // Another tab, and back.
        tap("Today")
        until("Today") { shows("Book a haircut") }
        tap("History")
        until("only on its own tab") { shows("Patterns") }
        tap("Journal")
        until("what was typed is still there") { shows("The stew worked with half the salt.") }
        back()
        tap("Yes")
        until("the search is too") { shows("soup half") && shows("The soup worked with half the salt.") }
    }

    /** From Today's note to the days, and what was open there. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun swipingWithoutTheServer() {
        saved(sample.source)
        runBlocking {
            LocalStore.saveHistory(app, SampleHistory.kept())
            LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) }
        }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        type("Note", "Shelf: 25 cm")
        slide("BASICS", dp = -250)
        until("the agenda") { selected("Calendar") && shows("Pick up the bike") }
        until("the note is saved") { runBlocking { LocalStore.note(app) }.text == "Shelf: 25 cm" }
        slide("December", dp = -250)
        until("the entries") { selected("Journal") && shows("Slept better after the walk.") }
        slide("Slept better after the walk.", dp = -250)
        until("the days") { selected("History") && shows("LAST WEEK") }
        openRow("Sat, Dec 12", "Open")
        slide("CHECK-INS", dp = 250)
        assertTrue("a day is left first", shows("CHECK-INS") && selected("History"))
        // Its text, changed, stays. The day under it is closed as its tab is left.
        tap("Journal")
        until("the journal") { shows("Slept better after the walk.") }
        slide("Journal", dp = -250) {
            assertTrue("the days are what comes into view", shows("LAST WEEK") && !shows("CHECK-INS"))
        }
        assertTrue(selected("History"))
    }

    private fun withoutVoice() = runBlocking { LocalStore.saveServerInfo(app, sample.server.info.copy(extras = sample.noExtras)) }

    /** Settings opens over the tabs, and leads back to where it was opened. */
    @Test
    @Config(qualifiers = "w360dp-h400dp-mdpi")
    fun settingsOverTheTabs() {
        saved(sample.source)
        withoutVoice()
        runBlocking {
            LocalStore.saveSettings(app, sample.settings)
            LocalStore.saveHistory(app, SampleHistory.kept())
        }
        shadowOf(app.getSystemService(android.app.NotificationManager::class.java)).setNotificationsEnabled(false)
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") && shows("Check-ins need a phone setting changed") }
        tap("Open")
        assertTrue("a page from Today", shows("This phone") && canTap("Allow"))
        back()
        assertTrue("leads back there", selected("Today") && shows("Book a haircut"))

        tap("History")
        tap("Patterns")
        until("the last part") { shows("Not on this phone") }
        tap("Settings")
        until("what the phone has of them") { shows("4 check-ins · day ends at 5:00 AM") && shows("Can't reach Cairn") }
        scroll("Basics", dp = 200)
        assertFalse(inView("Day and check-ins"))
        tap("Server")
        assertTrue("it checks", shows("Disconnect this phone"))
        until("it has checked") { shows("Not connected") }
        tap("Details")
        assertTrue(shows(address))
        back()
        back()
        assertFalse("where the list was", inView("Day and check-ins"))
        back()
        assertTrue(selected("History") && selected("Patterns"))
    }

    /** What's typed stays through whatever happens to the app, until it's saved or discarded. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun typingAnEntryWithoutTheServer() {
        fun draft() = runBlocking { LocalStore.journalDraft(app) }
        fun write() {
            tap("Journal")
            tap("Write")
            until("the page") { shows("Journal entry") }
        }
        saved(sample.source)
        withoutVoice()
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        val app = open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        write()
        type("Journal entry", "Saw a heron")
        until("it's kept once typing stops") { draft() == "Saw a heron" }
        type("Journal entry", "Saw a heron by the canal.")
        app.newIntent(Intent().putExtra(MainActivity.EXTRA_SLOT, "evening").putExtra(MainActivity.EXTRA_DATE, sample.date))
        until("Today, from a check-in's notification") { shows("Book a haircut") }
        until("all of it is kept") { draft() == "Saw a heron by the canal." }
        write()
        assertTrue("it's back", shows("Saw a heron by the canal."))
        type("Journal entry", "Saw a heron by the canal, again.")
        reopen()
        until("the day") { shows("Book a haircut") }
        until("the app was closed") { draft() == "Saw a heron by the canal, again." }
        write()
        assertTrue("it's back", shows("Saw a heron by the canal, again."))
        assertTrue("nothing waits yet", JournalQueue.read(this.app).isEmpty())

        tap("Save")
        until("it's in the journal") { selected("Journal") && shows("Waiting to upload") && shows("Saw a heron by the canal, again.") }
        assertEquals("Saw a heron by the canal, again.", JournalQueue.read(this.app).single().text)
        until("and nowhere else") { draft() == null }

        // It's uploaded. What it says is on the screen all along.
        val waiting = JournalQueue.read(this.app).single()
        runBlocking { Journal.put(this@AppTabsTest.app, typed(waiting.id, sample.date, waiting.recordedAt, waiting.text!!)) }
        JournalQueue.delete(this.app, waiting.id)
        until("it's the server's") {
            assertTrue("never out of both", shows("Saw a heron by the canal, again."))
            !shows("Waiting to upload")
        }
        assertTrue(shows("Saw a heron by the canal, again."))

        write()
        assertFalse("a new one", canTap("Save"))
        type("Journal entry", "Never mind")
        until("it's kept") { draft() == "Never mind" }
        back()
        tap("Yes")
        assertTrue(selected("Journal"))
        until("it's gone") { draft() == null }
    }

    /** The widget's button, and the check-in's: where there's no voice it's the page to type on. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun theJournalFromOutside() {
        saved(sample.source)
        val journal = Intent().putExtra(MainActivity.EXTRA_JOURNAL, true)
        val app = open(MainActivity::class.java, journal)
        focusWindow()
        until("a recording") { shows("Stop and save") || shows("Type instead") }
        tap("Type instead")
        until("typing instead") { shows("Journal entry") }
        type("Journal entry", "Half a thought")
        runBlocking { LocalStore.saveServerInfo(this@AppTabsTest.app, sample.server.info.copy(extras = sample.noExtras)) }
        app.newIntent(journal)
        assertTrue("it's still there", shows("Half a thought"))
        app.newIntent(Intent().putExtra(MainActivity.EXTRA_SLOT, "evening").putExtra(MainActivity.EXTRA_DATE, sample.date))
        until("Today") { shows("Book a haircut") }
        tap("Journal")
        until("it has heard that there's no voice") { !shows("Record") }
        app.newIntent(journal)
        until("typing, right away") { shows("Half a thought") && focused("Journal entry") }

        app.newIntent(Intent().putExtra(MainActivity.EXTRA_SLOT, "evening").putExtra(MainActivity.EXTRA_DATE, sample.date))
        until("Today again") { shows("Settings") }
        tap("Settings")
        tap("Server")
        tap("Disconnect this phone")
        until("it says that goes too") { texts().any { "What it hasn't sent yet is deleted." in it } }
        tap("Yes")
        until("it's disconnected") { !shows("Disconnect this phone") }
        until("and that has gone") { runBlocking { LocalStore.journalDraft(this@AppTabsTest.app) } == null }
    }

    @Test
    fun aNewVersionOnEveryTab() {
        saved(sample.source)
        runBlocking {
            LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) }
            LocalStore.saveServerInfo(app, sample.server.info.copy(phoneApp = PhoneApp(Int.MAX_VALUE, "9.9.9", 9)))
        }
        val ready = "Cairn 9.9.9 is ready."
        open(MainActivity::class.java)
        until("it's offered") { shows(ready) }
        for (tab in listOf("Calendar", "History", "Journal")) {
            tap(tab)
            until("on $tab") { selected(tab) && shows(ready) && canTap("Update") }
        }
        // Installing it closes the app, and what's typed here would be lost.
        until("the entries") { opens("Edit") }
        type(SEARCH, "soup half")
        tap("Edit")
        until("not next to an edit") { shows("Save") && !shows(ready) }
        back()
        until("it's back") { shows(ready) }
        tap("Later")
        until("gone") { !shows(ready) }
        tap("Today")
        until("there too") { shows("Book a haircut") && !shows(ready) }
    }

    /** An entry is put right on the tab where it was opened, and closing it leads back there. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun correctingOnTwoTabs() {
        saved(sample.source)
        runBlocking {
            LocalStore.saveHistory(app, SampleHistory.kept())
            LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) }
        }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("History")
        until("the days") { shows("LAST WEEK") }
        openRow("Sat, Dec 12", "Open")
        until("its entry") { shows("JOURNAL") && opens("Edit") }
        tap("Edit")
        type("Transcript", "Film night was long.")
        tap("Journal")
        until("the entries, not that text") { shows("Slept better after the walk.") }
        type(SEARCH, "soup half")
        tap("Edit")
        assertTrue(shows("The soup worked with half the salt."))
        back()
        until("back in the journal") { shows("soup half") }
        tap("History")
        until("what was typed there") { shows("Film night was long.") }
        back()
        tap("Yes")
        until("back in History") { shows("LAST WEEK") }
    }

    /** Keeping a check-in's recording shows at once, and goes back when the server can't be told. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun aClipWithoutTheServer() {
        saved(sample.source)
        fun HistoryCheckin.spoken() = if (slot == Slot.MORNING) copy(clips = listOf(clip("slept", 34.0, days = 4.5))) else this
        val days = SampleHistory.days(30).map { day -> if (day.logicalDate == "2026-12-12") day.copy(checkins = day.checkins.map { it.spoken() }) else day }
        runBlocking { LocalStore.saveHistory(app, KeptHistory(1, days)) }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("History")
        until("the days") { shows("LAST WEEK") }
        openRow("Sat, Dec 12", "Open")
        tap("Keep")
        until("it isn't kept") { shows("Can't reach Cairn") && shows("Goes in 5 days") }
        tap("Delete")
        tap("Yes")
        until("nor deleted") { shows("Can't reach Cairn") && shows("Goes in 5 days") }
        assertEquals("nothing changed on the phone either", days, runBlocking { LocalStore.history(app) }!!.days)
    }

    /** Offline, an event on Today is changed and deleted at once. */
    @Test
    fun changingAnEventWithoutTheServer() {
        // At its own time, so its events are on its day.
        saved(Sample().source)
        open(MainActivity::class.java)
        until("the day") { shows("Dentist") }
        openEvent("Dentist")
        type("Title", "Checkup")
        tap("Save")
        until("the new title") { shows("Checkup") && !shows("Dentist") }
        assertEquals("""{"title":"Checkup"}""", queue().single().body)
        openEvent("Checkup")
        tap("Delete")
        tap("Yes")
        until("it's gone") { shows("1 event · 1 of 3 picks done") && !shows("Checkup") }
        assertEquals("its new title needn't be sent", listOf("event-delete"), queue().map { it.kind })
    }

    /** An event on the widget opens its sheet, with nothing behind it. */
    @Test
    fun anEventFromTheWidget() {
        val dentist = sample.events[1]
        fun tapped(event: CalendarEvent) = open(EventActivity::class.java, EventActivity.intent(app, event)).get()
        saved(sample.source)
        val activity = tapped(dentist)
        until("the sheet") { shows("Edit event") }
        type("Title", "Checkup")
        tap("Save")
        until("it closes") { activity.isFinishing }
        assertEquals("""{"title":"Checkup"}""", queue().single().body)

        val gone = tapped(dentist.copy(id = "gone"))
        until("nothing to show") { gone.isFinishing }
    }
}
