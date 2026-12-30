package app.cairn.android

import app.cairn.android.api.model.ExtraDownload.Problem
import app.cairn.android.api.model.ExtraDownload.State
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.data.LocalStore
import app.cairn.android.settings.ExtraOnPc
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

/** The whole app with a server that can download voice, and in some tests key points (SPEC 4.15). */
@Config(qualifiers = "w360dp-h1500dp-mdpi")
class ExtraOnPcTest : OfflineTest() {
    private val server = TestServer()

    @Volatile
    private var voice = sample.voice

    /** Null on a server from before there were any. */
    @Volatile
    private var points: ExtraOnPc? = null

    @Volatile
    private var entries = emptyList<JournalEntry>()

    /** The server refuses changes. */
    @Volatile
    private var refuses = false

    @After
    fun stopServer() = server.close()

    private fun ExtraOnPc.to(state: State, done: Long = 0, problem: Problem? = null) = copy(state = state, done = done, problem = problem)

    private fun paired() {
        server.answer = { request ->
            when (request) {
                "GET /api/server" -> {
                    val info = sample.server.info.run { copy(extras = extras.copy(voice = voice.state == State.ON), voiceAvailable = true, keyPointsAvailable = points?.let { true }) }
                    200 to CairnJson.encodeToString(ServerInfo.serializer(), info)
                }
                "GET /api/extras" -> 200 to """{"extras":[${listOfNotNull(json(voice), points?.let { json(it, ExtraId.KEY_POINTS) }).joinToString()}]}"""
                "POST /api/extras/voice/download" -> if (refuses) 500 to "{}" else {
                    voice = voice.to(State.DOWNLOADING, voice.done)
                    200 to json(voice)
                }
                "DELETE /api/extras/voice" -> if (refuses) 500 to "{}" else {
                    voice = voice.to(State.OFF)
                    200 to json(voice)
                }
                "POST /api/extras/key_points/download" -> {
                    points = points!!.to(State.DOWNLOADING, points!!.done)
                    200 to json(points!!, ExtraId.KEY_POINTS)
                }
                "DELETE /api/extras/key_points" -> {
                    points = points!!.to(State.OFF)
                    200 to json(points!!, ExtraId.KEY_POINTS)
                }
                "GET /api/journal" -> journalJson(entries)
                else -> sample.answer(request)
            }
        }
        runBlocking { PairingStore(app).save(Pairing(server.address, "device", "token")) }
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
    }

    private fun asked() = server.got.count { it == "GET /api/extras" }

    /** Whether it's asked how voice is while [settle] runs some seconds, more than there are between two times. */
    private fun asks(): Boolean {
        // What's under way comes in first.
        repeat(5) {
            Thread.sleep(20)
            settle()
        }
        val before = asked()
        repeat(16) {
            settle()
            Thread.sleep(20)
        }
        return asked() > before
    }

    @Test
    fun turningItOnFromTheJournal() {
        paired()
        tap("Journal")
        until("the way to it") { shows("Turn on voice") }
        assertTrue(shows("Write") && !shows("Record"))
        tap("Turn on voice")
        until("the page") { shows("Download") }
        assertFalse("nothing to follow", asks())
        tap("Download")
        until("it began") { shows("0 of 750 MB") }
        assertEquals(1, server.got.count { it == "POST /api/extras/voice/download" })
        voice = voice.to(State.DOWNLOADING, 318_000_000)
        until("how far it is") { shows("310 of 750 MB") }
        leave()
        assertFalse("the app was left", asks())
        comeBack()
        assertTrue(asks())
        voice = voice.to(State.DOWNLOADING, voice.size)
        until("the last part") { shows("Almost ready") }

        entries = listOf(entry("said", sample.date, "2026-12-14T19:30:00Z", 9.0, "", status = JournalEntry.Status.TRANSCRIBING))
        val syncs = server.got.count { "/api/schedule" in it }
        voice = voice.to(State.ON, voice.size)
        until("it's on") { shows("Remove") }
        until("the rest knows") { runBlocking { LocalStore.serverInfo(app) }!!.extras.voice }
        assertEquals("before the next sync", syncs, server.got.count { "/api/schedule" in it })
        assertFalse("there's nothing to follow any more", asks())
        back()
        until("back in the journal, with the recording that waited") { shows("Transcribing…") && shows("Record") }
        assertTrue("and the pen", shows("Write"))
        entries = listOf(entry("said", sample.date, "2026-12-14T19:30:00Z", 9.0, "The bread rose this time."))
        until("its text") { shows("The bread rose this time.") }
    }

    @Test
    fun turningItOff() {
        voice = voice.to(State.ON, voice.size)
        entries = listOf(entry("said", sample.date, "2026-12-14T19:30:00Z", 9.0, "", status = JournalEntry.Status.FAILED))
        paired()
        tap("Journal")
        until("with voice") { shows("Record") && shows("Couldn't transcribe it") }
        tap("Settings")
        until("the list") { shows("Voice on") }
        openRow("Journal", "Open")
        tap("Remove")
        refuses = true
        tap("Yes")
        until("it's as it was") { shows("Couldn't change it") && shows("Remove") }
        refuses = false
        tap("Remove")
        tap("Yes")
        until("it's off") { shows("Download") }
        back()
        back()
        until("without voice") { !shows("Record") && shows("Voice is off, so there's no text yet") }
    }

