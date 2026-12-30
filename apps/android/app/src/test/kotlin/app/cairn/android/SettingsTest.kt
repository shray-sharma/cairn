package app.cairn.android

import app.cairn.android.api.model.ExtraDownload
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.Leaves
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.api.model.Slot
import app.cairn.android.settings.Downloads
import app.cairn.android.settings.Saved
import app.cairn.android.settings.ServerAnswer
import app.cairn.android.settings.TimeZones
import app.cairn.android.settings.asks
import app.cairn.android.settings.inOrder
import app.cairn.android.settings.move
import app.cairn.android.settings.moved
import app.cairn.android.settings.progress
import app.cairn.android.settings.space
import app.cairn.android.settings.time
import app.cairn.android.settings.turn
import app.cairn.android.settings.with
import java.time.Instant
import java.time.LocalTime
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import kotlinx.serialization.SerializationException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** What a change to a setting does here and what of it is sent (SPEC 4.13), and the time zones. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = android.app.Application::class)
class SettingsTest {
    private val settings = Sample().settings

    private fun sent(changes: SettingsChanges) = CairnJson.encodeToString(SettingsChanges.serializer(), changes)

    @Test
    fun onlyWhatChangedIsSent() {
        assertEquals("""{"checkins_on":{"evening":false}}""", sent(turn(Slot.EVENING, false)))
        assertEquals("""{"checkin_times":{"late_night":"02:30"}}""", sent(move(Slot.LATE_NIGHT, LocalTime.of(2, 30))))
        assertEquals("""{"timezone":"Europe/London"}""", sent(SettingsChanges(timezone = "Europe/London")))
    }

    @Test
    fun aChangeLeavesTheRest() {
        val changed = settings.with(turn(Slot.EVENING, false)).with(move(Slot.MORNING, LocalTime.of(8, 30))).with(SettingsChanges(lateNightReasons = listOf("Other")))
        assertEquals(listOf(true, true, false, true), Slot.entries.map { changed.asks(it) })
        assertEquals(LocalTime.of(8, 30) to LocalTime.of(15, 30), changed.time(Slot.MORNING) to changed.time(Slot.AFTERNOON))
        assertEquals("America/New_York" to listOf("Other"), changed.timezone to changed.lateNightReasons)
        assertEquals("only the server knows when it starts", settings, settings.with(SettingsChanges(dayBoundaryHour = 3)))
    }

    @Test
    fun movingToAnotherPlace() {
        val list = listOf("a", "b", "c")
        assertEquals(listOf("c", "a", "b"), list.moved("c", "a"))
        assertEquals(listOf("b", "c", "a"), list.moved("a", null))
        assertEquals("its place among those that are left", listOf("b", "a", "c"), list.moved("a", "c"))
    }

    @Test
    fun basicsInOrder() {
        val basics = Sample().schedule.basics.map { if (it.id == "outside") it.copy(active = false) else it }
        assertEquals(listOf("water", "outside", "teeth", "stretch"), basics.inOrder(listOf("water", "outside", "teeth", "stretch")).map { it.id })
        val renamed = basics.first().copy(label = "Floss")
        assertEquals(listOf("Floss", "Stretch", "Go outside", "Drink water"), basics.with(renamed).map { it.label })
        // From when only the ones that are on were numbered.
        val alike = basics.map { it.copy(sort = 0) }
        assertEquals("turned on where it is", basics.map { it.id }, alike.with(alike[2].copy(active = true)).map { it.id })
    }

    // Saved, against a server that answers when it's told to.

    private class Server {
        var value = listOf("a")
        val waiting = ArrayDeque<CompletableDeferred<Unit>>()

        /** Waits to be let through by [next]. */
        suspend fun answer(): List<String> {
            val turn = CompletableDeferred<Unit>()
            waiting += turn
            turn.await()
            return value
        }
    }

    private suspend fun Server.next(change: (List<String>) -> List<String> = { it }) {
        yield()
        value = change(value)
        waiting.removeFirst().complete(Unit)
        repeat(3) { yield() }
    }

    private suspend fun Server.refuse(status: Int) {
        yield()
        waiting.removeFirst().completeExceptionally(ApiException(status, "error", "-"))
        repeat(3) { yield() }
    }

    private val problems = mutableListOf<Int?>()
    private var kept: List<String>? = null

    private fun CoroutineScope.saved(server: Server) =
        Saved(this, { server.answer() }, { kept }, { kept = it }) { problems += (it as? ApiException)?.status }

    private fun Saved<List<String>>.add(server: Server, name: String) = change({ it + name }) {
        val answer = server.answer()
        ({ answer })
    }

    @Test
    fun changesShowAtOnceAndGoOneAfterAnother() = runBlocking {
        val server = Server()
        val list = saved(server)
        assertEquals("nothing before it's known", null, list.value)
        list.load()
        server.next()
        assertEquals(listOf("a") to listOf("a"), list.value to kept)

        list.add(server, "b")
        list.add(server, "c")
        assertEquals("both show", listOf("a", "b", "c"), list.value)
        yield()
        assertEquals("one at a time", 1, server.waiting.size)
        // Something else was changed on the PC.
        server.next { listOf("x", "b") }
        assertEquals("the answer, with what isn't answered yet", listOf("x", "b", "c"), list.value)
        server.next { it + "c" }
        assertEquals(listOf("x", "b", "c") to listOf("x", "b", "c"), list.value to kept)
        assertEquals("the rest of the app hears of each", listOf(null, null), problems)
    }

