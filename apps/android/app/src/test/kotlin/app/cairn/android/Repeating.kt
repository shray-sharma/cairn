package app.cairn.android

import app.cairn.android.api.model.RepeatUnit
import app.cairn.android.api.model.TaskRepeat

// Rules for tests.

/** Every [every] weeks on these weekdays, 0 for Sunday. */
fun weekly(vararg days: Int, every: Int = 1, from: String = "2026-12-15") =
    TaskRepeat(false, every, RepeatUnit.WEEK, days.toList(), null, from)

fun monthly(day: Int, every: Int = 1, from: String = "2027-01-01") = TaskRepeat(false, every, RepeatUnit.MONTH, emptyList(), day, from)

fun afterDone(every: Int, unit: String) = TaskRepeat(true, every, RepeatUnit.entries.first { it.value == unit }, emptyList(), null, null)
