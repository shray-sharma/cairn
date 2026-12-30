package app.cairn.android.settings

import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.api.model.SettingsChangesCheckinTimes
import app.cairn.android.api.model.SettingsChangesCheckinsOn
import app.cairn.android.api.model.SettingsCheckinTimes
import app.cairn.android.api.model.SettingsCheckinsOn
import app.cairn.android.api.model.Slot
import java.time.LocalTime

// What a change does to what's shown, until the server's answer is in. As on the desktop, Settings.tsx.

/** The four check-ins, in the order of the day. */
val CHECKINS = listOf(Slot.MORNING to "Morning", Slot.AFTERNOON to "Afternoon", Slot.EVENING to "Evening", Slot.LATE_NIGHT to "Late night")

fun Settings.asks(slot: Slot) = when (slot) {
    Slot.MORNING -> checkinsOn.morning
    Slot.AFTERNOON -> checkinsOn.afternoon
    Slot.EVENING -> checkinsOn.evening
    Slot.LATE_NIGHT -> checkinsOn.lateNight
}

fun Settings.time(slot: Slot): LocalTime = LocalTime.parse(
    when (slot) {
        Slot.MORNING -> checkinTimes.morning
        Slot.AFTERNOON -> checkinTimes.afternoon
        Slot.EVENING -> checkinTimes.evening
        Slot.LATE_NIGHT -> checkinTimes.lateNight
    },
)

/** When the day ends, or will once the change that's waiting starts. */
val Settings.dayEnds: LocalTime get() = LocalTime.of(dayBoundaryNext?.hour ?: dayBoundaryHour, 0)

/** Asks a check-in, or no longer. */
fun turn(slot: Slot, on: Boolean): SettingsChanges {
    fun of(which: Slot) = on.takeIf { slot == which }
    return SettingsChanges(checkinsOn = SettingsChangesCheckinsOn(of(Slot.MORNING), of(Slot.AFTERNOON), of(Slot.EVENING), of(Slot.LATE_NIGHT)))
}

/** Asks a check-in at another time. */
fun move(slot: Slot, to: LocalTime): SettingsChanges {
    fun of(which: Slot) = to.toString().takeIf { slot == which }
    return SettingsChanges(checkinTimes = SettingsChangesCheckinTimes(of(Slot.MORNING), of(Slot.AFTERNOON), of(Slot.EVENING), of(Slot.LATE_NIGHT)))
}

/** Except the hour the day ends at: the server says when that starts. */
fun Settings.with(changes: SettingsChanges) = copy(
    timezone = changes.timezone ?: timezone,
    checkinTimes = checkinTimes.with(changes.checkinTimes),
    checkinsOn = checkinsOn.with(changes.checkinsOn),
    lateNightReasons = changes.lateNightReasons ?: lateNightReasons,
)

private fun SettingsCheckinTimes.with(to: SettingsChangesCheckinTimes?) =
    SettingsCheckinTimes(to?.morning ?: morning, to?.afternoon ?: afternoon, to?.evening ?: evening, to?.lateNight ?: lateNight)

private fun SettingsCheckinsOn.with(to: SettingsChangesCheckinsOn?) =
    SettingsCheckinsOn(to?.morning ?: morning, to?.afternoon ?: afternoon, to?.evening ?: evening, to?.lateNight ?: lateNight)

fun Basic.with(changes: BasicChanges) = copy(
    label = changes.label ?: label,
    active = changes.active ?: active,
    sort = changes.sort ?: sort,
)

/** With this basic in it as it is now, added if it's new. It keeps its place among ones with the same number. */
fun List<Basic>.with(basic: Basic) = (if (any { it.id == basic.id }) map { if (it.id == basic.id) basic else it } else this + basic).sortedBy { it.sort }

/** In the order check-ins list them, numbered from 0. */
fun List<Basic>.inOrder(ids: List<String>) = map { it.copy(sort = ids.indexOf(it.id).takeIf { at -> at >= 0 } ?: it.sort) }.sortedBy { it.sort }

fun CalendarStatus.with(id: String, changes: CalendarChanges) = copy(
    calendars = calendars.map { if (it.id == id) it.copy(selected = changes.selected ?: it.selected, work = changes.work ?: it.work) else it },
)

/** [item] put before another, or last. */
fun <T> List<T>.moved(item: T, before: T?): List<T> {
    val rest = this - item
    val at = rest.indexOf(before).takeIf { it >= 0 } ?: rest.size
    return rest.take(at) + item + rest.drop(at)
}
