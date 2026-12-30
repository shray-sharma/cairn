package app.cairn.android

import app.cairn.android.PhoneUsage.Event
import org.junit.Assert.assertEquals
import org.junit.Test

class PhoneUsageTest {
    private val min = 60_000L
    private val categories = mapOf("yt" to "video", "game" to "games", "home" to null, "mail" to "other")
    private fun sum(events: List<Event>, from: Long = 0, to: Long = 600 * min) =
        PhoneUsage.sum(events, from, to) { categories.getValue(it) }

    @Test
    fun sumsForegroundTimePerCategory() {
        val totals = sum(
            listOf(
                Event("yt", true, 10 * min), Event("yt", false, 40 * min),
                Event("home", true, 40 * min), Event("home", false, 41 * min),
                Event("game", true, 41 * min), Event("game", false, 61 * min),
                Event("yt", true, 70 * min), Event("yt", false, 75 * min),
            ),
        )
        assertEquals(mapOf("video" to 35 * 60L, "games" to 20 * 60L), totals)
    }

    @Test
    fun cutsAtTheDayBoundaryOnBothSides() {
        // In front from before the day began, and still in front at its end.
        val totals = sum(
            listOf(Event("mail", true, 90 * min), Event("mail", false, 130 * min), Event("yt", true, 590 * min)),
            from = 100 * min,
        )
        assertEquals(mapOf("other" to 30 * 60L, "video" to 10 * 60L), totals)
    }

    @Test
    fun anAppAlreadyInFrontCountsFromTheStartAndTheScreenGoingOffStopsIt() {
        val totals = sum(
            listOf(Event("game", false, 5 * min), Event("yt", true, 10 * min), Event(null, false, 25 * min)),
        )
        assertEquals(mapOf("games" to 5 * 60L, "video" to 15 * 60L), totals)
    }
}
