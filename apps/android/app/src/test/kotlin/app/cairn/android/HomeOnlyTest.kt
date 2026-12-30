package app.cairn.android

import android.Manifest
import android.app.Application
import androidx.work.Configuration
import androidx.work.WorkManager
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.Checkins
import app.cairn.android.checkin.SyncResult
import app.cairn.android.data.LocalStore
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.slotKey
import java.security.Security
import java.time.Instant
import kotlin.math.abs
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A phone that was connected with the PC's link: over TLS, to that certificate only, and never away from home. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = Application::class)
class HomeOnlyTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private val sample = Sample(now = Instant.now())
    private val pc = TestServer(TestCertificate.PC)
    private val stranger = TestServer(TestCertificate.STRANGER)
    private val wifi = TestWifi(PC to pc)
    private val networks = TestNetworks(homeWifi())
    private val store get() = PairingStore(app)
    private val link = ConnectLink("https://$PC:4182", "K7QM4XRT", TestCertificate.PC.hex, "PC")

    @Before
    fun atHome() {
        Security.addProvider(FakeKeystore)
        if (!WorkManager.isInitialized()) WorkManager.initialize(app, Configuration.Builder().setExecutor {}.setTaskExecutor {}.build())
        shadowOf(app).grantPermissions(Manifest.permission.ACCESS_LOCAL_NETWORK)
        HomeRoute.start(app)
        HomeRoute.networks = { networks }
        HomeRoute.sockets = wifi
        pc.answer = { if (it.startsWith("POST /api/pair ")) 200 to """{"device_id":"new","token":"new"}""" else sample.answer(it) }
    }

    @After
    fun close() {
        pc.close()
        stranger.close()
        HomeRoute.networks = ::PhoneNetworks
        HomeRoute.sockets = javax.net.SocketFactory.getDefault()
    }

    private fun connect() = runBlocking { CairnApi().connect(link, "My phone").also { store.save(it) } }
    private fun refused() = assertThrows(ApiException::class.java) { connect() }
    private fun sync() = runBlocking { Checkins.sync(app) }
    private fun home() = runBlocking { store.load() }!!.home!!

    /** As after a restart of the app, or once the last look is too old. */
    private fun lookAgain() = HomeRoute.start(app)

    @Test
    fun connectsToThatCertificateOnly() {
        val paired = connect()
        assertEquals(listOf("GET /healthz", """POST /api/pair {"code":"K7QM4XRT","name":"My phone","kind":"phone"}"""), pc.got)
        assertTrue(paired.homeOnly)
        assertEquals("kept as it was", paired, runBlocking { store.load() })
        assertEquals("192.168.1.1 192.168.1.0/24", paired.home?.place)
        assertNull(runBlocking { store.serverUrl() })

        wifi.listening[PC] = stranger
        assertEquals("another certificate is no answer", 0, refused().status)
        assertEquals("it never got the code", emptyList<String>(), stranger.got)
        wifi.listening.clear()
        assertEquals("nothing there", 0, refused().status)
    }

    @Test
    fun aCodeThatsUsed() {
        pc.answer = { if (it.startsWith("POST")) 401 to """{"error":"invalid_code","message":"-"}""" else 200 to "{}" }
        assertEquals("invalid_code", refused().code)
    }

    @Test
    fun nothingLeavesAwayFromHome() {
        connect()
        assertEquals(SyncResult.OK, sync())
        assertEquals(setOf(PC), wifi.tried.toSet())

        wifi.tried.clear()
        for (away in listOf(null, otherWifi())) {
            networks.wifi = away
            networks.mobile = true
            assertEquals(SyncResult.UNREACHABLE, sync())
            assertEquals(0, assertThrows(ApiException::class.java) { runBlocking { CairnApi().me(store.load()!!) } }.status)
        }
        assertEquals(emptyList<String>(), wifi.tried)

        networks.wifi = homeWifi(id = 2)
        assertEquals("back again", SyncResult.OK, sync())
    }

    /** The Wi-Fi is there a moment before the PC is. */
    @Test
    fun looksAgainOnANewNetwork() {
        connect()
        lookAgain()
        wifi.listening.clear()
        assertEquals(SyncResult.UNREACHABLE, sync())
        wifi.listening[PC] = pc
        assertEquals("a miss holds for a while", SyncResult.UNREACHABLE, sync())
        HomeRoute.lookAgain()
        assertEquals(SyncResult.OK, sync())
        wifi.tried.clear()
        HomeRoute.lookAgain()
        assertTrue("an address that answered stays", HomeRoute.inUse)
    }

    /** The server can say that it's on no home network, as with the port turned off. */
    @Test
    fun keepsTheOnlyAddressItHas() {
        connect()
        assertEquals(SyncResult.OK, sync())
        assertEquals(setOf("https://$PC:4182"), home().urls)
    }

    /** Set up on the PC after this phone was connected: it knows from its next sync at home. */
    @Test
    fun learnsTheAddressForElsewhere() {
        var tailscale: String? = null
        val before = pc.answer
        pc.answer = { if ("/api/home-network" in it) 200 to """{"urls":["https://$PC:4182"],"certificate_sha256":"${TestCertificate.PC.hex}","tailscale_url":${tailscale?.let { url -> "\"$url\"" }}}""" else before(it) }
        fun known() = runBlocking { store.load() }!!
        val paired = connect()
        assertEquals(SyncResult.OK, sync())
        assertTrue(known().homeOnly)

        tailscale = "https://pc-name.tailnet.ts.net"
        assertEquals(SyncResult.OK, sync())
        assertEquals(tailscale, known().serverUrl)
        assertEquals("still the same phone", paired.token, known().token)
        assertEquals("home comes first", setOf("https://$PC:4182"), home().urls)
        assertTrue(HomeRoute.inUse)
        assertFalse("there may be a way now", networks.run { wifi = otherWifi(); mobile = true; HomeRoute.outOfReach(app, known()) })

        networks.wifi = homeWifi(id = 2)
        tailscale = "https://new-name.tailnet.ts.net"
        assertEquals(SyncResult.OK, sync())
        assertEquals("renamed there", tailscale, known().serverUrl)
        tailscale = null
        assertEquals(SyncResult.OK, sync())
        assertTrue("turned off", known().homeOnly)
        assertEquals(setOf("https://$PC:4182"), home().urls)

        // An address that was typed isn't the server's to change.
        runBlocking { store.save(paired.copy(serverUrl = "https://typed.example.com")) }
        for (said in listOf("https://pc-name.tailnet.ts.net", null)) {
            runBlocking { store.learnTailscale(said) }
            assertEquals("https://typed.example.com", known().serverUrl)
        }
    }

    @Test
    fun aVpnThatLetsTheWifiThrough() {
        wifi.listening.clear()
        val around = TestWifi(PC to pc)
        networks.wifi = homeWifi(vpn = true, sockets = around)
        connect()
        assertEquals(SyncResult.OK, sync())
        networks.wifi = homeWifi(id = 2, vpn = true, sockets = TestWifi())
        assertEquals("one that doesn't", SyncResult.UNREACHABLE, sync())
        assertTrue(HomeRoute.vpnInTheWay(app))
    }

    @Test
    fun findsThePcAtItsNewAddress() {
        connect()
        wifi.listening.clear()
        wifi.listening["192.168.1.77"] = stranger
        wifi.listening["192.168.1.99"] = pc
        lookAgain()
        networks.wifi = homeWifi(id = 2)
        assertEquals(SyncResult.OK, sync())
        assertTrue("https://192.168.1.99:4182" in home().urls)
        assertEquals("only the certificate was looked at", emptyList<String>(), stranger.got)

        wifi.tried.clear()
        lookAgain()
        assertEquals("without searching", SyncResult.OK, sync())
        // Both at once, and the first to answer may be before the other is even tried.
        assertTrue("192.168.1.99" in wifi.tried)
        assertEquals(emptySet<String>(), wifi.tried.toSet() - setOf(PC, "192.168.1.99"))
    }

    @Test
    fun searchesOnceAndOnlyAtHome() {
        connect()
        wifi.listening.clear()
        fun searched(on: Wifi): Boolean {
            wifi.tried.clear()
            networks.wifi = on
            lookAgain()
            assertEquals(SyncResult.UNREACHABLE, sync())
            return wifi.tried.size > 100
        }
        assertFalse("not on another network", searched(otherWifi()))
        assertTrue(searched(homeWifi(id = 2)))
        assertEquals("every other address, and the known one twice", 253 + 1, wifi.tried.size)
        assertFalse("once per connection", searched(homeWifi(id = 2)))
        assertFalse("and once an hour", searched(homeWifi(id = 3)))
        runBlocking { store.saveSearched(store.searched()!!.let { it.copy(at = it.at - Searched.APART_MS) }) }
        assertFalse("an hour later on the same connection", searched(homeWifi(id = 2)))
        assertTrue("on the next one", searched(homeWifi(id = 3)))

        // The person says that this is the place: a new router.
        wifi.listening["10.20.0.9"] = pc
        networks.wifi = otherWifi()
        HomeRoute.ask()
        assertEquals(SyncResult.OK, sync())
        assertEquals("10.20.0.1 10.20.0.0/16", home().place)
        lookAgain()
        assertEquals("home from now on", SyncResult.OK, sync())
    }

    @Test
    fun theAddressesAround() {
        val all = HomeSearch.around("192.168.1.50", 24)
        assertEquals(listOf("192.168.1.49", "192.168.1.51", "192.168.1.48"), all.take(3))
        assertEquals(253, all.toSet().size)
        assertTrue("192.168.1.1" in all && "192.168.1.254" in all && "192.168.1.50" !in all)
        assertFalse("192.168.1.0" in all || "192.168.1.255" in all)
        val large = HomeSearch.around("10.0.0.250", 8)
        assertEquals(254, large.size)
        assertTrue("both sides, past the last number", "10.0.1.10" in large && "10.0.0.200" in large)
        assertTrue(large.all { abs(it.asNumber() - "10.0.0.250".asNumber()) <= 127 })
        assertEquals(listOf("192.168.1.1"), HomeSearch.around("192.168.1.2", 30))
        assertEquals("not a home's", emptyList<String>(), HomeSearch.around("8.8.8.8", 24) + HomeSearch.around("192.168.1.2", 32) + HomeSearch.around("10.0.0.1", 0))
    }

    @Test
    fun asksAFewAtATimeUntilOneIsIt() = runBlocking {
        var now = 0
        var most = 0
        val asked = mutableListOf<String>()
        val found = HomeSearch.first((1..254).map { "$it" }) {
            asked += it
            most = maxOf(most, ++now)
            delay(10)
            now--
            it == "40"
        }
        assertEquals("40", found)
        assertEquals(32, most)
        assertTrue("$asked", asked.size <= 72)
        assertNull(HomeSearch.first(listOf("1", "2")) { false })
    }

    /** A check-in that's due now: it waits two minutes for the server, but not where there's none. */
    @Test
    fun aCheckinWhenAway() {
        val due = sample.slot(Slot.AFTERNOON, 0).copy(at = Instant.now().minusSeconds(60).toString())
        val pairing = connect()
        fun phase(): SlotPhase? = runBlocking {
            LocalStore.saveSchedule(app, sample.schedule.copy(slots = listOf(due)))
            LocalStore.updateState(app) { it.copy(slots = emptyMap()) }
            Checkins.runDue(app)
            LocalStore.state(app).slots[slotKey(due.slot.value, due.logicalDate)]?.phase
        }
        wifi.listening.clear()
        assertEquals("at home the PC may be waking up", SlotPhase.HELD_ELSEWHERE, phase())
        networks.wifi = otherWifi()
        assertEquals(SlotPhase.SHOWN, phase())

        val tailscale = TestServer().also { it.close() }
        runBlocking { store.save(pairing.copy(serverUrl = tailscale.address)) }
        assertEquals("another way there may work", SlotPhase.HELD_ELSEWHERE, phase())
        networks.wifi = null
        assertEquals("no network at all", SlotPhase.SHOWN, phase())
    }

    @Test
    fun removedItSaysSoWithoutAnAddress() {
        connect()
        pc.token = "another"
        assertEquals(SyncResult.NOT_PAIRED, sync())
        assertTrue(runBlocking { store.wasPaired() })
        connect()
        assertEquals("connected again", SyncResult.OK, sync().also { pc.token = null }.let { SyncResult.OK })
        runBlocking { SignOut.unpair(app) }
        assertFalse(runBlocking { store.wasPaired() })
    }

    private companion object {
        const val PC = "192.168.1.20"
    }
}
