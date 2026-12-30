package app.cairn.android.ui

import android.Manifest
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.Sample
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.afterDone
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.basicsFor
import app.cairn.android.checkin.AnswerFields
import app.cairn.android.today.DaySource
import app.cairn.android.today.DayView
import app.cairn.android.today.NewItem
import app.cairn.android.weekly
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

class TodayScreenTest : ScreenTest() {
    private val sample = Sample()
    private val did = mutableListOf<String>()
    private var card by mutableStateOf<OpenCard?>(null)
    private var editing by mutableStateOf(TaskEditing())
    private var note by mutableStateOf("Shelf brackets: 25 cm, two of them.\nAsk Sam about Thursday.")
    private val added = mutableListOf<NewItem>()

    private val tasks = TaskActions(
        onTick = { task, place, done -> did += "tick ${task.id} $place $done" },
        onOpen = { task, place -> editing = TaskEditing(open = OpenTask(task, place)) },
        onRolled = { task, move -> did += "rolled ${task.id} $move" },
        onUndo = { did += "undo" },
        onDeleted = { editing = TaskEditing() },
        onStartAdding = { editing = TaskEditing(adding = NewItem.blank(LocalDateTime.parse("2026-12-14T15:00"))) },
        onAdd = { item, last ->
            added += item
            if (last) editing = TaskEditing(added = item)
        },
        onStopAdding = { editing = TaskEditing() },
        onAdded = { editing = TaskEditing() },
        sheet = SheetActions(
            onChange = { change -> editing = editing.copy(open = editing.open?.let(change)) },
            onClose = { move -> closed(move) },
            onCancel = { closed(null, "cancel") },
        ),
        onOpenEvent = { did += "open ${it.id}" },
        onCloseEvent = {},
    )

    private val actions = TodayActions(
        onSettings = { did += "settings" },
        onSetup = { did += "setup" },
        onBasic = { id, on -> did += "basic $id $on" },
        onPick = { did += "pick ${it.id}" },
        onMove = { id, before -> did += "move $id before $before" },
        onFoldGoals = { did += "fold goals $it" },
        onFoldBacklog = { did += "fold backlog $it" },
        onFoldRepeating = { did += "fold repeating $it" },
        onNote = { note = it },
        onNoteLeft = {},
        tasks = tasks,
        card = CardActions(
            onMood = { card = card?.copy(mood = it) },
            onEnergy = { card = card?.copy(energy = it) },
            onSkip = { card = null },
            onNote = { change -> card = card?.let(change) },
            onDone = { card = null },
            onTalk = { did += "talk" },
            voice = VoiceHooks({ _, _ -> error("not used") }, {}),
        ),
    )

    /** The sheet as it was left. */
    private var left: OpenTask? = null

    private fun closed(move: TaskMove?, how: String = "save") {
        left = editing.open
        did += "$how ${left?.task?.id} $move"
        editing = TaskEditing()
    }

    private fun today(source: DaySource = sample.source, status: TodayStatus = TodayStatus()) =
        show {
            val day = DayView.of(source, sample.now)
            MainScreen(Tab.TODAY, { did += "tab $it" }, day.date, sample.calendars, editing, tasks, onJournal = {}) { _, bottom ->
                TodayScreen(day, card, status, editing.asking, actions, note, bottom)
            }
        }

    private fun open(slot: ScheduleSlot, past: Boolean = false) {
        card = OpenCard(slot, past, basicsFor(slot.slot, DayView.of(sample.source, sample.now)))
    }

