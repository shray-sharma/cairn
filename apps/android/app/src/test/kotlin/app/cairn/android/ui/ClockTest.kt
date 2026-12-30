package app.cairn.android.ui

import android.provider.Settings
import androidx.compose.foundation.layout.Column
import app.cairn.android.Clock
import app.cairn.android.Connection
import app.cairn.android.Home
import app.cairn.android.Pairing
import app.cairn.android.syncLine
import app.cairn.android.today.EventSpan
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment

/** Times as Android's own setting has them. */
class ClockTest : ScreenTest() {
    private val app get() = RuntimeEnvironment.getApplication()

    private fun set(hours: Int) {
        Settings.System.putString(app.contentResolver, Settings.System.TIME_12_24, "$hours")
        Clock.read(app)
    }

    @After
    fun asBefore() = set(12)

    @Test
    fun timesInWords() {
        val now = Instant.parse("2026-12-14T21:05:00Z")
        val monday = LocalDate.parse("2026-12-14")
        val home = Home(Pairing("https://pc", "d", "t"), connection = Connection.Unreachable)
        fun synced(at: String) = syncLine(home, now, ZoneId.of("America/New_York"), Instant.parse(at).toEpochMilli())
        fun event(from: Int, to: Int) = EventSpan(monday, LocalTime.of(from, 30), 60L * (to - from)).text(monday)

        assertEquals("4:05 PM", Clock.time("2026-12-14T21:05:00Z"))
        assertEquals("Mon, Dec 14 · 2:30 – 3:30 PM", event(14, 15))
        assertEquals("Can't reach Cairn. Last synced 8:40 AM.", synced("2026-12-14T13:40:00Z"))
        set(24)
        assertEquals("16:05", Clock.time("2026-12-14T21:05:00Z"))
        assertEquals("08:40", Clock.time("2026-12-14T13:40:00Z"))
        assertEquals("nothing to share", "Mon, Dec 14 · 14:30 – 15:30", event(14, 15))
        assertEquals("Can't reach Cairn. Last synced Dec 13, 08:40.", synced("2026-12-13T13:40:00Z"))
    }

    @Test
    fun theWheelsHaveTheWholeDay() {
        set(24)
        val picked = mutableListOf<LocalTime>()
        show { Column { TimePicker("Evening", LocalTime.of(22, 30), { picked += it }) {} } }
        assertFalse(shows("AM or PM"))
        assertEquals("22" to "30", picked("Hour") to picked("Minute"))
        picture("time-picker-24-hour")
        turn("Hour", 0)
        turn("Minute", 1)
        tap("Set")
        turn("Hour", 21)
        tap("Set")
        assertEquals(listOf(LocalTime.of(0, 5), LocalTime.of(21, 5)), picked)
        assertTrue("as the phone writes it", Clock.format.format(LocalTime.of(21, 5)) == "21:05")
    }
}
