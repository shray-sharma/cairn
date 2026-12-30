package app.cairn.android

import android.app.AlarmManager
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import androidx.work.Configuration
import androidx.work.WorkManager
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.Alarms
import app.cairn.android.checkin.Checkins
import app.cairn.android.checkin.Notifications
import app.cairn.android.checkin.SyncResult
import app.cairn.android.data.KeptJournal
import app.cairn.android.data.LocalNote
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import app.cairn.android.history.KEPT_HISTORY
import app.cairn.android.history.Past
import app.cairn.android.journal.Journal
import app.cairn.android.journal.JournalQueue
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.settings.EVERYTHING
import app.cairn.android.settings.extras
import app.cairn.android.today.EventEdits
import app.cairn.android.today.EventForm
import app.cairn.android.today.KEPT_DAYS
import app.cairn.android.today.NewItem
import app.cairn.android.today.TaskEdits
import java.io.File
import java.security.Security
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Sending what was done here, to a server that writes down what it gets. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = Application::class)
class SyncTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private val today = LocalDate.parse("2026-12-14")
    private val blank = NewItem.blank(LocalDateTime.parse("2026-12-14T15:00"))

    private val server = TestServer()
    private val got get() = server.got
    private var answer by server::answer

    @Before
    fun pair() {
        Security.addProvider(FakeKeystore)
        if (!WorkManager.isInitialized()) WorkManager.initialize(app, Configuration.Builder().setExecutor {}.setTaskExecutor {}.build())
        HomeRoute.start(app)
        runBlocking { PairingStore(app).save(Pairing(server.address, "device", "token")) }
    }

    @After
    fun close() = server.close()

    private fun flush() = runBlocking { Checkins.flushQueue(app) }
    private fun note() = runBlocking { LocalStore.note(app) }
    private fun type(text: String, over: String) = runBlocking { Checkins.setNote(app, text, over) }
    private fun queue(item: NewItem) = item.changes(today, ZoneId.of("America/New_York")).also { runBlocking { LocalStore.enqueue(app, it) } }

    @Test
    fun aRepeatingTasksTickAndSkipAreSent() {
        runBlocking {
            LocalStore.enqueue(app, listOf(TaskEdits.tick("trash", done = true, on = "2026-12-14"), TaskEdits.skip("plants", "2026-12-18", "2026-12-14")))
        }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals(
            listOf("""PUT /api/tasks/trash/status {"status":"done","done_on":"2026-12-14"}""", """POST /api/tasks/plants/skip {"date":"2026-12-18","on":"2026-12-14"}"""),
            got.toList(),
        )
    }

    @Test
    fun aNewTaskGoesBeforeItsChanges() {
        val (task, _) = queue(blank.copy(title = "Buy stamps", day = today))
        runBlocking { LocalStore.enqueue(app, TaskEdits.tick(task.taskId!!, done = true)) }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals(
            listOf(
                "PUT /api/tasks/${task.taskId} ${task.body}",
                "PUT /api/days/2026-12-14/picks/${task.taskId} {\"before\":null}",
                "PUT /api/tasks/${task.taskId}/status {\"status\":\"done\"}",
            ),
            got,
        )
        assertEquals("shown until today is fetched again", 3, runBlocking { LocalStore.state(app) }.sentOps.size)
    }

    private val sample = Sample()

    /** What a sync asks for. Any of it can be answered another way first. */
    private fun answers(first: (String) -> Pair<Int, String>? = { null }): (String) -> Pair<Int, String> = { request -> first(request) ?: sample.answer(request) }

    private fun state() = runBlocking { LocalStore.state(app) }

    /** This month and the next two. What was sent shows from here until the server's copy of them is in. */
    @Test
    fun aSyncKeepsThreeMonths() {
        var daysAnswer = 503
        answer = answers { if ("/api/days?" in it && daysAnswer != 200) daysAnswer to "{}" else null }
        queue(blank.of(CaptureItemType.EVENT, today).copy(title = "Haircut"))
        assertEquals(SyncResult.UNREACHABLE, runBlocking { Checkins.sync(app) })
        assertEquals("sent, and still shown from here", 1, state().sentOps.size)
        assertEquals("today is new all the same", sample.today, runBlocking { LocalStore.today(app) })

        got.clear()
        daysAnswer = 200
        assertEquals(SyncResult.OK, runBlocking { Checkins.sync(app) })
        assertEquals(
            listOf("start=2026-11-29&count=42", "start=2027-01-10&count=42", "start=2027-02-21&count=42"),
            got.filter { "/api/days?" in it }.map { it.substringAfter('?') },
        )
        val days = runBlocking { LocalStore.days(app) }!!.days.map { it.logicalDate }
        assertEquals(KEPT_DAYS to days.distinct().sorted(), days.size to days)
        assertEquals("the calendars to choose from too", sample.calendars, runBlocking { LocalStore.calendars(app) }?.calendars)
        assertTrue(state().sentOps.isEmpty())
    }

    /** Turned off in Settings on another device while this phone was asking it. */
    @Test
    fun aCheckinThatsTurnedOffGoesAway() {
        val sample = Sample(Instant.now(), date = LocalDate.now().toString())
        val (evening, morning) = sample.slot(Slot.EVENING, -10) to sample.slot(Slot.MORNING, -300)
        val before = sample.schedule.copy(slots = listOf(morning, evening))
        Notifications.createChannels(app)
        fun shown(vararg slots: ScheduleSlot) = runBlocking {
            LocalStore.saveSchedule(app, before)
            for (slot in slots) {
                Notifications.showCheckin(app, slot)
                LocalStore.updateState(app) { it.copy(slots = it.slots + (slotKey(slot.slot.value, slot.logicalDate) to SlotState(SlotPhase.SHOWN))) }
            }
        }
        fun phases() = listOf(morning, evening).map { state().slots[slotKey(it.slot.value, it.logicalDate)]?.phase }
        fun sync(slots: List<ScheduleSlot>) {
            val after = before.copy(generatedAt = Instant.now().toString(), slots = slots)
            answer = answers { if ("/api/schedule" in it) 200 to CairnJson.encodeToString(ScheduleResponse.serializer(), after) else null }
            assertEquals(SyncResult.OK, runBlocking { Checkins.sync(app) })
        }

        shown(evening)
        sync(listOf(morning, evening))
        assertEquals("still asked", listOf<Pair<String?, String?>>("How's the evening?" to null), said())
        sync(listOf(morning))
        assertTrue(said().toString(), said().isEmpty())
        assertEquals(SlotPhase.DONE, phases()[1])

        // One whose window is over isn't listed any more either: that one stays, to be answered late.
        shown(morning)
        sync(emptyList())
        assertEquals(SlotPhase.SHOWN, phases()[0])
    }

    /** What an app from before M17 left here says nothing about work, and may have changes that aren't sent yet. */
    @Test
    fun filesFromBeforeAnUpdate() {
        val haircut = haircut()
        val busy = Sample().days.days.flatMap { it.events }.first { it.busyOnly }
        runBlocking {
            LocalStore.updateState(app) { it.copy(hideWork = true, sentOps = listOf(haircut.copy(event = busy))) }
            LocalStore.saveCalendars(app, CalendarStatus(true, true, false, null, Sample().calendars))
        }
        val files = app.filesDir.listFiles { it.extension == "json" }!!.filter { "busy_only" in it.readText() }
        assertEquals(listOf("calendars.json", "queue.json", "state.json"), files.map { it.name }.sorted())
        for (file in files) file.writeText(file.readText().replace(Regex(""""work":(true|false),?"""), "").replace(",}", "}"))

        assertEquals(listOf(haircut), queued())
        assertEquals("busy times only were work", listOf(true) to true, state().sentOps.map { it.event!!.work } to state().hideWork)
        assertEquals(Sample().calendars, runBlocking { LocalStore.calendars(app) }?.calendars)
    }

    /** One that has words this app doesn't know, in every list there is. Each costs its own item. */
    @Test
    fun aNewerServer() {
        val sample = Sample(Instant.now(), date = LocalDate.now().toString())
        val due = sample.slot(Slot.AFTERNOON, -10)
        val schedule = sample.schedule.copy(slots = listOf(due, sample.slot(Slot.EVENING, 360)))
        val new = mapOf(
            "/api/schedule" to (CairnJson.encodeToString(ScheduleResponse.serializer(), schedule) to ("\"slot\":\"evening\"" to "\"slot\":\"dusk\"")),
            "/api/today" to (sample.answer("/api/today").second to ("\"status\":\"done\"" to "\"status\":\"waiting\"")),
            "GET /api/journal" to (sample.answer("GET /api/journal").second to ("\"status\":\"done\"" to "\"status\":\"translating\"")),
            "/api/alerts" to ("{\"alerts\":[{\"id\":\"disk_full\",\"message\":\"The disk is full.\",\"since\":null}]}" to ("" to "")),
            "/api/checkins/claim" to ("{\"claimed\":false,\"checkin\":{\"status\":\"snoozed\"}}" to ("" to "")),
        )
        answer = answers { request ->
            new.entries.firstOrNull { it.key in request }?.value?.let { (json, word) ->
                check(word.first in json)
                200 to json.replaceFirst(word.first, word.second)
            }
        }
        Notifications.createChannels(app)
        assertEquals(SyncResult.OK, runBlocking { Checkins.sync(app) })
        assertEquals(listOf(due), runBlocking { LocalStore.schedule(app) }?.slots)
        assertEquals(sample.today.picks.drop(1), runBlocking { LocalStore.today(app) }?.picks)
        assertEquals(SampleHistory.journal.drop(1), journal())
        assertEquals("said as it is", listOf<Pair<String?, String?>>("The disk is full." to null), said())
        assertEquals("asked again later", SlotPhase.HELD_ELSEWHERE, state().slots[slotKey(due.slot.value, due.logicalDate)]?.phase)

        // Not Cairn's answer at all: the schedule that's here stays.
        answer = { 200 to "<html>" }
        assertEquals(SyncResult.UNREACHABLE, runBlocking { Checkins.sync(app) })
        assertEquals(listOf(due), runBlocking { LocalStore.schedule(app) }?.slots)
    }

    /** What was kept by an app that didn't know something yet, and by one that knew more. */
    @Test
    fun filesFromAnotherVersion() {
        runBlocking { LocalStore.saveDevices(app, sample.devices) }
        val file = File(app.filesDir, "devices.json")
        val kept = file.readText()
        file.writeText(kept.replaceFirst("\"last_active_at\":\"[^\"]*\"".toRegex(), "\"battery\":80"))
        assertEquals(listOf(sample.devices.first().copy(lastActiveAt = null)) + sample.devices.drop(1), runBlocking { LocalStore.devices(app) })
        file.writeText(kept.replaceFirst("\"kind\":\"phone\"", "\"kind\":\"watch\""))
        assertEquals(sample.devices.drop(1), runBlocking { LocalStore.devices(app) })
    }

    /** What the server has set up is asked with every sync, and kept while it can't say. */
    @Test
    fun whatTheServerHas() {
        fun known() = runBlocking { extras(app) }
        val info = sample.server.info.copy(extras = sample.noExtras)
        assertEquals("before the first", EVERYTHING, known())
        answer = answers { if (it == "GET /api/server") 200 to CairnJson.encodeToString(ServerInfo.serializer(), info) else null }
        runBlocking { Checkins.sync(app) }
        assertEquals(info, runBlocking { LocalStore.serverInfo(app) })
        for (body in listOf(503 to "{}", 200 to "<html>")) {
            answer = answers { if (it == "GET /api/server") body else null }
            assertEquals("the rest of the sync goes on", SyncResult.OK, runBlocking { Checkins.sync(app) })
            assertEquals(sample.noExtras, known())
        }
        answer = answers { if (it == "GET /api/server") 404 to "{}" else null }
        runBlocking { Checkins.sync(app) }
        assertEquals("one from before it could be asked", EVERYTHING, known())
    }

    private fun history() = runBlocking { LocalStore.history(app) }
    private fun correct(checkin: String, date: String, mood: Int) = runBlocking { Checkins.correctMood(app, checkin, date, mood) }

    /** The last 30 days, once a day. What was changed on them here shows until a copy from after it was sent is in. */
    @Test
    fun aSyncKeepsAMonthOfHistory() {
        correct("a", "2026-12-12", 4)
        correct("a", "2026-12-12", 5)
        runBlocking { Checkins.setBasic(app, "outside", "2026-12-12", true) }
        correct("old", "2026-10-12", 2)
        assertEquals("the last one counts", listOf("mood a", "basic outside", "mood old"), state().pastOps.map { "${it.kind} ${it.checkinId ?: it.basicId}" })

        answer = answers { if ("/api/history?" in it) 503 to "{}" else null }
        assertEquals("the rest of the sync goes on", SyncResult.OK, runBlocking { Checkins.sync(app) })
        assertEquals(listOf("""PUT /api/checkins/a/mood {"mood":4}""", """PUT /api/checkins/a/mood {"mood":5}""", """PUT /api/checkins/old/mood {"mood":2}"""), got.filter { "/mood" in it })
        assertEquals("sent, and still shown from here", 3 to null, state().pastOps.size to history())

        answer = answers()
        got.clear()
        repeat(2) { runBlocking { Checkins.sync(app) } }
        assertEquals("once, the journal too", listOf("GET /api/journal", "GET /api/history?days=30"), got.filter { "/api/history" in it || "/api/journal" in it })
        assertEquals(SampleHistory.journal, journal())
        assertEquals("with the notes from check-ins", SampleHistory.notes.map { it.id }, notes()?.map { it.id })
        assertEquals("2026-11-15".."2026-12-14", history()!!.days.run { first().logicalDate..last().logicalDate })
        assertEquals("the older day wasn't fetched", listOf("old"), state().pastOps.map { it.checkinId })

        val pairing = runBlocking { PairingStore(app).load()!! }
        assertEquals(90, runBlocking { Past.fetch(app, pairing, 90) }.days.size)
        assertEquals("only the newest stay on the phone", KEPT_HISTORY to 0, history()!!.days.size to state().pastOps.size)
    }

    private fun journal() = runBlocking { LocalStore.journal(app) }?.entries
    private fun notes() = runBlocking { LocalStore.journal(app) }?.notes

    /** One from before the notes could be asked for: the entries are here all the same. */
    @Test
    fun anOlderServersJournal() {
        val pairing = runBlocking { PairingStore(app).load()!! }
        answer = answers { if (it == "GET /api/checkins/notes") 404 to "404 Not Found" else null }
        runBlocking { Journal.fetch(app, pairing) }
        assertEquals(SampleHistory.journal to null, journal() to notes())
        answer = answers()
        runBlocking { Journal.fetch(app, pairing) }
        assertEquals(SampleHistory.notes.map { it.id }, notes()?.map { it.id })
        answer = answers { if (it == "GET /api/checkins/notes") 503 to "{}" else null }
        runBlocking { Journal.fetch(app, pairing) }
        assertEquals("the ones that are here stay", SampleHistory.notes.map { it.id }, notes()?.map { it.id })
        runBlocking { Journal.clipIs(app, "loose", null) }
        assertEquals(listOf("called", "wrote"), notes()?.map { it.id })
    }

    /** Stops a recording at half past two. */
    private fun record(): WaitingEntry {
        val sound = File(app.cacheDir, "recording.ogg").apply { writeText("sound") }
        JournalQueue.add(app, sound, Instant.parse("2026-12-14T19:30:00Z").toEpochMilli(), 12.4)
        return JournalQueue.read(app).first()
    }

    /** What the server makes of a recording, before it has transcribed it. */
    private fun saved(waiting: WaitingEntry) = entry(waiting.id, "2026-12-14", waiting.recordedAt, 12.0, "", status = JournalEntry.Status.TRANSCRIBING)

    private fun upload() = runBlocking { JournalQueue.flush(app) }

    @Test
    fun aRecordingGoesToTheJournal() {
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        val waiting = record()
        answer = { 503 to "{}" }
        assertTrue("tries again later", upload())
        assertEquals(listOf(waiting), JournalQueue.pending.value)

        answer = { 200 to CairnJson.encodeToString(JournalEntry.serializer(), saved(waiting)) }
        assertFalse(upload())
        assertEquals("the newest one", listOf(saved(waiting)) + SampleHistory.journal, journal())
        assertTrue(JournalQueue.pending.value.isEmpty() && !JournalQueue.file(app, waiting.id).exists())
        assertTrue(got.last(), got.last().startsWith("POST /api/journal {\"id\":\"${waiting.id}\",\"recorded_at\":\"2026-12-14T19:30:00Z\",\"duration_s\":12,"))
    }

    /** The server keeps one that arrives without voice, and has no text for it yet. */
    @Test
    fun aRecordingIsSentWithoutVoiceToo() {
        runBlocking {
            LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) }
            LocalStore.saveServerInfo(app, sample.server.info.copy(extras = sample.noExtras, voiceAvailable = true))
        }
        val waiting = record()
        // One from before that doesn't take it.
        answer = { 409 to """{"error":"not_configured","message":"-"}""" }
        assertTrue("tries again later", upload())
        assertEquals(listOf(waiting), JournalQueue.read(app))
        assertTrue(JournalQueue.file(app, waiting.id).exists())

        got.clear()
        val kept = saved(waiting).copy(status = JournalEntry.Status.FAILED)
        answer = { 200 to CairnJson.encodeToString(JournalEntry.serializer(), kept) }
        assertFalse(upload())
        assertFalse(upload())
        assertEquals("once", 1, got.size)
        assertEquals(listOf(kept) + SampleHistory.journal, journal())
        assertTrue(JournalQueue.pending.value.isEmpty() && !JournalQueue.file(app, waiting.id).exists())
    }

    /** The app in front and the worker, both at it. */
    @Test
    fun aRecordingGoesOnceFromTwoSenders() {
        val waiting = record()
        answer = {
            Thread.sleep(300)
            200 to CairnJson.encodeToString(JournalEntry.serializer(), saved(waiting))
        }
        assertEquals(listOf(false, false), runBlocking { List(2) { async { JournalQueue.flush(app) } }.awaitAll() })
        assertEquals("the second finds nothing left", 1, got.size)
        assertTrue(JournalQueue.pending.value.isEmpty())
    }

    @Test
    fun aRecordingDeletedWhileItUploads() {
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        val waiting = record()
        answer = { request ->
            if (request.startsWith("POST")) JournalQueue.delete(app, waiting.id)
            200 to CairnJson.encodeToString(JournalEntry.serializer(), saved(waiting))
        }
        assertFalse(upload())
        assertEquals("goes from the server too", listOf("POST /api/journal", "DELETE /api/journal/${waiting.id}"), got.map { it.split(' ').take(2).joinToString(" ") })
        assertEquals(SampleHistory.journal, journal())
    }

    /** Saves an entry typed at half past two. */
    private fun write(text: String = "Saw a heron.\nIt left."): WaitingEntry {
        JournalQueue.add(app, text, Instant.parse("2026-12-14T19:30:00Z").toEpochMilli())
        return JournalQueue.read(app).first()
    }

    private fun written(waiting: WaitingEntry) = typed(waiting.id, "2026-12-14", waiting.recordedAt, waiting.text!!)

    @Test
    fun aTypedEntryGoesToTheJournalOnce() {
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        val waiting = write()
        assertEquals("only its JSON", listOf("${waiting.id}.json"), pending())
        answer = { 503 to "{}" }
        assertTrue("tries again later", upload())
        // A server that isn't updated yet doesn't know the route.
        answer = { 404 to "404 Not Found" }
        assertTrue("and then too", upload())
        assertEquals("with all of its text", listOf(waiting), JournalQueue.read(app))

        got.clear()
        answer = { 200 to CairnJson.encodeToString(JournalEntry.serializer(), written(waiting)) }
        assertFalse(upload())
        assertFalse(upload())
        assertEquals("once", listOf("""POST /api/journal/typed {"id":"${waiting.id}","written_at":"2026-12-14T19:30:00Z","text":"Saw a heron.\nIt left."}"""), got)
        assertEquals(listOf(written(waiting)) + SampleHistory.journal, journal())
        assertTrue(JournalQueue.pending.value.isEmpty() && pending().isEmpty())
    }

    @Test
    fun aTypedEntryDeletedWhileItWaits() {
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        JournalQueue.delete(app, write().id)
        assertFalse(upload())
        assertTrue("before it's sent, the server never hears of it", got.isEmpty() && pending().isEmpty())

        val waiting = write()
        answer = { request ->
            if (request.startsWith("POST")) JournalQueue.delete(app, waiting.id)
            200 to CairnJson.encodeToString(JournalEntry.serializer(), written(waiting))
        }
        assertFalse(upload())
        assertEquals("while it's sent, it goes from there too", listOf("POST /api/journal/typed", "DELETE /api/journal/${waiting.id}"), got.map { it.split(' ').take(2).joinToString(" ") })
        assertEquals(SampleHistory.journal, journal())
    }

    @Test
    fun oneDeletedWhileAnotherUploads() {
        val first = write("First.")
        JournalQueue.add(app, "Second.", Instant.parse("2026-12-14T20:30:00Z").toEpochMilli())
        val second = JournalQueue.read(app).first { it.text == "Second." }
        answer = {
            JournalQueue.delete(app, second.id)
            200 to CairnJson.encodeToString(JournalEntry.serializer(), written(first))
        }
        assertFalse(upload())
        assertEquals("only the first is sent", 1, got.size)
    }

    /** One refused for good stays here too. */
    @Test
    fun aTypedEntryTheServerWontTake() {
        val waiting = write()
        answer = { 400 to """{"error":"invalid","message":"-"}""" }
        assertFalse("not again on its own", upload())
        assertEquals(listOf(waiting), JournalQueue.read(app))
    }

    /** From before entries could be typed, and one that was cut off as it was written. */
    @Test
    fun aQueueFromAnOlderVersion() {
        val dir = File(app.filesDir, "journal-pending").apply { mkdirs() }
        File(dir, "old.json").writeText("""{"recordedAt":"2026-12-14T19:30:00Z","durationS":12.4}""")
        File(dir, "old.ogg").writeText("sound")
        File(dir, "new.json.tmp").writeText("""{"recordedAt":"2026-12-14T""")
        val old = WaitingEntry("old", "2026-12-14T19:30:00Z", 12.4)
        assertEquals(listOf(old), JournalQueue.read(app))
        answer = { 200 to CairnJson.encodeToString(JournalEntry.serializer(), saved(old)) }
        assertFalse(upload())
        assertTrue(got.single().startsWith("POST /api/journal {\"id\":\"old\""))
        // A recording's JSON without its recording is of no use.
        File(dir, "lost.json").writeText("""{"recordedAt":"2026-12-14T19:30:00Z","durationS":12.4}""")
        assertFalse(upload())
        assertTrue(JournalQueue.read(app).isEmpty())
    }

    private fun pending() = File(app.filesDir, "journal-pending").list().orEmpty().toList()

    /** One asked for before the entry was there would take it out again. */
    @Test
    fun aRecordingThatArrivesWhileTheJournalIsFetched() {
        val pairing = runBlocking { PairingStore(app).load()!! }
        val new = saved(WaitingEntry("new", "2026-12-14T19:30:00Z", 12.0))
        runBlocking { LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) } }
        fun asked() = got.count { it == "GET /api/journal" }
        answer = answers { request ->
            if (request != "GET /api/journal") return@answers null
            if (asked() == 1) runBlocking { Journal.put(app, new) }
            journalJson(if (asked() == 1) SampleHistory.journal else listOf(new) + SampleHistory.journal)
        }
        runBlocking { Journal.fetch(app, pairing) }
        assertEquals("fetched again", 2 to listOf(new) + SampleHistory.journal, asked() to journal())

        answer = { 404 to "{}" }
        runBlocking { Journal.delete(app, pairing, "new") }
        assertEquals("gone already is as good as deleted", SampleHistory.journal, journal())
        answer = { 503 to "{}" }
        assertThrows(ApiException::class.java) { runBlocking { Journal.delete(app, pairing, "walk") } }
        assertEquals("still there", SampleHistory.journal, journal())
    }

    @Test
    fun aMoodTheServerWontTakeShowsAsItWas() {
        correct("gone", "2026-12-12", 4)
        answer = { if ("/mood" in it) 404 to """{"error":"not_found","message":"-"}""" else 200 to "{}" }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertTrue(queued().isEmpty() && state().pastOps.isEmpty())
    }

    /** Removed on another device: whichever request hears it first, the phone is signed out. */
    @Test
    fun aRemovedPhoneKeepsOnlyWhatWasntSent() {
        val now = Sample(Instant.now(), date = LocalDate.now().toString())
        val due = now.slot(Slot.EVENING, -10)
        val stamps = queue(blank.copy(title = "Buy stamps"))
        val waiting = record()
        val pairings = PairingStore(app)
        Notifications.createChannels(app)
        val hears = mapOf<String, suspend () -> Any>(
            "a sync" to { Checkins.sync(app) },
            "a change" to { Checkins.flushQueue(app) },
            "a check-in" to { Checkins.runDue(app) },
            "a recording" to { JournalQueue.flush(app) },
        )
        for ((what, hear) in hears) {
            server.token = "token"
            runBlocking {
                pairings.save(Pairing(server.address, "device", "token", HomeNetwork(setOf("https://192.168.1.20:8443"), "c")))
                LocalStore.saveSchedule(app, now.schedule.copy(slots = listOf(due)))
                LocalStore.saveToday(app, now.today)
                LocalStore.saveDevices(app, now.devices)
                LocalStore.updateJournal(app) { KeptJournal(1, SampleHistory.journal) }
                LocalStore.updateNote(app) { LocalNote("Milk", base = "") }
                LocalStore.saveJournalDraft(app, "Half a thought")
                Notifications.showCheckin(app, now.slot(Slot.AFTERNOON, -20))
                Alarms.set(app, System.currentTimeMillis() + 60_000)
            }
            assertEquals("the phone before $what", 1 to 1, said().size to alarms().size)

            server.token = "another"
            runBlocking { hear() }
            assertEquals("signed out by $what", null, runBlocking { pairings.load() })
            assertEquals("to pair it again", server.address, runBlocking { pairings.serverUrl() })
            assertEquals("nothing of the server's", emptyList<String>(), files() - setOf("queue.json", "note.json", "journal-draft.json"))
            assertEquals("what wasn't sent", stamps to "Milk", queued() to note().text)
            assertEquals("nor saved", "Half a thought", runBlocking { LocalStore.journalDraft(app) })
            assertEquals("recordings too", listOf(waiting), JournalQueue.read(app))
            assertEquals("no check-in and no alarm after $what", 0 to 0, said().size to alarms().size)
        }
        assertEquals(SyncResult.NOT_PAIRED, runBlocking { Checkins.sync(app) })
    }

    /** A sign-in page on the way to the server says the same number, but it isn't Cairn that says it. */
    @Test
    fun onlyCairnCanSayThatItWasRemoved() {
        val stamps = queue(blank.copy(title = "Buy stamps"))
        answer = { 401 to "<html>" }
        assertEquals(SyncResult.UNREACHABLE, runBlocking { Checkins.sync(app) })
        assertEquals("token" to stamps, runBlocking { PairingStore(app).load() }?.token to queued())
    }

    private fun files() = app.filesDir.listFiles { it.extension == "json" }!!.map { it.name }
    private fun alarms() = shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms

    @Test
    fun whatStaysWhenItsPairedAgain() {
        runBlocking {
            LocalStore.saveToday(app, sample.today)
            LocalStore.updateNote(app) { LocalNote("Milk", base = "Milk") }
            // Late: the phone has been paired again since.
            SignOut.removed(app, Pairing(server.address, "older", "older"))
            assertEquals("token" to sample.today, PairingStore(app).load()?.token to LocalStore.today(app))

            SignOut.removed(app, PairingStore(app).load()!!)
            assertEquals("the server has the note", LocalNote(), LocalStore.note(app))
            val stamps = queue(blank.copy(title = "Buy stamps")).single()
            PairingStore(app).save(Pairing(server.address, "new", "new"))
            server.token = "new"
            answer = answers()
            assertEquals(SyncResult.OK, Checkins.sync(app))
            assertEquals("sent now", "PUT /api/tasks/${stamps.taskId} ${stamps.body}", got.first())
        }
    }

    @Test
    fun unpairedByHandNothingStays() {
        queue(blank.copy(title = "Buy stamps"))
        type("Milk", over = "")
        val waiting = record()
        write()
        runBlocking {
            LocalStore.saveJournalDraft(app, "Half a thought")
            assertTrue(LocalStore.anyUnsent(app))
            LocalStore.saveToday(app, sample.today)
            SignOut.unpair(app)
            assertFalse(LocalStore.anyUnsent(app))
            assertEquals(null to null, PairingStore(app).run { load() to serverUrl() })
        }
        assertEquals("a begun entry goes too", emptyList<String>(), files())
        assertTrue(JournalQueue.pending.value.isEmpty() && !JournalQueue.file(app, waiting.id).exists())
    }

    private val nyc = ZoneId.of("America/New_York")
    private fun queued() = runBlocking { LocalStore.queue(app) }
    private fun haircut() = queue(blank.of(CaptureItemType.EVENT, today).copy(title = "Haircut")).single()

    /** Queues a change to an event as it's shown here. */
    private fun change(event: CalendarEvent, after: EventForm.() -> EventForm): QueuedOp {
        val before = EventForm.of(event, LocalDateTime.parse("2026-12-14T15:00"), nyc)
        return EventEdits.change(event, before, before.after(), nyc)!!.also { runBlocking { LocalStore.enqueue(app, it) } }
    }

    /** The title and text of what the phone says, newest last. */
    private fun said() = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications
        .map { it.extras.getString(Notification.EXTRA_TITLE) to it.extras.getString(Notification.EXTRA_TEXT) }

    private fun refuse(status: Int, code: String): (String) -> Pair<Int, String> =
        { if ("/api/events" in it) status to """{"error":"$code","message":"-"}""" else 200 to "{}" }

    @Test
    fun anEventCanBeChangedBeforeItsSent() {
        val made = haircut()
        assertEquals("the id it will have", made.event!!.id, EventEdits.googleId(Regex("\"id\":\"([^\"]+)").find(made.body)!!.groupValues[1]))
        val renamed = change(made.event) { copy(title = "Trim") }
        change(renamed.event!!) { copy(calendarId = "team#1@group.calendar.google.com") }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals(
            listOf(
                "POST /api/events ${made.body}",
                """PATCH /api/events/primary/${made.event.id} {"title":"Trim"}""",
                """PATCH /api/events/team%231%40group.calendar.google.com/${made.event.id} {"calendar_id":"team#1@group.calendar.google.com"}""",
            ),
            got,
        )
        assertEquals("shown until the calendar is fetched again", 3, runBlocking { LocalStore.state(app) }.sentOps.size)
    }

    @Test
    fun anEventGoogleWontTakeYetHoldsNothingUp() {
        val made = haircut()
        val renamed = change(made.event!!) { copy(title = "Trim") }
        val (task) = queue(blank.copy(title = "Buy stamps"))
        answer = refuse(502, "calendar_failed")
        assertEquals("tries again later", Checkins.FlushResult.RETRY, flush())
        assertEquals("what's done to it later waits behind it", listOf("POST /api/events ${made.body}", "PUT /api/tasks/${task.taskId} ${task.body}"), got)
        answer = refuse(409, "calendar_reauth")
        assertEquals(Checkins.FlushResult.RETRY, flush())
        assertEquals(listOf(made, renamed), queued())
        assertTrue(said().isEmpty())
    }

    @Test
    fun anEventThatCantBeAddedSaysSo() {
        Notifications.createChannels(app)
        change(haircut().event!!) { copy(title = "Trim") }
        answer = refuse(409, "not_connected")
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals("its changes go with it", 1, got.size)
        assertTrue(queued().isEmpty())
        assertEquals(listOf<Pair<String?, String?>>("Not added: Haircut" to "Calendar isn't connected"), said())
    }

    @Test
    fun aTimeSetElsewhereMeanwhileStays() {
        Notifications.createChannels(app)
        val dentist = Sample().events[1]
        change(dentist) { copy(span = span.on(today.plusDays(1))) }
        change(dentist) { copy(title = "Checkup") }
        answer = { if ("seen" in it) 409 to """{"error":"time_changed","message":"-"}""" else 200 to "{}" }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals("the rest of it is changed", """PATCH /api/events/me/dentist {"title":"Checkup"}""", got.last())
        assertTrue(queued().isEmpty())
        assertEquals(listOf<Pair<String?, String?>>("Not changed: Dentist" to "Its time was changed elsewhere"), said())
    }

    @Test
    fun oneThatsGoneAlreadyIsAsGoodAsDeleted() {
        Notifications.createChannels(app)
        val dentist = Sample().events[1]
        change(dentist) { copy(title = "Checkup") }
        runBlocking { LocalStore.enqueue(app, EventEdits.delete(dentist)) }
        answer = refuse(404, "not_found")
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals("nothing else about it is sent", listOf("DELETE /api/events/me/dentist"), got)
        assertTrue(queued().isEmpty() && said().isEmpty())
        assertEquals("gone here too, until the calendar is fetched again", 1, runBlocking { LocalStore.state(app) }.sentOps.size)

        change(dentist) { copy(title = "Checkup") }
        flush()
        assertEquals(listOf<Pair<String?, String?>>("Not changed: Checkup" to null), said())
    }

    @Test
    fun theNoteSaysWhatItWasTypedOver() {
        runBlocking { LocalStore.updateNote(app) { LocalNote("Milk", base = "Milk") } }
        type("Milk\nBread", over = "Milk")
        assertTrue(note().unsent)
        // The PC added eggs meanwhile, and the server kept both.
        answer = { 200 to """{"text":"Milk\nEggs\nBread","updated_at":null}""" }
        assertEquals(Checkins.FlushResult.DONE, flush())
        assertEquals(listOf("""PUT /api/note {"text":"Milk\nBread","base":"Milk"}"""), got)
        assertEquals(LocalNote("Milk\nEggs\nBread", base = "Milk\nEggs\nBread"), note())
        flush()
        assertEquals("nothing left to send", 1, got.size)
    }

    /** Otherwise the server would take the first save for another device's, and keep it beside the second. */
    @Test
    fun aSaveWhoseAnswerGotLostIsSentAgainAsItWas() {
        type("Ring the", over = "")
        answer = { 503 to "{}" }
        assertEquals(Checkins.FlushResult.RETRY, flush())
        type("Ring the plumber", over = "Ring the")
        answer = { 200 to """{"text":${Regex("\"text\":(\"[^\"]*\")").find(it)!!.groupValues[1]},"updated_at":null}""" }
        assertEquals(Checkins.FlushResult.DONE, flush())
        val first = """PUT /api/note {"text":"Ring the","base":""}"""
        assertEquals(listOf(first, first, """PUT /api/note {"text":"Ring the plumber","base":"Ring the"}"""), got)
        assertEquals(LocalNote("Ring the plumber", base = "Ring the plumber"), note())
    }
}
