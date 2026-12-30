package app.cairn.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import app.cairn.android.data.LocalStore
import app.cairn.android.today.TaskEdits
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The whole app, opened by the link on the PC's page. */
class LinkTest : OfflineTest() {
    private val pc = TestServer(TestCertificate.PC)
    private val wifi = TestWifi(PC to pc)
    private val networks = TestNetworks(homeWifi())

    @Before
    fun atHome() {
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        HomeRoute.start(app)
        HomeRoute.networks = { networks }
        HomeRoute.sockets = wifi
        pc.answer = { if (it.startsWith("POST /api/pair ")) 200 to """{"device_id":"new","token":"new"}""" else sample.answer(it) }
        runBlocking { PairingStore(app).clear() }
    }

    @After
    fun away() {
        // One that's cut off would hold up the syncs of every test after it.
        if (pairing() != null) until("the sync is through") { runBlocking { LocalStore.state(app) }.lastReachedAt != null }
        pc.close()
        HomeRoute.networks = ::PhoneNetworks
        HomeRoute.sockets = javax.net.SocketFactory.getDefault()
    }

    private fun link(certificate: TestCertificate = TestCertificate.PC) = Intent(
        Intent.ACTION_VIEW,
        Uri.parse("cairn://connect?u=${Uri.encode("https://$PC:4182")}&c=K7QM4XRT&h=${certificate.base64Url}&n=DESKTOP-7Q2K"),
    )

    private fun pairing() = runBlocking { PairingStore(app).load() }

    @Test
    fun onlyAfterConnect() {
        open(MainActivity::class.java, link())
        until("what it's about") { shows("DESKTOP-7Q2K") }
        assertEquals("nothing yet", emptyList<String>(), wifi.tried)
        assertFalse(texts().any { "Android asks" in it })
        tap("Connect")
        until("what Android has to allow") { shows("You can change these later in Settings.") }
        assertTrue(pairing()!!.homeOnly)
        tap("Done")
        until("the day") { shows("Book a haircut") }
    }

    @Test
    fun cancelAndABadLink() {
        val activity = open(MainActivity::class.java, link())
        until("what it's about") { shows("Connect") }
        tap("Cancel")
        assertTrue(shows("Type the code instead"))
        activity.newIntent(Intent(Intent.ACTION_VIEW, Uri.parse("cairn://connect?u=https%3A%2F%2Fexample.com%3A1&c=K7QM4XRT&h=${TestCertificate.PC.base64Url}&n=PC")))
        settle()
        assertTrue("as if there was none", shows("Type the code instead"))
        activity.newIntent(link())
        until("a good one") { shows("Connect") }
        back()
        assertTrue(shows("Type the code instead"))
        assertEquals(emptyList<String>(), wifi.tried)
    }

    @Test
    fun whatGoesWrong() {
        open(MainActivity::class.java, link())
        until("what it's about") { shows("Connect") }
        val answers = pc.answer
        pc.answer = { if (it.startsWith("POST")) 401 to """{"error":"invalid_code","message":"-"}""" else answers(it) }
        tap("Connect")
        until("a used code") { shows("That code no longer works. Make a new one on the PC.") }
        wifi.listening.clear()
        tap("Connect")
        until("nothing there") { shows("Can't reach your PC. The phone has to be on the same Wi-Fi.") }
        networks.wifi = homeWifi(vpn = true)
        tap("Connect")
        until("a VPN") { shows("A VPN may be blocking your home network.") }
        tap("Later")
        assertTrue(shows("Connect"))
        tap("Connect")
        until("still") { shows("Try again") }
        wifi.listening[PC] = pc
        pc.answer = answers
        tap("Try again")
        until("connected") { shows("You can change these later in Settings.") }
    }

    /** Before Android 17 there's nothing to ask. */
    @Test
    @Config(sdk = [37])
    fun androidIsAskedFirst() {
        shadowOf(app).denyPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        val activity = open(MainActivity::class.java, link()).get()
        until("what Android asks") { texts().any { "Android asks" in it } }
        tap("Connect")
        val asked = shadowOf(activity).lastRequestedPermission
        assertEquals(listOf(Manifest.permission.ACCESS_LOCAL_NETWORK), asked.requestedPermissions.toList())
        activity.onRequestPermissionsResult(asked.requestCode, asked.requestedPermissions, intArrayOf(PackageManager.PERMISSION_DENIED))
        settle()
        assertTrue(shows("Cairn needs that to find your PC. Allow it in Android's settings."))
        assertEquals(emptyList<String>(), wifi.tried)
        tap("Open settings")
        assertEquals("package:${app.packageName}", shadowOf(activity).nextStartedActivity.dataString)
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        pauseAndResume()
        assertFalse(texts().any { "Android" in it })
        tap("Connect")
        until("connected") { shows("You can change these later in Settings.") }
    }

    @Test
    fun whileConnected() {
        // So nothing on the day asks for a phone setting.
        shadowOf(app.getSystemService(PowerManager::class.java)).setIgnoringBatteryOptimizations(app.packageName, true)
        runBlocking { PairingStore(app).save(Pairing(null, "device", "token", HomeNetwork(setOf("https://$PC:4182"), TestCertificate.PC.hex))) }
        val activity = open(MainActivity::class.java, link())
        until("the day") { shows("Book a haircut") }
        assertFalse("the same PC", texts().any { "already connected" in it })
        val before = pairing()
        activity.newIntent(link(TestCertificate.STRANGER))
        until("another one") { shows("This phone is already connected. Disconnect it first.") }
        assertEquals("nothing changed", before, pairing())
        assertTrue(shows("Book a haircut") && pc.got.none { it.startsWith("POST /api/pair ") })
        tap("Open")
        assertTrue("where that's done", shows("Disconnect this phone") && !shows("Open"))
        back()
        assertTrue("and back to where it was", shows("Book a haircut"))
    }

    /** What it hadn't sent waits for the next connection. */
    @Test
    fun aRemovedPhone() {
        val store = PairingStore(app)
        runBlocking {
            store.save(Pairing(null, "device", "token", HomeNetwork(setOf("https://$PC:4182"), TestCertificate.PC.hex)))
            LocalStore.enqueue(app, TaskEdits.tick("haircut", done = true))
            store.remove("device")
        }
        val activity = open(MainActivity::class.java)
        until("it says so") { shows("This phone was removed. Pair it again to use Cairn here. What it hasn't sent yet is kept until then.") }
        assertTrue(shows("Pair"))
        activity.newIntent(link())
        until("the link") { shows("Connect") }
        tap("Connect")
        until("it's sent") { """PUT /api/tasks/haircut/status {"status":"done"}""" in pc.got }
    }

    private companion object {
        const val PC = "192.168.1.20"
    }
}
