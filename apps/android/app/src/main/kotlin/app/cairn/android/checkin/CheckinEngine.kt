package app.cairn.android.checkin

import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.LocalState
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId

/**
 * Pure scheduling decisions, so they can be unit-tested. Times are epoch milliseconds.
 * The phone fires 30 s after the slot so a desktop in use claims it first (SPEC §4.4).
 */
object CheckinEngine {
    const val PHONE_DELAY_MS = 30_000L
    /** How often to retry a check-in another device holds, in case it's released. */
    const val RETRY_MS = 15 * 60_000L

    fun startOf(slot: ScheduleSlot) = Instant.parse(slot.at).toEpochMilli() + PHONE_DELAY_MS

    fun expiryOf(slot: ScheduleSlot) = Instant.parse(slot.expiresAt).toEpochMilli()

    /** Slots to claim now: due and untouched, or held elsewhere with the retry time reached. */
    fun due(slots: List<ScheduleSlot>, states: Map<String, SlotState>, now: Long): List<ScheduleSlot> =
        slots.filter { slot ->
            if (now < startOf(slot) || now >= expiryOf(slot)) return@filter false
            val state = states[slotKey(slot.slot.value, slot.logicalDate)]
            state == null || (state.phase == SlotPhase.HELD_ELSEWHERE && (state.retryAt ?: 0) <= now)
        }

    /** When to wake next, or null if nothing is scheduled. */
    fun nextWake(slots: List<ScheduleSlot>, states: Map<String, SlotState>, now: Long): Long? =
        slots.mapNotNull { slot ->
            val expires = expiryOf(slot)
            if (expires <= now) return@mapNotNull null
            val state = states[slotKey(slot.slot.value, slot.logicalDate)]
            when {
                state == null -> startOf(slot).takeIf { it > now }
                state.phase == SlotPhase.HELD_ELSEWHERE -> state.retryAt?.takeIf { it in (now + 1)..<expires }
                else -> null
            }
        }.minOrNull()

    /** The state after another device turned out to hold the check-in. */
    fun heldElsewhere(slot: ScheduleSlot, now: Long): SlotState {
        val retry = now + RETRY_MS
        return if (retry < expiryOf(slot)) {
            SlotState(SlotPhase.HELD_ELSEWHERE, retryAt = retry)
        } else {
            SlotState(SlotPhase.DONE)
        }
    }

    /**
     * The check-ins shown here that were turned off elsewhere: they were still open when [after] was
     * made, and it doesn't have them. [before]: the schedule they were shown from.
     */
    fun turnedOff(before: ScheduleResponse, after: ScheduleResponse, states: Map<String, SlotState>): List<ScheduleSlot> {
        val made = Instant.parse(after.generatedAt).toEpochMilli()
        val listed = after.slots.map { slotKey(it.slot.value, it.logicalDate) }.toSet()
        return before.slots.filter { slot ->
            val key = slotKey(slot.slot.value, slot.logicalDate)
            states[key]?.phase == SlotPhase.SHOWN && key !in listed && expiryOf(slot) > made
        }
    }

    /** How long to keep retrying an unreachable server before showing the check-in anyway. */
    const val OFFLINE_GRACE_MS = 2 * 60_000L
    const val OFFLINE_RETRY_MS = 30_000L

    /**
     * The state after a claim couldn't reach the server, or null to show the check-in anyway.
     * Waking from an alarm, the network (Tailscale) can take a moment to come up, so retry for a
     * short while first, unless it's [away]: then it's known that nothing will. If the server already
     * said another device has it, keep waiting for that.
     */
    fun unreachable(slot: ScheduleSlot, previous: SlotState?, now: Long, away: Boolean = false): SlotState? {
        if (previous?.phase == SlotPhase.HELD_ELSEWHERE && !previous.offline) return heldElsewhere(slot, now)
        if (away) return null
        val retry = now + OFFLINE_RETRY_MS
        return if (retry < startOf(slot) + OFFLINE_GRACE_MS && retry < expiryOf(slot)) {
            SlotState(SlotPhase.HELD_ELSEWHERE, retryAt = retry, offline = true)
        } else {
            null
        }
    }

    /** The logical day containing [now], from the schedule's day list. */
    fun currentLogicalDate(schedule: ScheduleResponse, now: Long): String =
        schedule.days.firstOrNull {
            now >= Instant.parse(it.startsAt).toEpochMilli() && now < Instant.parse(it.endsAt).toEpochMilli()
        }?.logicalDate ?: schedule.today.logicalDate

    /** The logical day of any moment, from when the schedule's days begin. */
    fun logicalDate(schedule: ScheduleResponse, at: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
        val dayStart = schedule.days.firstOrNull()?.let { Instant.parse(it.startsAt).atZone(zone).toLocalTime() } ?: LocalTime.MIDNIGHT
        val local = at.atZone(zone).toLocalDateTime()
        return (if (local.toLocalTime() < dayStart) local.toLocalDate().minusDays(1) else local.toLocalDate()).toString()
    }

    /**
     * The mood check-in the app offers (SPEC 4.4): [date]'s latest one until it's answered or
     * skipped, also after its window. Never the late-night one, which asks about the moment.
     */
    fun offer(schedule: ScheduleResponse, today: TodayResponse?, state: LocalState, date: String, now: Long): ScheduleSlot? {
        val unanswered = today?.takeIf { it.logicalDate == date }?.unansweredCheckin
        // The schedule leaves out slots that are over; the server still names the one it's missing.
        val latest = (schedule.slots + listOfNotNull(unanswered))
            .filter { it.logicalDate == date && Instant.parse(it.at).toEpochMilli() <= now }
            .maxByOrNull { Instant.parse(it.at) }
            ?: return null
        if (latest.slot == Slot.LATE_NIGHT) return null
        val phase = state.slots[slotKey(latest.slot.value, latest.logicalDate)]?.phase
        if (phase == SlotPhase.ANSWERED) return null
        // Synced since it was due: the server knows whether any device answered it. Otherwise
        // this phone offers what it has shown.
        val serverKnows = today?.logicalDate == date && (state.lastReachedAt ?: 0) >= startOf(latest)
        return latest.takeIf { if (serverKnows) unanswered?.slot == latest.slot else phase == SlotPhase.SHOWN }
    }

    /** The open slot (between its time and expiry) for [now], if any. */
    fun openSlot(slots: List<ScheduleSlot>, now: Long): ScheduleSlot? =
        slots.lastOrNull { now >= Instant.parse(it.at).toEpochMilli() && now < expiryOf(it) }
}
