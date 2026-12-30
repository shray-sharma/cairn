package app.cairn.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.BatteryTip
import app.cairn.android.Pairing
import app.cairn.android.PhoneState
import app.cairn.android.Removed
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.annotation.Config

/** Connecting the phone to a server, and what Android has to allow after that. */
class PairScreenTest : ScreenTest() {
    private val did = mutableListOf<String>()

    private fun form(removed: Removed?) = show { Framed { PairScreen(removed, busy = false, error = null) { server, code, name -> did += "$server $code $name" } } }

    @Test
    fun aNewPhone() {
        form(null)
        assertFalse(texts().any { "removed" in it })
        type("Server", "pc.example.ts.net")
        assertFalse("not without a code", canTap("Pair"))
        type("Pairing code", "K7QM-4XRT")
        tap("Pair")
        assertEquals(listOf("pc.example.ts.net K7QM-4XRT Phone"), did)
    }

    @Test
    fun oneThatWasRemoved() {
        form(Removed("pc.example.ts.net", unsent = true))
        picture("pair-removed")
        type("Pairing code", "K7QM-4XRT")
        tap("Pair")
        assertEquals("the same server as before", listOf("pc.example.ts.net K7QM-4XRT Phone"), did)
    }

    private var phone by mutableStateOf(PhoneState(notifications = false, battery = false, usage = false, batteryTip = BatteryTip.SAMSUNG))
    private val allow = PhoneActions(
        { phone = phone.copy(notifications = true) },
        { phone = phone.copy(battery = true) },
        { phone = phone.copy(usage = true) },
        { did += "app info" },
        { did += "never sleeping" },
        { did += "vpn" },
        { did += "security" },
        { phone = phone.copy(homeWifi = true) },
        { phone = phone.copy(widgets = phone.widgets + it) },
    )

    private fun setup() = show { SetupScreen(phone, Pairing("https://pc.example.ts.net", "device", "token"), allow) { did += "done" } }

    @Test
    fun whatAndroidHasToAllow() {
        setup()
        picture("setup-phone")
        repeat(3) { tap("Allow") }
        // The first sync says that the server is on the home network.
        phone = phone.copy(homeWifi = false)
        settle()
        assertTrue(shows("Home Wi-Fi"))
        tap("Allow")
        repeat(2) { tap("Add") }
        assertFalse(shows("Allow") || shows("Add"))
        picture("setup-phone-allowed")
        tap("Done")
        assertEquals(listOf("done"), did)
    }

    @Test
    @Config(qualifiers = "w360dp-h700dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        setup()
        picture("setup-phone-large-text")
        assertTrue("without scrolling", canTap("Done"))
    }
}
