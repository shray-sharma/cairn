package app.cairn.android

import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.impl.WorkManagerImpl
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.data.LocalStore
import app.cairn.android.journal.JournalQueue
import app.cairn.android.journal.JournalUploadWorker
import java.time.Instant
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities

/** The open app as its server comes into reach again. No worker runs here: what goes up is the app's doing. */
class NewNetworkTest : OfflineTest() {
    private val pc = TestServer()
    private val networks = TestNetworks()

    /** Whether the PC is reached. */
    @Volatile
    private var there = false

    /** When each sync asked, in the phone's time. */
    private val syncs = CopyOnWriteArrayList<Long>()

    @Before
    fun away() {
        HomeRoute.networks = { networks }
        pc.answer = { request ->
            if ("/api/schedule" in request) syncs += SystemClock.uptimeMillis()
            when {
                !there -> 503 to "{}"
                request.startsWith("POST /api/journal/typed") -> 200 to CairnJson.encodeToString(JournalEntry.serializer(), written())
                else -> sample.answer(request)
            }
        }
        runBlocking { PairingStore(app).save(Pairing(pc.address, "device", "token")) }
        saved(sample.source)
    }

    @After
    fun usual() {
        HomeRoute.networks = ::PhoneNetworks
        pc.close()
    }

    private fun written() = JournalQueue.pending.value.first().let { typed(it.id, sample.date, it.recordedAt, it.text!!) }
    private fun uploads() = pc.got.count { it.startsWith("POST /api/journal/typed") }

    private fun pass(seconds: Int) {
        val end = SystemClock.uptimeMillis() + seconds * 1000
        while (SystemClock.uptimeMillis() < end) {
            settle()
            Thread.sleep(5)
        }
    }

    private fun openAway() {
        open(MainActivity::class.java)
        until("the first sync has failed") { syncs.size == 1 && texts().any { it.startsWith("Can't reach Cairn") } }
    }

    @Test
    fun anEntryGoesUpWithTheSyncThatGetsThrough() {
        JournalQueue.add(app, "Saw a heron.", Instant.now().toEpochMilli())
        openAway()
        assertEquals("not while it can't be reached", 0, uploads())
        // Nothing says that a network is there: the next one is the minute's.
        there = true
        until("it's up") { JournalQueue.read(app).isEmpty() }
        assertEquals(2 to 1, syncs.size to uploads())
        assertEquals("Saw a heron.", runBlocking { LocalStore.journal(app) }?.entries?.first()?.text)
    }

    @Test
    fun aNewNetworkDoesntWaitForTheMinute() {
        openAway()
        pass(12)
        assertEquals("away, with nothing new", 1, syncs.size)

        // There, but not through to the PC yet. Each wait is counted from the end of the try before.
        fun waits(n: Int) = syncs.zipWithNext { a, b -> b - a }.takeLast(n)
        fun assertWaits(vararg seconds: Int) = waits(seconds.size).zip(seconds.toList()) { was, atLeast -> assertTrue("${waits(seconds.size)}", was in atLeast * 1000L..atLeast * 1000L + 20_000) }
        val from = SystemClock.uptimeMillis()
        networks.come()
        until("at once") { syncs.size == 2 }
        assertTrue("${syncs.last() - from}", syncs.last() - from < 1500)
        until("and again") { syncs.size == 3 }
        assertWaits(2)
        there = true
        until("and again, which gets through") { syncs.size == 4 && texts().none { it.startsWith("Can't reach Cairn") } }
        pass(20)
        assertEquals("then it's done", 4, syncs.size)
        assertWaits(2, 5)

        // One that never does: four tries, then every minute.
        there = false
        networks.come()
        until("the minute's") { syncs.size == 9 }
        assertWaits(2, 5, 10, 60)
    }

    @Test
    fun notWhileItsLeft() {
        openAway()
        leave()
        networks.come()
        pass(5)
        assertEquals(1, syncs.size)
        comeBack()
        until("once it's back") { syncs.size == 2 }
        pass(12)
        assertEquals("that's no new network", 2, syncs.size)
    }

    /** What the phone itself says about its networks. */
    @Test
    fun whatCountsAsNew() {
        val manager = app.getSystemService(ConnectivityManager::class.java)
        fun over(vararg transports: Int) = ShadowNetworkCapabilities.newInstance().also { has -> transports.forEach { shadowOf(has).addTransportType(it) } }
        val (wifi, mobile, vpn) = listOf(NetworkCapabilities.TRANSPORT_WIFI, NetworkCapabilities.TRANSPORT_CELLULAR, NetworkCapabilities.TRANSPORT_VPN)
        val home: Network = manager.activeNetwork!!
        shadowOf(manager).setNetworkCapabilities(home, over(wifi))
        val before = shadowOf(manager).networkCallbacks.toSet()

        var said = 0
        val scope = CoroutineScope(Dispatchers.Unconfined)
        scope.launch { PhoneNetworks(app).changes().collect { said++ } }
        val callback = (shadowOf(manager).networkCallbacks - before).single()
        fun says(network: Network, has: NetworkCapabilities): Boolean {
            val was = said
            callback.onCapabilitiesChanged(network, has)
            return said > was
        }
        assertFalse("the one it has", says(home, over(wifi)))
        callback.onLost(home)
        assertTrue("the same one, back again", says(home, over(wifi)))
        val other = ShadowNetwork.newInstance(77)
        assertTrue(says(other, over(mobile)))
        assertFalse("only its signal", says(other, over(mobile)))
        val tailscale = ShadowNetwork.newInstance(78)
        assertTrue(says(tailscale, over(vpn, wifi)))
        assertFalse("airplane mode under a VPN", says(tailscale, over(vpn)))
        assertTrue("and off again", says(tailscale, over(vpn, wifi)))
        scope.cancel()
        assertEquals(before, shadowOf(manager).networkCallbacks.toSet())
    }

    /** With a WorkManager that keeps what it's given, and runs none of it. */
    @Test
    fun oneWorkerIsEnough() {
        val others = WorkManager.getInstance(app)
        val thread = Executors.newSingleThreadExecutor()
        WorkManagerImpl.setDelegate(null)
        try {
            val manager = WorkManagerImpl(app, Configuration.Builder().setExecutor {}.setTaskExecutor(thread).build())
            WorkManagerImpl.setDelegate(manager)
            fun waiting() = manager.getWorkInfosForUniqueWork("journal-upload").get().map { it.state }
            repeat(3) { JournalUploadWorker.ensure(app) }
            assertEquals(listOf(WorkInfo.State.ENQUEUED), waiting())
            JournalUploadWorker.kick(app)
            assertEquals("a new entry's comes after it", setOf(WorkInfo.State.ENQUEUED, WorkInfo.State.BLOCKED), waiting().toSet())
            JournalUploadWorker.ensure(app)
            assertEquals(2, waiting().size)
        } finally {
            WorkManagerImpl.setDelegate(others as WorkManagerImpl)
            thread.shutdown()
        }
    }
}
