package app.cairn.android

import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.LocalState
import app.cairn.android.data.QueuedOp
import app.cairn.android.today.DayTasks
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.done
import app.cairn.android.ui.OpenTask
import app.cairn.android.ui.Place
import app.cairn.android.ui.TaskMove
import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Changes to tasks made on the phone: what's sent, and what shows until the server has them. */
class DayTasksTest {
    private val sample = Sample()
    private val today = sample.date
    private val dayStart = Instant.parse(sample.today.startsAt)
    private val all = with(sample.today) { picks + backlog + goals + subtasks }.associateBy { it.id }

    private fun task(id: String) = all.getValue(id)

    private fun after(vararg ops: QueuedOp?, cached: TodayResponse = sample.today, date: String = today, start: Instant = dayStart) =
        DayTasks.of(cached, ops.filterNotNull(), date, start)

    private fun DayTasks.ids() = listOf(picks, backlog, goals).map { list -> list.map(Task::id) }

    private val picks = listOf("haircut", "plumber", "passport")
    private val backlog = listOf("shelf", "ink", "landlord")
    private val goals = listOf("run", "spanish")

    private fun QueuedOp?.sends() = this?.let { "$kind $body" }

    // What's sent

    @Test
    fun aChangeSendsOnlyWhatChanged() {
        val shelf = task("shelf")
        assertNull(TaskEdits.change(shelf, shelf))
        assertEquals("""edit {"title":"Fix it"}""", TaskEdits.change(shelf, shelf.copy(title = "Fix it")).sends())
        assertEquals("clearing one is sent too", """edit {"description":null}""", TaskEdits.change(shelf, shelf.copy(description = null)).sends())
        assertEquals("""edit {"status":"dropped"}""", TaskEdits.delete(shelf).sends())
        assertEquals("""task {"status":"done"}""", TaskEdits.tick("shelf", done = true).sends())
        assertEquals("""task {"status":"open"}""", TaskEdits.tick("shelf", done = false).sends())
        assertEquals("""task {"status":"someday"}""", TaskEdits.tick("run", done = false, goal = true).sends())
        assertEquals("""pick {"before":null}""", TaskEdits.pick("shelf", today).sends())
        assertEquals("""pick {"before":"haircut"}""", TaskEdits.pick("shelf", today, "haircut").sends())
    }

    private fun sheet(id: String, place: Place, move: TaskMove? = null, change: OpenTask.() -> OpenTask = { this }) =
        OpenTask(task(id), place).change().changes(move, today)

    private fun List<QueuedOp>.sent() = map { it.sends() }

    @Test
    fun theSheetSendsNothingUnlessSomethingChanged() {
        for ((id, place) in listOf("haircut" to Place.PICK, "ink" to Place.BACKLOG, "run" to Place.GOAL, "ask" to Place.STEP, "passport" to Place.PICK)) {
            assertEquals(id, emptyList<String>(), sheet(id, place).sent())
            assertEquals("an emptied name keeps the old one", emptyList<String>(), sheet(id, place) { copy(title = "  ") }.sent())
        }
        assertEquals(
            listOf("""edit {"title":"Fix the other shelf","description":null}"""),
            sheet("shelf", Place.BACKLOG) { copy(title = " Fix the other shelf ", note = " ") }.sent(),
        )
    }

    @Test
    fun aDayChosenInTheSheet() {
        val tomorrow = LocalDate.parse("2026-12-15")
        assertEquals(
            listOf("""edit {"scheduled_date":null}""", """pick {"before":null}"""),
            sheet("ink", Place.BACKLOG) { copy(picked = true, day = null) }.sent(),
        )
        assertEquals(
            listOf("""edit {"scheduled_date":"2026-12-15"}""", "unpick {}"),
            sheet("haircut", Place.PICK) { copy(picked = false, day = tomorrow) }.sent(),
        )
        assertEquals("a goal with a day isn't one any more",
            listOf("""edit {"status":"open","scheduled_date":"2026-12-15"}"""), sheet("run", Place.GOAL) { copy(day = tomorrow) }.sent())
        assertEquals(listOf("""edit {"status":"open"}""", """pick {"before":null}"""), sheet("run", Place.GOAL) { copy(picked = true) }.sent())
    }

