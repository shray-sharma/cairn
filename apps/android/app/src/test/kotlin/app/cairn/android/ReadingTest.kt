package app.cairn.android

import app.cairn.android.api.model.Alert
import app.cairn.android.api.model.AlertsResponse
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.Checkin
import app.cairn.android.api.model.CheckinStatus
import app.cairn.android.api.model.ClaimResponse
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.DevicesResponse
import app.cairn.android.api.model.HistoryResponse
import app.cairn.android.api.model.JournalListResponse
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.api.model.WorthIt
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * Servers are updated before phones: a word that's new costs the item it's in, and nothing else.
 * There's one test for each kind of answer that a sync needs.
 */
class ReadingTest {
    private val sample = Sample()

    /** What the app makes of [value] when the server sends it with [word] in place of [known], and a new field in every item. */
    private fun <T> newer(serializer: KSerializer<T>, value: T, vararg words: Pair<String, String>): T {
        val sent = words.fold(CairnJson.encodeToString(serializer, value)) { json, (known, word) ->
            check(known in json) { "$known isn't in $json" }
            json.replaceFirst(known, word)
        }
        return CairnJson.read(serializer, withNews(CairnJson.parseToJsonElement(sent)).toString())
    }

    private fun withNews(json: JsonElement): JsonElement = when (json) {
        is JsonObject -> JsonObject(json.mapValues { withNews(it.value) } + ("brand_new" to JsonPrimitive("news")))
        is JsonArray -> JsonArray(json.map(::withNews))
        else -> json
    }

    @Test
    fun newFieldsDontMatter() {
        assertEquals(sample.schedule, newer(ScheduleResponse.serializer(), sample.schedule))
        assertEquals(sample.today, newer(TodayResponse.serializer(), sample.today))
        assertEquals(sample.server.info, newer(ServerInfo.serializer(), sample.server.info))
    }

    @Test
    fun theSchedule() {
        val slots = listOf(sample.slot(Slot.AFTERNOON, -30), sample.slot(Slot.EVENING, 360))
        val schedule = sample.schedule.copy(slots = slots)
        assertEquals(
            schedule.copy(slots = slots.drop(1), basics = schedule.basics.drop(1)),
            newer(ScheduleResponse.serializer(), schedule, "\"slot\":\"afternoon\"" to "\"slot\":\"noon\"", "\"label\":\"Brush teeth\"" to "\"title\":\"Brush teeth\""),
        )
    }

    @Test
    fun today() {
        val today = sample.today
        assertEquals(
            today.copy(picks = today.picks.drop(1)),
            newer(TodayResponse.serializer(), today, "\"status\":\"done\"" to "\"status\":\"waiting\""),
        )
        val asked = today.copy(unansweredCheckin = sample.slot(Slot.AFTERNOON, -30))
        assertEquals("one that may be missing is", today, newer(TodayResponse.serializer(), asked, "\"slot\":\"afternoon\"" to "\"slot\":\"noon\""))
    }

    @Test
    fun theDays() {
        val read = newer(DaysResponse.serializer(), sample.days, "\"source\":\"manual\"" to "\"source\":\"letter\"")
        val first = sample.days.days.first { it.tasks.isNotEmpty() }
        assertEquals("the first task went, its day didn't", sample.days.copy(days = sample.days.days.map { if (it == first) it.copy(tasks = it.tasks.drop(1)) else it }), read)
    }

    @Test
    fun theCalendars() {
        val status = CalendarStatus(true, true, false, null, sample.calendars)
        assertEquals(status, newer(CalendarStatus.serializer(), status))
        // A calendar without something this app needs.
        assertEquals(status.copy(calendars = status.calendars.drop(1)), newer(CalendarStatus.serializer(), status, "\"name\":\"Personal\"" to "\"title\":\"Personal\""))
    }

    @Test
    fun history() {
        val days = listOf(
            pastDay("2026-12-13", checkins = listOf(checkin("2026-12-13", 4, Slot.MORNING), checkin("2026-12-13", 2, Slot.LATE_NIGHT).copy(lateNight = LateNightAnswer.AUTOPILOT))),
            SampleHistory.days(3).first(),
        )
        val history = HistoryResponse(sample.date, days)
        val (night, full) = days
        assertEquals(
            history.copy(
                days = listOf(
                    night.copy(checkins = night.checkins.drop(1).map { it.copy(lateNight = null) }),
                    full.copy(games = full.games.map { if (it == full.games.first { game -> game.worthIt == WorthIt.YES }) it.copy(worthIt = null) else it }),
                ),
            ),
            newer(
                HistoryResponse.serializer(),
                history,
                "\"slot\":\"morning\"" to "\"slot\":\"dawn\"",
                "\"late_night\":\"autopilot\"" to "\"late_night\":\"asleep\"",
                "\"worth_it\":\"yes\"" to "\"worth_it\":\"very\"",
            ),
        )
    }

    @Test
    fun theJournal() {
        val journal = JournalListResponse(SampleHistory.journal)
        assertEquals(JournalListResponse(SampleHistory.journal.drop(1)), newer(JournalListResponse.serializer(), journal, "\"status\":\"done\"" to "\"status\":\"translating\""))
    }

    /** Its message is made to be shown as it is. */
    @Test
    fun anAlert() {
        val alerts = AlertsResponse(listOf(Alert("backup_failed", "The last backup failed.", null), Alert("disk_full", "The disk is full.", "2026-12-14T01:00:00.000Z")))
        assertEquals(alerts, newer(AlertsResponse.serializer(), alerts))
    }

    @Test
    fun theDevices() {
        val devices = DevicesResponse(sample.devices)
        assertEquals(DevicesResponse(sample.devices.drop(1)), newer(DevicesResponse.serializer(), devices, "\"kind\":\"phone\"" to "\"kind\":\"watch\""))
    }

    /** An answer that's a single item is unreadable with it. */
    @Test
    fun aClaim() {
        val claim = ClaimResponse(false, checkin)
        assertEquals(claim, newer(ClaimResponse.serializer(), claim))
        assertThrows(SerializationException::class.java) { newer(ClaimResponse.serializer(), claim, "\"status\":\"pending\"" to "\"status\":\"snoozed\"") }
    }

    private val checkin = Checkin(
        "c", Slot.EVENING, sample.date, sample.schedule.slots.first().at, sample.schedule.slots.first().expiresAt, CheckinStatus.PENDING,
        deliveredTo = "pc", releasedAt = null, respondedAt = null, mood = null, energy = null, lateNight = null, tags = emptyList(), note = null,
    )

    /** An older server says nothing of what came later: what may be missing is. */
    @Test
    fun anOlderServer() {
        val info = CairnJson.encodeToString(ServerInfo.serializer(), sample.server.info).replace(",\"phone_app\":null", "")
        assertEquals(sample.server.info, CairnJson.read(ServerInfo.serializer(), info))
    }

    @Test
    fun whatIsntAnAnswerAtAll() {
        for (text in listOf("<html>", "[]", "{}", "")) assertThrows(text, SerializationException::class.java) { CairnJson.read(ScheduleResponse.serializer(), text) }
    }
}