    @Test
    fun theDay() {
        today()
        picture("today")
        tap("Book a haircut")
        tap("Renew passport")
        tap("Find the number")
        scroll("Fix the shelf", dp = 300)
        tap("Go outside")
        tap("Brush teeth".let { "✓ $it" })
        scroll("Go outside", dp = -300)
        tap("Settings")
        assertEquals(
            listOf("tick haircut PICK true", "tick passport PICK false", "tick number STEP false", "basic outside true", "basic teeth false", "settings"),
            did,
        )
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun theWholeDay() {
        today()
        picture("today-whole")
        assertEquals("in this order", listOf("PICKS · 3", "BACKLOG · 3", "BASICS", "GOALS · 2", "NOTE"), sections())
        tap("GOALS · 2")
        tap("BACKLOG · 3")
        assertEquals(listOf("fold goals true", "fold backlog true"), did)
    }

    private fun sections() = texts().filter { it.uppercase() == it && it.any(Char::isLetter) && ':' !in it }

    @Test
    fun aFoldedBacklogLeavesTheTitle() {
        today(status = TodayStatus(backlogFolded = true))
        picture("today-backlog-folded")
        assertTrue(shows("BACKLOG · 3") && shows("BASICS"))
        assertFalse(shows("Order printer ink") || shows("Fix the shelf"))
        tap("BACKLOG · 3")
        assertEquals(listOf("fold backlog false"), did)
    }

    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun aQuestionOpensAFoldedBacklog() {
        folded = true
        rolledOver()
        assertTrue(shows("Rolled over 5 times.") && shows("Fix the shelf"))
        editing = TaskEditing()
        settle()
        assertTrue("folded again once it's answered", shows("BACKLOG · 3") && !shows("Fix the shelf"))
    }

    private var folded by mutableStateOf(false)

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun foldedGoalsLeaveTheTitle() {
        today(status = TodayStatus(goalsFolded = true))
        assertTrue(shows("GOALS · 2"))
        assertFalse(shows("Learn Spanish"))
    }

    @Test
    fun aTasksSheet() {
        today()
        openTask("Call the plumber")
        picture("task")
        assertFalse("picks go by their order, not a pin", shows("Pin"))
        type("Name", "Call the plumber\nagain")
        type("Note", "Ask about Thursday.")
        tap("Tomorrow")
        picture("task-changed")
        tap("Done")
        assertEquals(listOf("save plumber null"), did)
        assertEquals("Call the plumber again", left?.title)
        assertEquals("Ask about Thursday.", left?.note)
        assertEquals(LocalDate.parse("2026-12-15") to false, left?.day to left?.picked)
        assertFalse("closed", shows("Move to Goals"))
    }

    @Test
    fun aDayFromTheCalendar() {
        today()
        openTask("Fix the shelf")
        tap("Pick a day")
        picture("day-picker")
        tap("Sunday, December 13")
        assertTrue("a day that's gone can't be picked", shows("December 2026"))
        tap("Later month")
        assertTrue(shows("January 2027"))
        back()
        assertTrue("back to the sheet", shows("Move to Goals"))
        tap("Pick a day")
        tap("Friday, December 18")
        assertTrue(shows("✓ Fri Dec 18"))
        tap("✓ Fri Dec 18")
        assertTrue("without a day again", shows("Pick a day"))
        tap("Pick a day")
        tap("Monday, December 14, today")
        assertTrue(shows("✓ Today"))
        back()
        assertEquals("back saves", listOf("save shelf null"), did)
        assertEquals(true, left?.picked)
    }

    /** An event next year, without going past every month. */
    @Test
    fun aDayFarAhead() {
        today()
        tap("Add")
        tap("Event")
        tap("Day")
        slide("Thursday, December 17", dp = -250)
        assertTrue("a swipe is a month", shows("January 2027"))
        slide("Thursday, January 14", dp = 250)
        assertTrue(shows("December 2026"))
        slide("Thursday, December 17", dp = 250)
        assertTrue("nothing before this month", shows("December 2026"))

        tap("December 2026")
        assertTrue("this month is the one that's open", selected("December 2026"))
        tap("November 2026")
        assertTrue("a month that's gone can't be picked", shows("November 2026"))
        tap("Later year")
        picture("month-picker")
        back()
        assertTrue("back to the days, not the sheet", shows("December 2026") && shows("Later month"))
        tap("December 2026")
        tap("Later year")
        tap("June 2027")
        assertTrue(shows("June 2027") && shows("Tuesday, June 15"))
        picture("day-picker-later")
        tap("Tuesday, June 15")
        assertTrue("with its year", shows("Tue, Jun 15, 2027"))
        tap("Day")
        assertTrue("it opens where the day is", selected("Tuesday, June 15"))
        back()
        tap("Task")
        tap("Pick a day")
        tap("December 2026")
        tap("Later year")
        tap("December 2027")
        tap("Friday, December 17")
        assertTrue("not this Thursday", shows("✓ Fri Dec 17 2027"))
    }

    @Test
    fun whatEachTaskOffers() {
        today()
        fun offered(title: String): List<String> {
            openTask(title)
            val shown = texts().filter { it in listOf("Today", "✓ Today", "Pin", "Unpin", "Move to backlog", "Move to Goals", "Delete") }
            tap("Cancel")
            return shown
        }
        assertEquals(listOf("✓ Today", "Move to backlog", "Move to Goals", "Delete"), offered("Book a haircut"))
        assertEquals(listOf("Today", "Unpin", "Move to Goals", "Delete"), offered("Fix the shelf"))
        assertEquals(listOf("Delete"), offered("Renew passport"))
        assertEquals(listOf("Delete"), offered("Ask about Thursday"))
        assertEquals("cancel ask null", did.last())
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun theRestOfTheMoves() {
        today()
        openTask("Learn Spanish")
        tap("Pin")
        openTask("Learn Spanish")
        tap("Move to backlog")
        openTask("Order printer ink")
        assertTrue("it has a day", shows("✓ Wed Dec 16"))
        tap("Delete")
        tap("Pick")
        assertEquals(listOf("save spanish PIN", "save spanish BACKLOG", "save ink DELETE", "pick shelf"), did)
    }

    @Test
    fun draggingAPick() {
        val four = sample.today.copy(picks = sample.today.picks + sample.task("bins", "Take the bins out", pick = 3))
        today(sample.source.copy(today = four))
        drag("Take the bins out", dp = -200) { picture("pick-lifted") }
        assertEquals("over the plumber and its steps", listOf("move bins before haircut"), did)
        assertFalse("not also a tap", shows("Move to Goals"))
        did.clear()
        drag("Book a haircut", dp = 0)
        assertEquals("held and let go", emptyList<String>(), did)
        drag("Book a haircut", dp = 0, across = -250)
        assertEquals("nor to another tab while it's held", emptyList<String>(), did)
    }

    @Test
    fun movingAPickWithAScreenReader() {
        today()
        act("Call the plumber", "Move up")
        act("Book a haircut", "Move down")
        assertEquals(listOf("move plumber before haircut", "move haircut before null"), did)
    }

    private fun rolledOver() {
        val rolled = sample.today.copy(backlog = sample.today.backlog.map { if (it.id == "ink") it.copy(rolledCount = 5) else it })
        editing = TaskEditing(asking = "ink")
        today(sample.source.copy(today = rolled), TodayStatus(backlogFolded = folded))
    }

    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun aTaskThatKeepsRollingOver() {
        rolledOver()
        picture("rolled-over")
        tap("Keep")
        tap("Move to Goals")
        tap("Delete")
        assertEquals(listOf("rolled ink null", "rolled ink GOALS", "rolled ink DELETE"), did)
    }

    @Test
    @Config(qualifiers = "w360dp-h1400dp-xhdpi", fontScale = 1.5f)
    fun aTaskThatKeepsRollingOverInLargeText() {
        rolledOver()
        picture("rolled-over-large-text")
    }

    @Test
    fun undoIsOfferedForSixSeconds() {
        today()
        editing = TaskEditing(deleted = DeletedTask(sample.today.picks[1], picked = true, before = null))
        settle()
        picture("deleted")
        tap("Undo")
        assertEquals(listOf("undo"), did)
        // Another one has its own six seconds.
        editing = TaskEditing(deleted = DeletedTask(sample.today.picks[2], picked = true, before = null))
        repeat(11) { settle() }
        assertTrue(shows("Deleted"))
        repeat(4) { settle() }
        assertFalse(shows("Deleted"))
    }

    @Test
    fun addingTasks() {
        today()
        tap("Add")
        picture("add-task-empty")
        tap("Add")
        assertTrue("nothing to add yet", added.isEmpty())
        type("Title", "Renew library card")
        tap("Tomorrow")
        picture("add-task")
        tap("Add another")
        assertTrue(shows("Added") && shows("✓ Tomorrow"))
        picture("add-another")
        type("Title", "Return the drill")
        assertFalse("gone once the next one is typed", shows("Added"))
        tap("Pick a day")
        tap("Friday, December 18")
        assertTrue(shows("✓ Fri Dec 18"))
        tap("Add")
        assertEquals(
            listOf("Renew library card" to LocalDate.parse("2026-12-15"), "Return the drill" to LocalDate.parse("2026-12-18")),
            added.map { it.title to it.day },
        )
        picture("added")
    }

    @Test
    fun addingAnEvent() {
        today()
        tap("Add")
        type("Title", "Haircut")
        tap("Event")
        picture("add-event")
        tap("Starts")
        assertEquals(listOf("4", "00", "PM"), listOf("Hour", "Minute", "AM or PM").map(::picked))
        turn("Hour", 0)
        turn("Minute", 6)
        picture("time-picker")
        tap("Set")
        assertTrue("an hour long, as before", texts().containsAll(listOf("12:30 PM", "1:30 PM")))

        tap("Ends")
        back()
        assertTrue("back to the sheet", shows("Haircut"))
        tap("Ends")
        turn("AM or PM", 0)
        tap("Set")
        assertTrue("the next day", shows("Tue, 1:30 AM"))
        tap("Day")
        tap("Thursday, December 17")
        tap("All day")
        tap("Ends")
        tap("Wednesday, December 16")
        assertTrue("not before it starts", shows("December 2026"))
        tap("Friday, December 18")
        tap("Calendar")
        assertTrue("only the ones that take events", selected("Personal") && shows("Family") && !shows("Work") && !shows("Old"))
        picture("calendar-picker")
        tap("Family")
        picture("add-event-all-day")
        tap("Add")
        val event = added.single()
        assertEquals(listOf("2026-12-17", "2026-12-18"), event.span.run { listOf(day, lastDay) }.map { it.toString() })
        assertEquals(true to "home", event.span.allDay to event.calendarId)
    }

    @Test
    fun wheelsStopOnARow() {
        today()
        tap("Add")
        tap("Event")
        tap("Starts")
        swipe("Hour", dp = -100)
        assertEquals("two and a bit rows on", "6", picked("Hour"))
        swipe("Minute", dp = 60)
        assertEquals("round to the end", "55", picked("Minute"))
        swipe("AM or PM", dp = 300)
        assertEquals("AM", picked("AM or PM"))
        assertTrue("the sheet stays", shows("Set"))
        tap("Set")
        assertTrue(shows("6:55 AM"))
    }

    @Test
    fun aCheckinSavesOnOneTap() {
        open(sample.slot(Slot.AFTERNOON, -60))
        today()
        picture("checkin")
        tap("Good")
        assertEquals(4, card?.mood)
        tap("Okay")
        assertEquals(3, card?.energy)
        picture("checkin-answered")
        tap("Add a note")
        assertEquals("", card?.note)
        picture("checkin-note")
        tap("Done")
        assertFalse(shows("How's the afternoon?"))
    }

    @Test
    @Config(shadows = [Microphone::class])
    fun aNoteWithoutSound() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        Microphone.peak = 0
        open(sample.slot(Slot.AFTERNOON, -60))
        today()
        tap("Good")
        tap("Add a note")
        tap("Record")
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(5))
        settle()
        picture("checkin-note-no-sound")
        assertTrue(shows("No sound from the microphone") && canTap("Stop") && !canTap("Done"))
        tap("Cancel")
        assertTrue(canTap("Done"))
    }