    @Test
    fun theSheetsMoves() {
        assertEquals(listOf("unpick {}"), sheet("haircut", Place.PICK, TaskMove.BACKLOG).sent())
        assertEquals(listOf("""edit {"status":"open"}"""), sheet("run", Place.GOAL, TaskMove.BACKLOG).sent())
        assertEquals(
            "with what was typed",
            listOf("""edit {"title":"Haircut","status":"someday"}"""),
            sheet("haircut", Place.PICK, TaskMove.GOALS) { copy(title = "Haircut") }.sent(),
        )
        assertEquals(listOf("""edit {"starred":false}"""), sheet("shelf", Place.BACKLOG, TaskMove.PIN).sent())
        assertEquals(listOf("""edit {"starred":true}"""), sheet("ink", Place.BACKLOG, TaskMove.PIN).sent())
    }

    @Test
    fun oneThatKeepsRollingOverAsksBeforeItsPickedAgain() {
        fun open(rolled: Int) = OpenTask(task("ink").copy(rolledCount = rolled), Place.BACKLOG, picked = true, day = null)
        assertFalse(open(2).asks)
        assertTrue(open(3).asks)
        assertEquals("nothing until it's answered", emptyList<String>(), open(3).changes(null, today).sent())
        assertFalse("not once it's a pick", OpenTask(task("haircut").copy(rolledCount = 5), Place.PICK).asks)
    }

    // What shows

    @Test
    fun withNothingChangedItsTheServersDay() {
        assertEquals(listOf(picks, backlog, goals), after().ids())
        assertEquals(listOf("number", "ask"), after().steps.map { it.id })
    }

    @Test
    fun ticksMoveDownAndEditsShow() {
        val day = after(
            TaskEdits.tick("haircut", done = true),
            TaskEdits.tick("passport", done = false),
            TaskEdits.tick("run", done = true),
            TaskEdits.tick("ask", done = true),
            TaskEdits.change(task("landlord"), task("landlord").copy(title = "Landlord", scheduledDate = "2026-12-15")),
        )
        assertEquals(listOf(listOf("passport", "plumber", "haircut"), listOf("shelf", "landlord", "ink"), listOf("spanish", "run")), day.ids())
        assertEquals("Landlord", day.backlog[1].title)
        assertNull("unticked", day.picks[0].completedAt)
        assertTrue(day.steps.all { it.done })
    }

    @Test
    fun aGoalMovedToTheBacklogAndTickedStaysThere() {
        val day = after(TaskEdits.change(task("run"), task("run").copy(status = TaskStatus.OPEN)), TaskEdits.tick("run", done = true))
        assertEquals(listOf(listOf("shelf", "ink", "landlord", "run"), listOf("spanish")), day.ids().drop(1))
        val moved = after(TaskEdits.change(task("ink"), task("ink").copy(status = TaskStatus.SOMEDAY)), TaskEdits.tick("ink", done = true))
        assertEquals("and one moved to Goals", listOf("run", "spanish", "ink"), moved.ids()[2])
    }

    @Test
    fun picksComeAndGoInOrder() {
        assertEquals("last", listOf("haircut", "plumber", "ink", "passport"), after(TaskEdits.pick("ink", today)).ids()[0])
        assertEquals(listOf("plumber", "haircut", "passport"), after(TaskEdits.pick("plumber", today, "haircut")).ids()[0])
        assertEquals("before one that has gone: last", listOf("plumber", "haircut", "passport"), after(TaskEdits.pick("haircut", today, "gone")).ids()[0])
        val back = after(TaskEdits.unpick("haircut", today))
        assertEquals(listOf(listOf("plumber", "passport"), listOf("shelf", "ink", "haircut", "landlord")), back.ids().take(2))
        assertEquals("another day's pick isn't touched", picks, after(TaskEdits.unpick("haircut", "2026-12-13")).ids()[0])
        assertEquals("a goal can't be picked as it is", listOf(picks, backlog, goals), after(TaskEdits.pick("run", today)).ids())
    }