    @Test
    fun aChangeThatIsntSavedGoesBack() = runBlocking {
        val server = Server()
        val list = saved(server)
        list.load()
        server.next()
        list.add(server, "b")
        list.add(server, "c")
        server.refuse(0)
        assertEquals("only that one", listOf("a", "c"), list.value)
        server.next { it + "c" }
        assertEquals(listOf("a", "c"), list.value)
        assertEquals(listOf(0, null), problems)
        assertFalse("fetching worked", list.failed)
    }

    @Test
    fun whatWasAskedForBeforeAChangeIsOld() = runBlocking {
        val server = Server()
        val list = saved(server)
        list.load()
        server.next()
        list.load()
        yield()
        val old = server.waiting.removeFirst()
        list.add(server, "b")
        server.next { it + "b" }
        server.value = listOf("a")
        old.complete(Unit)
        repeat(3) { yield() }
        assertEquals(listOf("a", "b") to listOf("a", "b"), list.value to kept)
    }

    @Test
    fun withoutTheServerItsAsItWas() = runBlocking {
        kept = listOf("a", "b")
        val server = Server()
        val list = saved(server)
        list.load()
        server.refuse(0)
        assertEquals(listOf("a", "b") to true, list.value to list.failed)
        list.load()
        server.next()
        assertEquals(listOf("a") to false, list.value to list.failed)
        list.forget()
        assertEquals(null, list.value)
    }

    @Test
    fun theServersWords() = runBlocking {
        val settings = CairnJson.decodeFromString(Settings.serializer(), CairnJson.encodeToString(Settings.serializer(), settings))
        assertEquals("all there after a round trip", this@SettingsTest.settings, settings)
    }

    // What the server is.

    private val sample = Sample()

    /** Asks a server that [answer]s each path. */
    private fun asked(answer: (String) -> Pair<Int, String>) = TestServer().use { server ->
        server.answer = answer
        runBlocking { CairnApi().server(Pairing(server.address, "device", "token")) }
    }

    /** The sample's status, with some of it as a later version might send it. */
    private fun later(vararg words: Pair<String, String>) = asked { request ->
        val (status, body) = sample.answer(request)
        status to words.fold(body) { text, (now, then) -> text.replace("\"$now\"", "\"$then\"") }
    }.facts!!

    @Test
    fun whatTheServerIs() {
        assertEquals(ServerAnswer(sample.server), asked(sample::answer))
        val kept = CairnJson.encodeToString(ServerAnswer.serializer(), ServerAnswer(sample.server))
        assertEquals("all there after a round trip", ServerAnswer(sample.server), CairnJson.decodeFromString(ServerAnswer.serializer(), kept))
    }

    @Test
    fun anOlderServerHasNoAnswer() {
        assertEquals(ServerAnswer(null), asked { 404 to """{"error":"not_found","message":"-"}""" })
        assertEquals("out of reach isn't older", 500, assertThrows(ApiException::class.java) { asked { 500 to "{}" } }.status)
        assertThrows("nothing about what leaves isn't nothing leaves", SerializationException::class.java) { asked { if ("status" in it) 200 to "{}" else sample.answer(it) } }
    }

    @Test
    fun wordsFromANewerServerAreLeftOut() {
        val another = later("claude" to "telescope")
        assertEquals(sample.server.leaves.filter { it.id != Leaves.Id.CLAUDE } to true, another.leaves to another.moreLeaves)
        assertEquals("the rest stays", sample.server.backups, another.backups)
        assertEquals(sample.server.copy(backups = null), later("on\",\"folder" to "paused\",\"folder"))
    }

    // Voice and key points as downloads.

    private val voice = sample.voice.copy(state = ExtraDownload.State.FAILED, done = 5, problem = ExtraDownload.Problem.DAMAGED)

    private fun extras(vararg all: String) = TestServer().use { server ->
        server.answer = { 200 to """{"extras":[${all.joinToString()}]}""" }
        runBlocking { CairnApi().downloads(Pairing(server.address, "device", "token")) }
    }

