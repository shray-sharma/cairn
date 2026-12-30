package app.cairn.android

import app.cairn.android.api.model.LogicalDay
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ScheduleResponseToday
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CheckinEngineTest {
    private fun ms(iso: String) = Instant.parse(iso).toEpochMilli()

    private val morning = ScheduleSlot(Slot.MORNING, "2027-01-11", "2027-01-11T16:00:00Z", "2027-01-11T17:30:00Z")
    private val afternoon = ScheduleSlot(Slot.AFTERNOON, "2027-01-11", "2027-01-11T21:00:00Z", "2027-01-11T22:30:00Z")
    private val slots = listOf(morning, afternoon)
    private val morningKey = slotKey("morning", "2027-01-11")

    @Test
    fun firesThirtySecondsAfterTheSlot() {
        assertEquals(emptyList<ScheduleSlot>(), CheckinEngine.due(slots, emptyMap(), ms("2027-01-11T16:00:10Z")))
        assertEquals(listOf(morning), CheckinEngine.due(slots, emptyMap(), ms("2027-01-11T16:00:30Z")))
        assertEquals(ms("2027-01-11T16:00:30Z"), CheckinEngine.nextWake(slots, emptyMap(), ms("2027-01-11T15:00:00Z")))
    }

    @Test
    fun stillFiresLateIfThePhoneWasAsleepButNotAfterExpiry() {
        assertEquals(listOf(morning), CheckinEngine.due(slots, emptyMap(), ms("2027-01-11T17:00:00Z")))
        assertEquals(emptyList<ScheduleSlot>(), CheckinEngine.due(slots, emptyMap(), ms("2027-01-11T17:30:00Z")))
    }

    @Test
    fun doesNotRefireAHandledSlot() {
        val shown = mapOf(morningKey to SlotState(SlotPhase.SHOWN))
        val now = ms("2027-01-11T16:05:00Z")
        assertEquals(emptyList<ScheduleSlot>(), CheckinEngine.due(slots, shown, now))
        assertEquals(ms("2027-01-11T21:00:30Z"), CheckinEngine.nextWake(slots, shown, now))
    }

    @Test
    fun retriesEvery15MinutesWhileAnotherDeviceHoldsIt() {
        val now = ms("2027-01-11T16:00:30Z")
        val held = CheckinEngine.heldElsewhere(morning, now)
        assertEquals(SlotPhase.HELD_ELSEWHERE, held.phase)
        val states = mapOf(morningKey to held)
        assertEquals(now + CheckinEngine.RETRY_MS, CheckinEngine.nextWake(slots, states, now))
        assertEquals(listOf(morning), CheckinEngine.due(slots, states, now + CheckinEngine.RETRY_MS))
    }

    @Test
    fun stopsRetryingWhenTheNextRetryWouldBePastExpiry() {
        val held = CheckinEngine.heldElsewhere(morning, ms("2027-01-11T17:20:00Z"))
        assertEquals(SlotPhase.DONE, held.phase)
    }

    @Test
    fun nothingToWakeForAfterTheLastSlot() {
        assertNull(CheckinEngine.nextWake(slots, emptyMap(), ms("2027-01-11T23:00:00Z")))
    }

    @Test
    fun findsTheLogicalDayAndTheOpenSlot() {
        val schedule = ScheduleResponse(
            generatedAt = "2027-01-11T15:00:00Z",
            checkinsOn = true,
            days = listOf(
                LogicalDay("2027-01-11", "2027-01-11T10:00:00Z", "2027-01-12T10:00:00Z"),
                LogicalDay("2027-01-12", "2027-01-12T10:00:00Z", "2027-01-13T10:00:00Z"),
            ),
            slots = slots,
            basics = emptyList(),
            lateNightReasons = emptyList(),
            today = ScheduleResponseToday("2027-01-11", emptyList()),
        )
        // 3am local on the 12th still belongs to the 11th.
        assertEquals("2027-01-11", CheckinEngine.currentLogicalDate(schedule, ms("2027-01-12T08:00:00Z")))
        assertEquals("2027-01-12", CheckinEngine.currentLogicalDate(schedule, ms("2027-01-12T10:00:00Z")))
        assertEquals(morning, CheckinEngine.openSlot(slots, ms("2027-01-11T16:45:00Z")))
        assertNull(CheckinEngine.openSlot(slots, ms("2027-01-11T18:00:00Z")))
    }

    @Test
    fun retriesAnUnreachableServerForTwoMinutesThenShows() {
        val first = CheckinEngine.unreachable(morning, null, ms("2027-01-11T16:00:30Z"))
        assertEquals(SlotState(SlotPhase.HELD_ELSEWHERE, retryAt = ms("2027-01-11T16:01:00Z"), offline = true), first)
        val states = mapOf(morningKey to first!!)
        assertEquals(ms("2027-01-11T16:01:00Z"), CheckinEngine.nextWake(slots, states, ms("2027-01-11T16:00:40Z")))
        assertEquals(listOf(morning), CheckinEngine.due(slots, states, ms("2027-01-11T16:01:00Z")))
        // The last retry fits before 16:02:30; after that, show it.
        assertEquals(ms("2027-01-11T16:02:00Z"), CheckinEngine.unreachable(morning, first, ms("2027-01-11T16:01:30Z"))?.retryAt)
        assertNull(CheckinEngine.unreachable(morning, first, ms("2027-01-11T16:02:00Z")))
    }

    @Test
    fun anUnreachableServerDoesNotShowWhatAnotherDeviceHeld() {
        val held = CheckinEngine.heldElsewhere(morning, ms("2027-01-11T16:00:30Z"))
        val now = ms("2027-01-11T16:15:30Z")
        assertEquals(CheckinEngine.heldElsewhere(morning, now), CheckinEngine.unreachable(morning, held, now))
    }
}
