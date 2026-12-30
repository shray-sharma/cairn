package app.cairn.android

import app.cairn.android.data.LocalState
import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = android.app.Application::class)
class SyncTextTest {
    private val ny = ZoneId.of("America/New_York")
    private val now = Instant.parse("2026-12-22T15:00:00Z")
    private val sample = Sample()

    private fun away(last: String?, wifi: OnWifi = OnWifi.NO) = Home(
        Pairing(null, "d", "t", HomeNetwork(setOf("https://192.168.1.20:4182"), "c")),
        Connection.Unreachable,
        source = sample.source.copy(state = LocalState(lastReachedAt = last?.let { Instant.parse(it).toEpochMilli() })),
        phone = PhoneState(wifi = wifi),
    )

    @Test
    fun sinceWhen() {
        fun line(last: String?) = syncLine(away(last), now, ny)
        assertNull("within the hour", line("2026-12-22T14:00:00Z"))
        assertEquals("Synced 8:40 AM", line("2026-12-22T13:40:00Z"))
        assertEquals("Synced yesterday", line("2026-12-22T04:59:00Z"))
        assertEquals("Synced yesterday", line("2026-12-21T05:00:00Z"))
        assertEquals("two days on", "Synced Dec 20", line("2026-12-21T04:59:00Z"))
        assertNull("not yet", line(null))
        assertNull("there now", syncLine(away("2026-12-20T13:40:00Z").copy(connection = Connection.Checking), now, ny))
        assertEquals("changes wait without a word", "Synced 8:40 AM", syncLine(away("2026-12-22T13:40:00Z").copy(unsent = 2), now, ny))
    }

    @Test
    fun howItStands() {
        val last = "2026-12-22T14:59:00Z"
        assertEquals("Not connected" to true, away(last, OnWifi.HOME).run { status to canTryAgain })
        assertEquals("it may be a new router", "Away from home Wi-Fi" to true, away(last, OnWifi.OTHER).run { status to canTryAgain })
        assertEquals("nowhere to look", "Away from home Wi-Fi" to false, away(last).run { status to canTryAgain })
        val tailscale = away(last).copy(pairing = Pairing("https://pc.example.ts.net", "d", "t"))
        assertEquals("Not connected" to true, tailscale.run { status to canTryAgain })
        assertEquals("Connected", tailscale.copy(connection = Connection.Ok("Phone", atHome = false)).status)
    }

    @Test
    fun awayUntilItAnswers() {
        val there = away(null).copy(connection = Connection.Ok("Phone", atHome = true))
        assertTrue(away(null).away && !there.away)
        assertFalse("the first look", there.copy(connection = Connection.Checking).away)
        assertTrue("looking again", there.copy(connection = Connection.Checking, missed = true).run { away && status == "Checking…" })
    }
}