    /** As a Google Calendar that's connected there: with the next sync, which is every minute while the app is open. */
    @Test
    fun turnedOnOnThePc() {
        paired()
        tap("Journal")
        until("without voice") { shows("Turn on voice") }
        voice = voice.to(State.ON, voice.size)
        entries = listOf(entry("said", sample.date, "2026-12-14T19:30:00Z", 9.0, "", status = JournalEntry.Status.TRANSCRIBING))
        pauseAndResume()
        until("with it") { shows("Record") && shows("Transcribing…") }
        voice = voice.to(State.OFF)
        pauseAndResume()
        until("without it again") { !shows("Record") }
    }

    /** The server goes on with it by itself. */
    @Test
    fun aDownloadThatWaitsForAConnection() {
        voice = voice.to(State.FAILED, 318_000_000, Problem.OFFLINE)
        paired()
        tap("Settings")
        until("the list") { shows("Voice stopped") }
        openRow("Journal", "Open")
        until("why") { shows("Your PC has no connection. It goes on by itself once there is one.") }
        assertTrue(asks())
        leave()
        assertFalse("the app was left", asks())
        comeBack()
        voice = voice.to(State.DOWNLOADING, 402_000_000)
        until("it goes on") { shows("400 of 750 MB") }
        voice = voice.to(State.FAILED, 402_000_000, Problem.OFFLINE)
        until("no connection again") { shows("Stopped") }
        voice = voice.to(State.ON, voice.size)
        until("it's on") { shows("Remove") }
        assertFalse("nothing to follow any more", asks())
        assertEquals("nobody tapped", 0, server.got.count { it == "POST /api/extras/voice/download" })
    }

    /** It's started on the PC while the page is open here. */
    @Test
    fun aDownloadFromThePc() {
        paired()
        tap("Settings")
        until("the list") { shows("Voice off") }
        openRow("Journal", "Open")
        voice = voice.to(State.DOWNLOADING, 318_000_000)
        pauseAndResume()
        until("it shows") { shows("310 of 750 MB") }
        voice = voice.to(State.FAILED, 318_000_000, Problem.NO_SPACE)
        until("it follows from there") { shows("Your PC's drive with Cairn's data is too full") }
        assertFalse(asks())
        tap("Try again")
        until("it goes on") { shows("310 of 750 MB") }
        back()
        assertFalse("the page was left", asks())
        assertTrue(shows("Voice downloading"))
        openRow("Journal", "Open")
        tap("Cancel")
        until("it's gone") { shows("Download") }
        assertEquals(1, server.got.count { it == "DELETE /api/extras/voice" })
    }

    private fun sent(what: String) = server.got.filter { "/api/extras/" in it && it.startsWith(what) }

    /** Each has its own, and one request asks about both. */
    @Test
    @Config(qualifiers = "w360dp-h2000dp-mdpi")
    fun keyPointsNextToVoice() {
        points = sample.keyPoints
        paired()
        tap("Settings")
        until("the list") { shows("Voice and key points off") }
        openRow("Journal", "Open")
        tapLast("Download")
        until("it began") { shows("0 of 4.2 GB") }
        assertEquals(listOf("POST /api/extras/key_points/download"), sent("POST"))
        assertTrue("voice is still off", shows("Off") && shows("750 MB, once"))
        points = points!!.to(State.DOWNLOADING, 1_290_000_000)
        until("how far it is") { shows("1.2 of 4.2 GB") }

        tap("Download")
        until("voice too") { shows("0 of 750 MB") }
        voice = voice.to(State.ON, voice.size)
        until("voice is on") { shows("Remove") }
        points = points!!.to(State.FAILED, 1_290_000_000, Problem.OFFLINE)
        until("the other one is still followed") { shows("Your PC has no connection. It goes on by itself once there is one.") }
        assertTrue("and while it waits", asks())
        points = points!!.to(State.DOWNLOADING, 2_100_000_000)
        until("it goes on") { shows("2.1 of 4.2 GB") }
        back()
        assertTrue(shows("Key points downloading"))
        openRow("Journal", "Open")
        points = points!!.to(State.ON, points!!.size)
        until("both are on") { texts().count { it == "On" } == 2 }
        assertFalse("nothing to follow any more", asks())

        tapLast("Remove")
        tap("Yes")
        until("it's off") { shows("4.2 GB, once") }
        assertEquals(listOf("DELETE /api/extras/key_points"), sent("DELETE"))
        assertTrue("voice stays", shows("On"))
        back()
        assertTrue(shows("Voice on, key points off"))
    }

    /** From before the app was updated, and the server is away. */
    @Test
    fun whatThePhoneKeptBefore() {
        runBlocking {
            LocalStore.saveServerInfo(app, sample.server.info.copy(voiceAvailable = true))
            PairingStore(app).save(Pairing(address, "device", "token"))
        }
        File(app.filesDir, "downloads.json").writeText("""{"voice":${json(voice.to(State.ON, voice.size)).replace("\"id\":\"voice\",", "")}}""")
        saved(sample.source)
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
        tap("Settings")
        until("the list") { shows("Voice on") }
        openRow("Journal", "Open")
        assertTrue(shows("On") && !shows("Key points"))
    }
}