    @Test
    fun undoPutsADeletedTaskBackWhereItWas() {
        val haircut = task("haircut")
        val gone = after(TaskEdits.delete(haircut))
        assertEquals(listOf("plumber", "passport"), gone.ids()[0])
        assertEquals(picks, after(TaskEdits.delete(haircut), *TaskEdits.restore(haircut, today, picked = true, before = "plumber").toTypedArray()).ids()[0])

        val passport = task("passport")
        val back = after(TaskEdits.delete(passport), *TaskEdits.restore(passport, today, picked = true, before = null).toTypedArray())
        assertEquals(picks, back.ids()[0])
        assertTrue("still finished", back.picks.last().done)

        for (id in listOf("ink", "run")) {
            val restored = after(TaskEdits.delete(task(id)), *TaskEdits.restore(task(id), today, picked = false, before = null).toTypedArray())
            assertEquals(id, listOf(picks, backlog, goals), restored.ids())
        }
    }

    @Test
    fun keepStartsTheCountAgain() {
        val rolled = sample.today.copy(backlog = sample.today.backlog.map { it.copy(rolledCount = 4) })
        assertEquals(listOf(4, 0, 4), after(TaskEdits.keep("ink"), cached = rolled).backlog.map { it.rolledCount })
    }

    @Test
    fun aNewDayStartsAsTheServerWouldStartIt() {
        val next = "2026-12-15"
        val start = Instant.parse(sample.today.endsAt)
        fun tick(id: String, at: Instant) = TaskEdits.tick(id, done = true).copy(at = at.toString())
        val day = after(tick("haircut", start.minusSeconds(1)), tick("shelf", start), date = next, start = start)
        assertEquals(listOf(emptyList(), listOf("ink", "landlord", "plumber", "shelf"), goals), day.ids())
        assertEquals("rolled over once more", 1, day.backlog.first { it.id == "plumber" }.rolledCount)
        assertEquals("picked for the new day", listOf("ink"), after(TaskEdits.pick("ink", next), date = next, start = start).ids()[0])
    }

    @Test
    fun aTickQueuedByAnOlderBuildCountsOnlyAsATick() {
        val old = QueuedOp(
            "1", "task", taskId = "shelf",
            body = """{"title":"Old","description":null,"status":"done","parent_id":null,"scheduled_date":null,"due_date":null,"starred":false}""",
        )
        val shelf = after(old).backlog.last()
        assertEquals("Fix the shelf", shelf.title)
        assertTrue(shelf.done)
        val queued = """[{"id":"1","kind":"task","taskId":"shelf","body":"{}"}]"""
        assertNull(CairnJson.decodeFromString(kotlinx.serialization.builtins.ListSerializer(QueuedOp.serializer()), queued).single().at)
    }

    @Test
    fun aNewTaskCanBeChangedBeforeItsSent() {
        val new = TaskEdits.create(TaskInput("Buy stamps", null, TaskStatus.OPEN, null, "2026-12-16", null, false), id = "stamps")
        val shown = after(new).backlog.first { it.id == "stamps" }
        assertEquals("Buy stamps" to "2026-12-16", shown.title to shown.scheduledDate)
        val renamed = TaskEdits.change(shown, shown.copy(title = "Buy envelopes"))
        assertEquals(listOf("haircut", "plumber", "stamps", "passport"), after(new, renamed, TaskEdits.pick("stamps", today)).ids()[0])
        assertEquals("Buy envelopes", after(new, renamed).backlog.first { it.id == "stamps" }.title)
        assertTrue(after(new, TaskEdits.tick("stamps", done = true)).backlog.first { it.id == "stamps" }.done)
        assertEquals(backlog, after(new, TaskEdits.delete(shown)).ids()[1])

        // Once the server's list has it, that copy counts: the PC may have changed it since.
        val fetched = sample.today.copy(backlog = sample.today.backlog + shown.copy(title = "Buy cards"))
        assertEquals(listOf("Buy cards"), after(new, cached = fetched).backlog.filter { it.id == "stamps" }.map { it.title })
    }

    @Test
    fun aChangeOnItsWayCountsOnce() {
        val pick = TaskEdits.pick("ink", today, "haircut")
        // Sent, but still in the queue file for a moment, with a later one behind it.
        val later = TaskEdits.pick("ink", today)
        val source = sample.source.copy(state = LocalState(sentOps = listOf(pick)), queue = listOf(pick, later))
        assertEquals(listOf("haircut", "plumber", "ink", "passport"), source.tasks(today)!!.ids()[0])
    }
}