    @Test
    fun whatCanBeDownloaded() {
        val points = sample.keyPoints
        val pointsJson = json(points, ExtraId.KEY_POINTS)
        assertEquals("a server from before key points", Downloads(voice), extras(json(voice)))
        assertEquals(Downloads(voice, points), extras(json(voice), pointsJson))
        assertEquals("one with voice of its own", Downloads(keyPoints = points), extras(pointsJson))
        assertEquals("one with both", Downloads(), extras())
        val kept = CairnJson.encodeToString(Downloads.serializer(), Downloads(voice, points))
        assertEquals("all there after a round trip", Downloads(voice, points), CairnJson.decodeFromString(Downloads.serializer(), kept))
        val before = """{"voice":{"state":"failed","size":750346568,"done":5,"disk":836757119,"ram":1500000000,"problem":"damaged"}}"""
        assertEquals("kept by the app before this one", Downloads(voice), CairnJson.decodeFromString(Downloads.serializer(), before))
        assertEquals("and with nothing to download", Downloads(), CairnJson.decodeFromString(Downloads.serializer(), """{"voice":null}"""))
        val old = TestServer().use { server ->
            server.answer = { 404 to """{"error":"not_found","message":"-"}""" }
            val api = CairnApi()
            val pairing = Pairing(server.address, "device", "token")
            assertThrows("not there, so it wasn't started", ApiException::class.java) { runBlocking { api.downloadExtra(pairing, ExtraId.VOICE) } }
            runBlocking { api.downloads(pairing) }
        }
        assertEquals("one from before there was anything to", Downloads(), old)
    }

    /** Each costs only itself: the rest is still known. */
    @Test
    fun wordsAboutDownloadsFromANewerServer() {
        val json = json(voice)
        assertEquals(Downloads(voice.copy(state = null)), extras(json.replace("\"failed\"", "\"paused\"")))
        assertEquals(Downloads(voice.copy(problem = null)), extras(json.replace("\"damaged\"", "\"cursed\"")))
        assertEquals("another extra beside it", Downloads(voice), extras(json.replace("\"voice\"", "\"pictures\""), json))
        assertEquals("larger than an Int", 5_000_000_000, extras(json(voice.copy(disk = 5_000_000_000))).voice?.disk)
    }

    @Test
    fun sizes() {
        assertEquals(listOf("750 MB", "840 MB", "1.5 GB", "990 MB", "1 GB", "2 GB"), listOf(750_346_568L, 836_757_119, 1_500_000_000, 994_000_000, 996_000_000, 2_000_000_000).map(::space))
        assertEquals("0 of 750 MB", progress(9_999_999, 750_346_568))
        assertEquals("310 of 750 MB", progress(318_000_000, 750_346_568))
        assertEquals("not all of it before it's there", "740 of 750 MB", progress(749_999_999, 750_346_568))
        assertEquals(listOf("4.2 GB", "4.3 GB", "3.7 GB"), sample.keyPoints.run { listOf(size, disk, ram) }.map(::space))
        assertEquals(listOf("0 of 4.2 GB", "0.9 of 4.2 GB", "1.2 of 4.2 GB"), listOf(0L, 950_000_000, 1_290_000_000).map { progress(it, sample.keyPoints.size) })
        assertEquals("0.9 of 1.5 GB", progress(999_000_000, 1_500_000_000))
    }

    // Time zones, the same as in apps/web/src/time-zones.test.ts.

    private val winter = Instant.parse("2027-01-11T15:00:00Z")

    @Test
    fun zonesGoByTheirCity() {
        assertEquals("New York", TimeZones.city("America/New_York"))
        assertEquals("Knox, Indiana", TimeZones.city("America/Indiana/Knox"))
        assertEquals("the same place, whichever of its names is used", listOf("Kolkata", "Kolkata"), listOf("Asia/Calcutta", "Asia/Kolkata").map(TimeZones::city))
        assertEquals("Kyiv", TimeZones.city("Europe/Kiev"))
        assertEquals("UTC", TimeZones.city("UTC"))
        assertTrue(TimeZones.same("Asia/Calcutta", "Asia/Kolkata") && !TimeZones.same("America/New_York", "America/Detroit"))
    }

    @Test
    fun zonesAreListedOnce() {
        val zones = TimeZones.all(winter)
        val cities = zones.map { it.city }
        assertEquals("twice: ${cities.groupBy { it }.filterValues { it.size > 1 }.keys}", cities.distinct(), cities)
        assertTrue(cities.indexOf("Chicago") < cities.indexOf("London"))
        assertEquals("Central Time", zones.first { it.city == "Chicago" }.name)
        assertTrue("${zones.size} of them", zones.size > 300)
    }

    @Test
    fun zonesAreFoundByCityOrName() {
        val zones = TimeZones.all(winter)
        fun found(text: String) = TimeZones.find(zones, text).map { it.city }
        assertEquals("New York", found("new y").first())
        assertTrue("its name before others that have the words", TimeZones.find(zones, "central time").first().name == "Central Time")
        assertTrue("part of a name", "Berlin" in found("central time"))
        assertEquals("Los Angeles", found("angeles los").single())
        assertEquals(zones.size, found(" ").size)
    }

    @Test
    fun theSameClockOnlyIfItsTheSameAllYear() {
        assertTrue(TimeZones.sameClock("America/New_York", "America/Detroit", winter))
        assertFalse(TimeZones.sameClock("America/New_York", "America/Chicago", winter))
        assertFalse("Phoenix has no summer time", TimeZones.sameClock("America/Denver", "America/Phoenix", winter))
        assertTrue(TimeZones.sameClock("Asia/Kolkata", "Asia/Calcutta", winter))
    }
}
