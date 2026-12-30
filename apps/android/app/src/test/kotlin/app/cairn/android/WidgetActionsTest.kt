package app.cairn.android

import android.content.Intent
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.action.ActionCallback
import app.cairn.android.data.LocalStore
import app.cairn.android.data.SlotPhase
import app.cairn.android.today.AddActivity
import app.cairn.android.today.TaskActivity
import app.cairn.android.widget.AnswerMoodAction
import app.cairn.android.widget.TickBasicAction
import app.cairn.android.widget.TickTaskAction
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What a tap on a widget does, without the server. */
class WidgetActionsTest : OfflineTest() {
    private fun tapped(action: ActionCallback, parameters: ActionParameters) = runBlocking { action.onAction(app, object : GlanceId {}, parameters) }

    @Test
    fun ticks() {
        saved(sample.source)
        tapped(TickTaskAction(), actionParametersOf(TickTaskAction.TASK to "haircut", TickTaskAction.DONE to true))
        tapped(TickBasicAction(), actionParametersOf(TickBasicAction.BASIC to "stretch", TickBasicAction.DATE to sample.date, TickBasicAction.DONE to true))
        assertEquals(listOf("""task haircut{"status":"done","done_on":"${sample.date}"}""", """basic stretch{"logical_date":"2026-12-14","done":true}"""), sent())
    }

    @Test
    fun aRepeatingTasksTickSaysItsDay() {
        saved(sample.source)
        tapped(
            TickTaskAction(),
            actionParametersOf(TickTaskAction.TASK to "haircut", TickTaskAction.DONE to true, TickTaskAction.SEEN to "2026-12-13"),
        )
        assertEquals(listOf("""task haircut{"status":"done","done_on":"${sample.date}","seen_date":"2026-12-13"}"""), sent())
    }

    @Test
    fun aFace() {
        saved(sample.waiting(10))
        tapped(AnswerMoodAction(), actionParametersOf(AnswerMoodAction.SLOT to "afternoon", AnswerMoodAction.DATE to sample.date, AnswerMoodAction.MOOD to 4))
        assertEquals(listOf("""answer {"slot":"afternoon","logical_date":"2026-12-14","mood":4}"""), sent())
        assertEquals(SlotPhase.ANSWERED, runBlocking { LocalStore.state(app) }.slots.getValue("afternoon|2026-12-14").phase)
    }

    private fun task(id: String) = open(TaskActivity::class.java, TaskActivity.intent(app, id)).get()

    /** A task's name opens its sheet, with nothing behind it. */
    @Test
    fun aTask() {
        saved(sample.source)
        val haircut = task("haircut")
        until("the sheet") { shows("Move to Goals") }
        type("Name", "Book a trim")
        tap("Done")
        until("it closes") { haircut.isFinishing }
        assertEquals(listOf("""edit haircut{"title":"Book a trim"}"""), sent())
        val gone = task("gone")
        until("nothing to show") { gone.isFinishing }
    }

    /** Deleting offers the way back, as in the app. */
    @Test
    fun deletingATask() {
        saved(sample.source)
        val shelf = task("shelf")
        until("the sheet") { shows("Move to Goals") }
        tap("Delete")
        until("the way back") { shows("Deleted") && !shows("Move to Goals") }
        assertFalse(shelf.isFinishing)
        tap("Undo")
        until("it closes") { shelf.isFinishing }
        assertEquals(listOf("""edit shelf{"status":"dropped"}""", """edit shelf{"status":"open"}"""), sent())
    }

    /** One that keeps rolling over is asked about when it's picked again. */
    @Test
    fun pickingATaskThatRolledOver() {
        val rolled = sample.today.backlog.map { if (it.id == "shelf") it.copy(rolledCount = 4) else it }
        saved(sample.source.copy(today = sample.today.copy(backlog = rolled)))
        val shelf = task("shelf")
        until("the sheet") { shows("Move to Goals") }
        tap("Today")
        tap("Done")
        until("the question") { shows("Rolled over 4 times.") }
        tap("Move to Goals")
        until("it closes") { shelf.isFinishing }
        assertEquals(listOf("""edit shelf{"status":"someday"}"""), sent())
    }

    /** Each widget's + adds what it lists. */
    @Test
    fun adding() {
        saved(sample.source)
        open(AddActivity::class.java, AddActivity.intent(app, event = true))
        until("an event") { shows("Starts") }
        assertTrue(shows("Ends"))
        open(AddActivity::class.java, AddActivity.intent(app, event = false))
        until("a task") { shows("Note") && !shows("Starts") }
    }

    /** The Agenda widget's title opens the calendar on its agenda, also when Cairn isn't running. */
    @Test
    fun theAgenda() {
        saved(sample.source)
        val agenda = Intent(app, MainActivity::class.java).putExtra(MainActivity.EXTRA_AGENDA, true)
        val cairn = open(MainActivity::class.java, agenda)
        until("the agenda") { shows("Pick up the bike") }
        tap("Month")
        tap("Today")
        until("the day") { shows("Book a haircut") }
        cairn.newIntent(agenda)
        until("the agenda again") { shows("Pick up the bike") }
        tap("Today")
        cairn.recreate()
        until("still the day, after the phone was turned") { shows("Book a haircut") && !shows("Pick up the bike") }
    }
}
