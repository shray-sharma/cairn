package app.cairn.android

import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.QueuedOp
import app.cairn.android.today.DayTasks
import app.cairn.android.today.NewItem
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.done
import app.cairn.android.today.nextTaskId
import app.cairn.android.ui.DeletedTask
import app.cairn.android.ui.OpenTask
import app.cairn.android.ui.Place
import app.cairn.android.ui.TaskMove
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Repeating tasks on the phone before the server has heard of what was done (SPEC 4.2b, 4.9c). */
class RepeatingTasksTest {
    private val sample = Sample()

    /** Monday. */
    private val today = sample.date
    private val dayStart = Instant.parse(sample.today.startsAt)

    /** Every Monday, one of today's picks. */
    private val trash = sample.task("trash", "Take out the trash", day = today, pick = 3).copy(repeat = weekly(1, from = today))

    /** Every Friday, between times. */
    private val plants = sample.task("plants", "Water the plants", day = "2026-12-18").copy(repeat = weekly(5, from = "2026-12-18"))
    private val cached = sample.today.copy(picks = sample.today.picks + trash, repeating = listOf(plants))
    private val next = nextTaskId("trash")

    private fun after(vararg ops: QueuedOp?, from: TodayResponse = cached, date: String = today, start: Instant = dayStart) =
        DayTasks.of(from, ops.filterNotNull(), date, start)

    private fun tick(id: String, done: Boolean = true, on: String = today, at: Instant = dayStart.plusSeconds(60)) =
        TaskEdits.tick(id, done, on = on).copy(at = at.toString())

    private fun DayTasks.all() = picks + backlog + repeating

    private fun DayTasks.one(id: String) = all().first { it.id == id }

    private fun QueuedOp?.sends() = this?.let { "$kind $body" }

    @Test
    fun aTickMakesTheNextOne() {
        val day = after(tick("trash"))
        assertEquals("2026-12-21", day.one("trash").nextDate)
        val made = day.repeating.first { it.id == next }
        assertEquals("2026-12-21" to TaskStatus.OPEN, made.scheduledDate to made.status)
        assertEquals(trash.repeat, made.repeat)
        assertEquals("sorted by day", listOf("plants", next), day.repeating.map { it.id })
        assertTrue("not in the backlog", day.backlog.none { it.repeat != null })
    }

    @Test
    fun untickingTakesItAwayAndTickingBringsItBack() {
        val undone = after(tick("trash"), tick("trash", done = false))
        assertTrue(undone.all().none { it.id == next })
        assertNull(undone.one("trash").nextDate)
        val again = after(tick("trash"), tick("trash", done = false), tick("trash"))
        assertEquals("2026-12-21", again.one(next).scheduledDate)
        assertEquals("only one", 1, again.all().count { it.id == next })
    }

    @Test
    fun untickingOneWhoseNextIsDoneEndsItsRule() {
        val day = after(tick("trash"), tick(next), tick("trash", done = false))
        assertNull(day.one("trash").repeat)
        assertTrue(day.one(next).done)
    }

    @Test
    fun itCountsFromTheLaterOfItsDayAndTheTick() {
        assertEquals("early: the Friday after its own", "2026-12-25", after(tick("plants")).one(nextTaskId("plants")).scheduledDate)
        val late = cached.copy(picks = listOf(trash.copy(scheduledDate = "2026-12-07")))
        assertEquals("a week late", "2026-12-21", after(tick("trash"), from = late).one(next).scheduledDate)
    }

    @Test
    fun aTickCountsFromTheDayItSaw() {
        val moved = trash.copy(repeat = weekly(0, 1, 2, 3, 4, 5, 6, from = "2026-12-01"))
        val op = TaskEdits.tick("trash", done = true, on = "2026-12-13", seen = "2026-12-13").copy(at = dayStart.minusSeconds(60).toString())
        assertEquals("""task {"status":"done","done_on":"2026-12-13","seen_date":"2026-12-13"}""", op.sends())
        assertEquals("today's is still to do", today, after(op, from = cached.copy(picks = listOf(moved))).one(next).scheduledDate)
    }

    @Test
    fun aComingDayIsKeptInTheBacklog() {
        val open = OpenTask(plants.copy(pickDate = today, pickOrder = 4), Place.PICK)
        assertEquals(listOf("unpick {}"), open.changes(TaskMove.BACKLOG, today).map { it.sends() })
    }

    @Test
    fun aSkipMovesItAndTakesItOutOfThePicks() {
        val skip = TaskEdits.skip("trash", today, today)
        assertEquals("""skip {"date":"2026-12-14","on":"2026-12-14"}""", skip.sends())
        val day = after(skip)
        assertEquals("2026-12-21" to null, day.one("trash").let { it.scheduledDate to it.pickDate })
        assertTrue(day.repeating.any { it.id == "trash" })
        assertEquals("sent twice, it moves once", "2026-12-21", after(skip, TaskEdits.skip("trash", today, today)).one("trash").scheduledDate)

        val undo = DeletedTask.of(trash, cached.picks).copy(skipped = true).restored(today)
        assertEquals(listOf("""edit {"scheduled_date":"2026-12-14"}""", """pick {"before":null}"""), undo.map { it.sends() })
        assertEquals(today, after(skip, *undo.toTypedArray()).picks.first { it.id == "trash" }.scheduledDate)
    }

