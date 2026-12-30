package app.cairn.android

import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.os.Looper
import android.provider.Settings
import app.cairn.android.api.model.Slot
import app.cairn.android.data.LocalNote
import app.cairn.android.data.LocalStore
import app.cairn.android.today.AddActivity
import java.time.LocalDate
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowBuild

/** The whole app without its server: Today, adding, check-ins and Settings. */
class AppTest : OfflineTest() {
    @Test
    fun aDayWithoutTheServer() {
        saved(sample.waiting(ago = 60).let { it.copy(today = sample.today) }, afternoon)
        open(MainActivity::class.java)
        until("the check-in") { shows("How's the afternoon?") }
        until("it says so") { texts().any { it.startsWith("Can't reach Cairn") } }

        tap("Good")
        tap("Awful")
        tap("Low")
        until("three answers") { queue().size == 3 }
        val answer = """answer {"slot":"afternoon","logical_date":"${sample.date}""""
        assertEquals(listOf("$answer,\"mood\":4}", "$answer,\"mood\":1}", "$answer,\"energy\":2}"), sent())
        val ids = queue().map { Regex("answer_id\":\"([^\"]+)").find(it.body)!!.groupValues[1] }.toSet()
        assertTrue("one answer, changed", ids.size == 1)
        assertTrue("open until Done", shows("Done"))
        tap("Done")
        until("the card has gone") { !shows("How's the afternoon?") }

        tap("Book a haircut")
        until("the tick") { shows("2 events · 2 of 3 picks done") }
        assertEquals("""task haircut{"status":"done","done_on":"${sample.date}"}""", sent().last())
        until("and says it's waiting") { texts().any { it.endsWith("Changes are sent later.") } }
        assertFalse("stays answered", shows("How's the afternoon?"))
    }

    /** Every change to a task, offline: it shows at once and waits in the order it was made. */
    @Test
    fun changingTasksWithoutTheServer() {
        saved(sample.source)
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }

        openTask("Book a haircut")
        type("Name", "Book a trim")
        tap("Done")
        until("the new name") { shows("Book a trim") }

        openTask("Call the plumber")
        tap("Delete")
        until("it has gone") { shows("Deleted") && !shows("Call the plumber") }
        tap("Undo")
        until("it's back") { shows("Call the plumber") && !shows("Deleted") }

        act("Call the plumber", "Move up")
        until("the order") { queue().size == 5 }
        openTask("Call the plumber")
        type("Note", "Ask about Thursday.")
        // Leaving the app saves what was typed.
        pauseAndResume()
        until("the note") { queue().size == 6 }
        tap("Move to backlog")
        until("one pick fewer") { shows("PICKS · 2") }

