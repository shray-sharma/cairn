package app.cairn.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.settings.NotSaved
import app.cairn.android.settings.SettingsPage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment

class ConnectScreensTest : ScreenTest() {
    private val did = mutableListOf<String>()
    private var problem: ConnectProblem? by mutableStateOf(null)
    private var asks by mutableStateOf(true)
    private var busy by mutableStateOf(false)

    private fun connect(pc: String = "DESKTOP-7Q2K") = show { PhoneConnect(pc, asks, busy, problem, { did += "connect" }, { did += "cancel" }, { did += "allow" }) }
    private fun vpn(connected: Boolean) = show { VpnHelp(connected, busy, { did += "again" }, { did += "later" }) }

    @Test
    fun aLink() {
        connect()
        picture("connect")
        tap("Connect")
        tap("Cancel")
        assertEquals(listOf("connect", "cancel"), did)
        asks = false
        settle()
        assertFalse("only where Android asks", texts().any { "Android asks" in it })
        busy = true
        settle()
        assertFalse(canTap("Connecting…") || canTap("Cancel"))
    }

    @Test
    fun whyItDidntConnect() {
        problem = ConnectProblem.NOT_ALLOWED
        connect()
        picture("connect-not-allowed")
        tap("Open settings")
        assertEquals(listOf("allow"), did)
        asks = false
        for (it in listOf(ConnectProblem.OLD_CODE, ConnectProblem.UNREACHABLE, ConnectProblem.TOO_MANY, ConnectProblem.OTHER)) {
            problem = it
            settle()
            picture("connect-" + it.name.lowercase().replace('_', '-'))
            assertTrue(shows(it.text) && !shows("Open settings"))
        }
    }

    @Test
    fun withoutALink() {
        show { PhoneGet { did += "type" } }
        picture("connect-get")
        tap("Type the code instead")
        assertEquals(listOf("type"), did)
    }

    @Test
    fun justInstalledFromThePage() {
        var browser by mutableStateOf<(() -> Unit)?>({ did += "browser" })
        show { PhoneInstalled(browser) { did += "type" } }
        picture("connect-installed")
        tap("Open the browser")
        tap("Type the code instead")
        assertEquals(listOf("browser", "type"), did)
        browser = null
        settle()
        assertTrue(shows("Go back to the page in your browser and tap Connect.") && !shows("Open the browser"))
    }

    @Test
    fun withAVpn() {
        vpn(connected = true)
        picture("connect-vpn")
        tap("Try again")
        tap("Later")
        assertEquals(listOf("again", "later"), did)
    }

    @Test
    fun withAVpnBeforeItsConnected() {
        vpn(connected = false)
        assertFalse("nothing works yet", texts().any { "sent later" in it })
    }

    @Test
    fun aLinkToAnotherPc() {
        var notice by mutableStateOf<NotSaved?>(NotSaved("This phone is already connected. Disconnect it first.", SettingsPage.SERVER))
        show { Notice(notice, { notice = null }) { did += "open $it" } }
        picture("connect-already")
        tap("Open")
        assertEquals(listOf("open SERVER"), did)
        RuntimeEnvironment.setFontScale(1.5f)
        show { Notice(notice, { notice = null }) {} }
        picture("connect-already-large-text")
        notice = NotSaved("Couldn't save")
        settle()
        assertFalse("nowhere to go", shows("Open"))
    }

    @Test
    fun largeText() {
        RuntimeEnvironment.setFontScale(2f)
        problem = ConnectProblem.NOT_ALLOWED
        connect("LIVING-ROOM-DESKTOP-WITH-A-LONG-NAME")
        picture("connect-large-text")
    }

    @Test
    fun aVpnInLargeText() {
        RuntimeEnvironment.setFontScale(2f)
        vpn(connected = true)
        picture("connect-vpn-large-text")
    }
}