    @Test
    fun aDayBeginsAsTheServerWouldBeginIt() {
        val friday = "2026-12-18"
        val start = Instant.parse("2026-12-18T10:00:00Z")
        val ink = sample.today.backlog.first { it.id == "ink" }
        val day = after(date = friday, start = start)
        assertEquals("what was planned since is picked, in backlog order", listOf("ink", "plants"), day.picks.map { it.id })
        assertEquals("Friday", day.picks.last().pickDate, friday)
        assertTrue(day.repeating.isEmpty())
        assertEquals("unfinished, it's back in the backlog", 1, day.backlog.first { it.id == "trash" }.rolledCount)
        assertEquals("2026-12-16", ink.scheduledDate)

        val moved = after(TaskEdits.unpick("plants", friday).copy(at = start.plusSeconds(60).toString()), date = friday, start = start)
        assertEquals("moved back that day, it stays there", listOf("ink"), moved.picks.map { it.id })
    }

    @Test
    fun twoDaysOfflineAnOverdueOneMovesToItsLatestDay() {
        val daily = trash.copy(repeat = weekly(0, 1, 2, 3, 4, 5, 6, from = today), pickDate = null, pickOrder = null)
        val from = cached.copy(picks = emptyList(), backlog = listOf(daily), repeating = emptyList())
        val day = after(from = from, date = "2026-12-16", start = Instant.parse("2026-12-16T10:00:00Z"))
        assertEquals(listOf("trash"), day.picks.map { it.id })
        assertEquals("2026-12-16", day.picks.single().scheduledDate)
        val later = after(from = from.copy(backlog = listOf(daily.copy(repeat = afterDone(1, "week")))), date = "2026-12-16")
        assertEquals("one that counts from when it's done waits where it is", today, later.backlog.single().scheduledDate)
    }

    @Test
    fun aTickFromYesterdayMakesTheOneTodayPicks() {
        val daily = trash.copy(repeat = weekly(0, 1, 2, 3, 4, 5, 6, from = today))
        val from = cached.copy(picks = listOf(daily), repeating = emptyList(), backlog = emptyList())
        val start = Instant.parse("2026-12-15T10:00:00Z")
        val day = after(tick("trash", at = start.minus(2, ChronoUnit.HOURS)), from = from, date = "2026-12-15", start = start)
        assertEquals(listOf(next), day.picks.map { it.id })
    }

    @Test
    fun aCopySavedByAnOlderAppStillLoads() {
        val json = CairnJson.encodeToJsonElement(TodayResponse.serializer(), sample.today).toString()
        assertTrue("repeating" !in json && "repeat" !in json)
        val old = CairnJson.decodeFromString(TodayResponse.serializer(), json)
        assertTrue(after(from = old).repeating.isEmpty())
    }

    @Test
    fun onlyWhatChangedIsSent() {
        assertEquals("""edit {"title":"Bins"}""", TaskEdits.change(trash, trash.copy(title = "Bins")).sends())
        assertEquals("""edit {"repeat":null}""", TaskEdits.change(trash, trash.copy(repeat = null)).sends())
        assertEquals(
            """edit {"repeat":{"after_done":true,"every":2,"unit":"week","weekdays":[],"month_day":null,"from":null}}""",
            TaskEdits.change(trash, trash.copy(repeat = afterDone(2, "week"))).sends(),
        )
        assertEquals("""task {"status":"done","done_on":"2026-12-14"}""", tick("trash").sends())
        assertEquals("""task {"status":"open"}""", tick("trash", done = false).sends())
    }

    @Test
    fun theSheetSavesTheRuleSkipsAndKeepsADueDay() {
        fun open(task: Task = trash, place: Place = Place.PICK) = OpenTask(task, place)
        fun OpenTask.sent(move: TaskMove?) = changes(move, today).map { it.sends() }
        assertEquals(emptyList<String>(), open().sent(null))
        assertEquals("it keeps its day", listOf("unpick {}"), open().sent(TaskMove.BACKLOG))
        assertEquals(listOf("""skip {"date":"2026-12-14","on":"2026-12-14"}"""), open().sent(TaskMove.SKIP))
        assertEquals(
            listOf("""edit {"title":"Bins"}""", """skip {"date":"2026-12-14","on":"2026-12-14"}"""),
            open().copy(title = "Bins").sent(TaskMove.SKIP),
        )
        val set = OpenTask(sample.today.backlog.first { it.id == "shelf" }, Place.BACKLOG)
            .copy(repeat = weekly(2), picked = false, day = LocalDate.parse("2026-12-15"))
            .sent(null).single()
        assertEquals(
            """edit {"scheduled_date":"2026-12-15","repeat":{"after_done":false,"every":1,"unit":"week","weekdays":[2],"month_day":null,"from":"2026-12-15"}}""",
            set,
        )
    }

    @Test
    fun aNewTaskCarriesItsRule() {
        val item = NewItem.blank(LocalDateTime.parse("2026-12-14T15:00")).copy(title = "Sheets", day = LocalDate.parse(today)).repeating(afterDone(2, "week"))
        val (made, _) = item.changes(LocalDate.parse(today), ZoneId.of("America/New_York"))
        val sent = CairnJson.decodeFromString(TaskInput.serializer(), made.body)
        assertEquals("today is written, for the rhythm", today, sent.scheduledDate)
        assertEquals(item.repeat, sent.repeat)
        assertEquals(sent.repeat, after(made).backlog.first { it.id == made.taskId }.repeat)
        assertTrue("repeat" !in CairnJson.decodeFromString<JsonObject>(item.repeating(null).changes(LocalDate.parse(today), ZoneId.of("UTC")).first().body))
    }

    @Test
    fun theCalendarHasTheNextOneToo() {
        val byDay = DayTasks.dated(cached, emptyList(), listOf(tick("trash")))
        assertEquals(listOf(next), byDay["2026-12-21"]?.map { it.id })
        assertEquals("2026-12-21", byDay[today]?.single { it.id == "trash" }?.nextDate)
    }
}