    @Test
    fun aMissedCheckinAsksQuietlyAboutThen() {
        open(sample.slot(Slot.AFTERNOON, -120), past = true)
        today()
        picture("checkin-missed")
        tap("Skip")
        assertFalse(shows("How was the afternoon?"))
    }

    @Test
    fun theEveningOneOffersTheJournal() {
        open(sample.slot(Slot.EVENING, -5))
        today()
        picture("checkin-evening-unanswered")
        tap("Talk about it")
        tap("Bad")
        picture("checkin-evening")
        tap("Talk about it")
        assertEquals(listOf("talk", "talk"), did)
    }

    @Test
    fun aClipThatIsntTranscribed() {
        shadowOf(RuntimeEnvironment.getApplication()).grantPermissions(Manifest.permission.RECORD_AUDIO)
        open(sample.slot(Slot.AFTERNOON, -60))
        card = card?.copy(mood = 4, note = "")
        today()
        tap("Record")
        tap("Stop")
        assertTrue(shows("Couldn't transcribe the clip"))
        picture("checkin-clip-failed")
        assertFalse("not while there's a clip", canTap("Done"))
        tap("Discard")
        assertTrue(shows("Record") && canTap("Done"))
    }

    @Test
    fun awayFromCairnWithSomethingToFix() {
        today(
            status = TodayStatus(
                sync = "Last synced 8:40 AM. Changes are sent later.",
                alerts = listOf("Google Calendar needs connecting again."),
                setupNeeded = true,
                entriesWaiting = 1,
            ),
        )
        picture("today-away")
        tap("Open")
        assertEquals(listOf("setup"), did)
    }