        assertEquals(
            listOf(
                """edit haircut{"title":"Book a trim"}""",
                """edit plumber{"status":"dropped"}""",
                """edit plumber{"status":"open"}""",
                """pick plumber{"before":null}""",
                """pick plumber{"before":"haircut"}""",
                """edit plumber{"description":"Ask about Thursday."}""",
                "unpick plumber{}",
            ),
            sent(),
        )
        assertEquals(setOf(sample.date), queue().filter { it.kind in listOf("pick", "unpick") }.map { it.date }.toSet())
    }

    /** A new task shows at once, and can be changed before the server knows it. */
    @Test
    fun addingWithoutTheServer() {
        saved(sample.source.copy(today = sample.today.copy(events = emptyList(), picks = emptyList(), backlog = emptyList(), goals = emptyList(), subtasks = emptyList())))
        open(MainActivity::class.java)
        until("the day") { shows("PICKS · 0") }
        tap("Add")
        type("Title", "Buy stamps")
        tap("Add another")
        assertTrue("open for the next one", shows("Added") && !shows("Buy stamps"))
        type("Title", "Post the letters")
        tap("Today")
        tap("Add")
        until("both") { shows("PICKS · 1") && shows("BACKLOG · 1") }
        openTask("Post the letters")
        type("Name", "Post the parcel")
        tap("Done")
        until("the new name") { shows("Post the parcel") }

        val (stamps, letters) = queue().filter { it.kind == "new" }.map { it.taskId!! }
        assertEquals(listOf("new $stamps", "new $letters", "pick $letters", "edit $letters"), queue().map { "${it.kind} ${it.taskId}" })

        tap("Add")
        tap("Note")
        type("Title", "Ask about the lease")
        tap("Add")
        until("it isn't on Today, so it says so") { shows("Added") }
        assertEquals("capture", queue().last().kind)
    }

    /** The + on the widget opens the same sheet, with nothing behind it. */
    @Test
    fun addingFromTheWidget() {
        saved(sample.source)
        val activity = open(AddActivity::class.java).get()
        until("the sheet") { shows("Add another") }
        type("Title", "Buy stamps")
        tap("Add another")
        type("Title", "Haircut")
        tap("Event")
        tap("Add")
        until("it closes") { activity.isFinishing }
        assertEquals(listOf("new", "event"), queue().map { it.kind })
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun theScratchNoteWithoutTheServer() {
        saved(sample.source)
        fun note() = runBlocking { LocalStore.note(app) }
        runBlocking { LocalStore.updateNote(app) { LocalNote("Shelf: 25 cm", base = "Shelf: 25 cm") } }
        open(MainActivity::class.java)
        until("the note") { shows("Shelf: 25 cm") }
        type("Note", "Shelf: 25 cm, two")
        type("Note", "Shelf: 25 cm, two of them")
        // Leaving the app saves what was typed.
        pauseAndResume()
        until("it's kept") { note().text == "Shelf: 25 cm, two of them" }
        assertEquals("for the server to tell what changed", "Shelf: 25 cm", note().base)
        until("and says it's waiting") { texts().any { it.endsWith("Changes are sent later.") } }

        // Another device's change arrives.
        runBlocking { LocalStore.updateNote(app) { LocalNote("Shelf: done", base = "Shelf: done") } }
        until("the new text") { shows("Shelf: done") }
        // Not while something is being typed. That starts from the text it was typed over.
        type("Note", "Shelf: done!")
        runBlocking { LocalStore.updateNote(app) { LocalNote("Milk", base = "Milk") } }
        until("it's saved") { note().text == "Shelf: done!" }
        assertEquals("Shelf: done", note().base)
    }

    @Test
    fun oneThatKeepsRollingOverIsAskedAbout() {
        val ink = sample.today.backlog.first { it.id == "ink" }.copy(rolledCount = 3)
        // On its own, so it's on the screen.
        saved(sample.source.copy(today = sample.today.copy(events = emptyList(), picks = emptyList(), backlog = listOf(ink), subtasks = emptyList())))
        open(MainActivity::class.java)
        until("the backlog") { shows("Order printer ink") }
        openTask("Order printer ink")
        tap("Today")
        tap("Done")
        until("the question") { shows("Rolled over 3 times.") }
        assertEquals(emptyList<String>(), sent())
        tap("Keep")
        until("picked") { shows("PICKS · 1") }
        assertEquals(listOf("keep ink{}", """pick ink{"before":null}"""), sent())
        assertFalse(shows("Rolled over 3 times."))
    }

    /** Each morning the backlog is open, to pick from. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-mdpi")
    fun foldingTheBacklogForTheDay() {
        saved(sample.source)
        fun folded() = runBlocking { LocalStore.state(app) }.backlogFoldedOn
        open(MainActivity::class.java)
        until("the day") { shows("Fix the shelf") }
        tap("BACKLOG · 3")
        until("it's folded") { !shows("Fix the shelf") && shows("BACKLOG · 3") }
        assertEquals(sample.date, folded())
        tap("BACKLOG · 3")
        until("and open") { shows("Fix the shelf") && folded() == null }
        runBlocking { LocalStore.updateState(app) { it.copy(backlogFoldedOn = LocalDate.parse(sample.date).minusDays(1).toString()) } }
        settle()
        assertTrue("yesterday's", shows("Fix the shelf"))
        runBlocking { LocalStore.updateState(app) { it.copy(backlogFoldedOn = sample.date) } }
        until("today's") { !shows("Fix the shelf") }
    }

    /** Samsung's own page, or whichever of the others the phone has. */
    @Test
    fun whereAButtonLeads() {
        ShadowBuild.setManufacturer("samsung")
        saved(sample.source)
        val activity = open(MainActivity::class.java).get()
        until("the day") { shows("Book a haircut") }
        tap("Settings")
        tap("This phone")
        fun opened() = generateSequence { shadowOf(activity).nextStartedActivity }.toList().map { it.action to it.`package` }
        opened()
        tap("Open")
        assertEquals(listOf("com.samsung.android.sm.ACTION_OPEN_CHECKABLE_LISTACTIVITY" to "com.samsung.android.lool"), opened())
        shadowOf(app).checkActivities(true)
        val packages = shadowOf(app.packageManager)
        for (action in listOf(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Intent.ACTION_POWER_USAGE_SUMMARY)) {
            val page = ComponentName("com.android.settings", action)
            packages.addActivityIfNotPresent(page)
            packages.addIntentFilterForActivity(page, IntentFilter(action).apply {
                addCategory(Intent.CATEGORY_DEFAULT)
                if (action == Settings.ACTION_APPLICATION_DETAILS_SETTINGS) addDataScheme("package")
            })
            tap("Open")
            assertEquals("the first there is", listOf(action to null), opened())
        }
    }

    @Test
    fun skippingACheckin() {
        saved(sample.waiting(ago = 60).let { it.copy(today = sample.today) }, afternoon)
        open(MainActivity::class.java)
        until("the check-in") { shows("Skip") }
        tap("Skip")
        until("the answer") { queue().size == 1 }
        assertTrue(sent().single(), sent().single().endsWith("\"skipped\":true}"))
        until("the card has gone") { !shows("How's the afternoon?") }
    }

    @Test
    fun lateNightFillsTheScreenAndGoesBackToToday() {
        val late = sample.slot(Slot.LATE_NIGHT, -10)
        saved(sample.source.copy(schedule = sample.schedule.copy(slots = listOf(late))), late)
        val activity = open(MainActivity::class.java).get()
        until("the question") { shows("Do you actually want to be up?") }
        tap("Yes")
        until("what they're up to") { shows("What are you up to?") }
        tap("Gaming")
        tap("Done")
        until("Today") { shows("Book a haircut") }
        assertEquals(listOf("\"late_night\":\"intentional\"}", "\"tags\":[\"Gaming\"]}"), sent().map { it.substringAfter("\"${sample.date}\",") })
        tap("Settings")
        tap("Server")
        until("it has checked") { shows("Not connected") && canTap("Try again") }
        tap("Details")
        assertTrue(shows(address))
        repeat(3) { activity.onBackPressedDispatcher.onBackPressed() }
        until("Today again") { shows("Book a haircut") }
    }

    /** They're on the phone to look at, but changing one takes the server. */
    @Test
    fun settingsWithoutTheServer() {
        saved(sample.source)
        runBlocking { LocalStore.saveSettings(app, sample.settings) }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("Settings")
        until("as they were") { shows("4 check-ins · day ends at 5:00 AM") && shows("3 calendars") && shows("Can't reach Cairn") }
        tap("Basics")
        assertTrue("never fetched", shows("Not on this phone"))
        back()

        tap("Day and check-ins")
        tap("Evening")
        until("it says so, and it's as it was") { texts().count { it == "Can't reach Cairn" } == 2 && isOn("Evening") }
        assertEquals("nothing waits to be sent", emptyList<String>(), sent())
        back()
        back()
        until("Today again") { shows("Book a haircut") }

        // The line about the phone's own settings goes straight to them.
        shadowOf(app.getSystemService(android.app.NotificationManager::class.java)).setNotificationsEnabled(false)
        pauseAndResume()
        until("the line") { shows("Check-ins need a phone setting changed") }
        tap("Open")
        assertTrue(shows("This phone") && canTap("Allow"))
        back()
        assertTrue("and back", shows("Book a haircut"))
    }

    @Test
    fun backPutsTheLateNightQuestionAway() {
        val late = sample.slot(Slot.LATE_NIGHT, -10)
        saved(sample.source.copy(schedule = sample.schedule.copy(slots = listOf(late))), late)
        val activity = open(MainActivity::class.java).get()
        until("the question") { shows("Do you actually want to be up?") }
        activity.onBackPressedDispatcher.onBackPressed()
        until("Today") { shows("Book a haircut") }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("nothing answered", sent().isEmpty())
    }
}