    @Test
    fun anEmptyDay() {
        val empty = sample.today.copy(events = emptyList(), picks = emptyList(), backlog = emptyList(), goals = emptyList(), subtasks = emptyList())
        today(sample.source.copy(today = empty))
        picture("today-empty")
        assertTrue("nothing to fold", shows("BACKLOG · 0") && !opens("BACKLOG · 0"))
    }

    /** The phone's largest font: everything still fits and wraps. */
    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        open(sample.slot(Slot.AFTERNOON, -60))
        card = card?.copy(mood = 2)
        today()
        picture("checkin-large-text")
        card = null
        settle()
        picture("today-large-text")
        openTask("Call the plumber")
        picture("task-large-text")
        tap("Pick a day")
        picture("day-picker-large-text")
        tap("December 2026")
        picture("month-picker-large-text")
        repeat(2) { back() }
        tap("Cancel")
        tap("Add")
        type("Title", "Renew library card")
        picture("add-task-large-text")
        tap("Event")
        picture("add-event-large-text")
        tap("Starts")
        picture("time-picker-large-text")
    }

    @Test
    fun addingInTheLargestText() {
        RuntimeEnvironment.setFontScale(2f)
        today()
        tap("Add")
        picture("add-task-largest-text")
    }

    /** With a task for each way a row shows that it repeats. */
    private val repeating = run {
        val trash = sample.task("trash", "Take out the trash", note = "The bin by the gate.", day = sample.date, pick = 2)
            .copy(repeat = weekly(1, from = sample.date))
        val water = sample.task("water", "Water the plants", TaskStatus.DONE, day = sample.date, pick = 0)
            .copy(repeat = weekly(0, from = "2026-12-20"), nextDate = "2026-12-20")
        val coffee = sample.task("coffee", "Clean the coffee machine", day = "2026-12-10").copy(repeat = weekly(4, from = "2026-12-10"))
        fun later(id: String, title: String, day: String) = sample.task(id, title, day = day).copy(repeat = afterDone(2, "week"))
        sample.source.copy(
            today = sample.today.copy(
                picks = listOf(water, sample.today.picks[1], trash),
                backlog = listOf(coffee, sample.today.backlog[1]),
                subtasks = emptyList(),
                repeating = listOf(later("plants", "Water the garden", "2026-12-20"), later("sheets", "Change the sheets", "2026-12-24"), later("rent", "Pay rent", "2027-01-01")),
            ),
        )
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun repeatingTasksOnToday() {
        today(repeating, TodayStatus(repeatingOpen = true))
        picture("today-repeating")
        assertTrue(shows("Repeats") && shows("Repeats, next Dec 20"))
        assertEquals("in this order", listOf("PICKS · 3", "BACKLOG · 2", "BASICS", "GOALS · 2", "REPEATING · 3", "NOTE"), sections())
        openTask("Pay rent")
        assertTrue(shows("Skip this time") && !shows("Move to Goals"))
        tap("Cancel")
        tap("REPEATING · 3")
        assertEquals("cancel rent null", did.first())
        assertEquals("fold repeating true", did.last())
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun repeatingStartsFolded() {
        today(repeating)
        assertTrue(shows("REPEATING · 3"))
        assertFalse(shows("Pay rent"))
        tap("REPEATING · 3")
        assertEquals(listOf("fold repeating false"), did)
    }

    @Test
    fun aRepeatForATask() {
        today()
        openTask("Call the plumber")
        picture("task-repeat-never")
        tap("Repeat")
        picture("repeat-weekly")
        tap("Set")
        assertTrue(shows("Every Mon") && shows("Skip this time") && !shows("Move to Goals"))
        picture("task-repeat-set")
        tap("Repeat")
        assertTrue(shows("Don't repeat"))
        tap("Monday")
        assertTrue("one day stays chosen", isOn("Monday"))
        tap("Tuesday")
        tap("Monday")
        assertTrue(shows("Tue, Dec 15"))
        tap("Month")
        tap("On")
        tap("The 1st")
        assertTrue(shows("Fri, Jan 1, 2027"))
        picture("repeat-monthly")
        tap("Next time")
        picture("repeat-next-day")
        back()
        tap("After it's done")
        tap("More")
        tap("Weeks")
        assertTrue(shows("Weeks") && shows("Days"))
        picture("repeat-after-done")
        tap("Set")
        assertTrue(shows("2 weeks after it's done"))
        tap("Done")
        assertEquals(afterDone(2, "week"), left?.repeat)
        assertEquals(true, left?.picked)
    }

    @Test
    fun skippingFromTheSheetAndNoDay() {
        today(repeating)
        openTask("Take out the trash")
        tap("✓ Today")
        assertTrue("without a day it doesn't repeat", shows("Never"))
        tap("Today")
        tap("Cancel")
        openTask("Take out the trash")
        picture("task-repeating")
        tap("Skip this time")
        assertEquals("save trash SKIP", did.last())
        editing = TaskEditing(deleted = DeletedTask(sample.today.picks[1], picked = true, before = null, skipped = true))
        settle()
        assertTrue(shows("Skipped"))
    }

    @Test
    fun addingARepeatingTask() {
        today()
        tap("Add")
        type("Title", "Change the sheets")
        tap("Repeat")
        tap("After it's done")
        tap("More")
        tap("Set")
        picture("add-task-repeat")
        tap("Backlog")
        assertTrue(shows("Never"))
        tap("Repeat")
        tap("Set")
        assertTrue(shows("Every Mon") && shows("✓ Today"))
        tap("Add")
        assertEquals(weekly(1, from = sample.date), added.single().repeat)
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi", fontScale = 1.5f)
    fun repeatInLargeText() {
        today(repeating)
        openTask("Take out the trash")
        picture("task-repeat-large-text")
        tap("Repeat")
        picture("repeat-large-text")
        tap("After it's done")
        picture("repeat-after-done-large-text")
    }

    @Test
    @Config(qualifiers = "w393dp-h852dp-xhdpi")
    fun repeatOnAWiderPhone() = widerRepeat("393")

    @Test
    @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun repeatOnTheWidestPhone() = widerRepeat("412")

    private fun widerRepeat(width: String) {
        today(repeating)
        openTask("Take out the trash")
        tap("Repeat")
        picture("repeat-$width")
    }

    @Test
    fun lateNight() {
        var yes by mutableStateOf(false)
        val answers = mutableListOf<Pair<AnswerFields, Boolean>>()
        show {
            LateNightScreen("2:10 AM", yes, sample.schedule.lateNightReasons) { fields, finished ->
                answers += fields to finished
                yes = true
            }
        }
        picture("late-night")
        tap("Yes")
        tap("Gaming")
        tap("Bad")
        picture("late-night-reasons")
        tap("Done")
        assertEquals(listOf(false, true), answers.map { it.second })
        assertEquals(AnswerFields(tags = listOf("Gaming"), mood = 2), answers.last().first)
    }
}
