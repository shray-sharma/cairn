package app.cairn.android

import androidx.lifecycle.ViewModelProvider
import androidx.work.Configuration
import androidx.work.WorkManager
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.Checkins
import app.cairn.android.data.LocalStore
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import app.cairn.android.journal.JournalQueue
import app.cairn.android.today.DaySource
import app.cairn.android.ui.ScreenTest
import java.io.InputStream
import java.io.OutputStream
import java.net.ServerSocket
import java.security.Key
import java.security.KeyStore
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.time.Instant
import java.util.Collections
import java.util.Date
import java.util.Enumeration
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.withTimeout
import org.junit.After
import org.junit.Before
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/**
 * The app away from its server: what's saved on the phone, and what it queues to send. It takes no
 * pictures, and most of a test's time goes to drawing, so it draws a quarter of the pixels.
 */
@Config(qualifiers = "w360dp-h780dp-mdpi")
abstract class OfflineTest : ScreenTest() {
    protected val app get() = RuntimeEnvironment.getApplication()
    protected val sample = Sample(now = Instant.now())
    protected val afternoon = sample.slot(Slot.AFTERNOON, -60)

    /** Hangs up on everyone. Windows takes two seconds to say that nothing listens on a port. */
    private val server = ServerSocket(0).also { socket ->
        thread(isDaemon = true) { runCatching { while (true) socket.accept().close() } }
    }
    protected val address = "http://127.0.0.1:${server.localPort}"

    /** The locks that a sync holds, which all tests share. */
    private val locks = listOf(Checkins, HomeRoute, JournalQueue).map { owner ->
        owner.javaClass.declaredFields.single { it.type == Mutex::class.java }.run {
            isAccessible = true
            get(owner) as Mutex
        }
    }

    /** One that's cut off when its test ends never lets go of them, and holds up every test after it. */
    @After
    fun hangUp() {
        server.close()
        until("no sync is under way") { locks.none { it.isLocked } }
        // The same goes for a change to the pairing that still waits for the main thread. They're made in turn.
        val last = CoroutineScope(Dispatchers.IO).launch { PairingStore(app).clear() }
        until("the pairing is written") { last.isCompleted }
    }

    @Before
    fun pair() {
        Security.addProvider(FakeKeystore)
        // Android keeps one factory for the process, holding the first test's app and its files.
        val factory = ViewModelProvider.AndroidViewModelFactory::class.java
        factory.declaredFields.filter { it.type == factory }.forEach {
            it.isAccessible = true
            it.set(null, null)
        }
        // Changes stay in the queue, where the tests look at them.
        if (!WorkManager.isInitialized()) WorkManager.initialize(app, Configuration.Builder().setExecutor {}.setTaskExecutor {}.build())
        runBlocking { withTimeout(20_000) { PairingStore(app).save(Pairing(address, "device", "token")) } }
    }

    protected fun saved(source: DaySource, vararg shown: ScheduleSlot) = runBlocking {
        LocalStore.saveSchedule(app, source.schedule)
        LocalStore.saveToday(app, source.today!!)
        LocalStore.saveDays(app, source.days!!)
        LocalStore.saveCalendars(app, CalendarStatus(true, true, false, null, source.calendars))
        LocalStore.updateState(app) {
            it.copy(slots = shown.associate { slot -> slotKey(slot.slot.value, slot.logicalDate) to SlotState(SlotPhase.SHOWN) })
        }
    }

    /** Reading and writing happens on other threads, so this waits for it. */
    protected fun until(what: String, met: () -> Boolean) {
        val end = System.nanoTime() + 20_000_000_000
        while (!met()) {
            check(System.nanoTime() < end) { "Never: $what. On screen: ${texts()}. Queue: ${queue()}" }
            Thread.sleep(20)
            settle()
        }
    }

    protected fun queue() = runBlocking { LocalStore.queue(app) }

    /** The queued changes, without the parts that differ on every run. */
    protected fun sent() = queue().map { op ->
        op.kind + " " + (op.taskId ?: op.basicId ?: "") + op.body.replace(Regex("""("(answer_id|responded_at|at)":"[^"]*",?)"""), "").replace(",}", "}")
    }
}

/** The Android Keystore isn't there without a phone: one key, kept in memory. */
internal object FakeKeystore : Provider("AndroidKeyStore", 1.0, "test") {
    private fun readResolve(): Any = FakeKeystore
    var key: SecretKey? = null

    init {
        put("KeyStore.AndroidKeyStore", Store::class.java.name)
        put("KeyGenerator.AES", Generator::class.java.name)
    }

    class Generator : KeyGeneratorSpi() {
        override fun engineInit(random: SecureRandom?) = Unit
        override fun engineInit(params: AlgorithmParameterSpec?, random: SecureRandom?) = Unit
        override fun engineInit(keysize: Int, random: SecureRandom?) = Unit
        override fun engineGenerateKey(): SecretKey = SecretKeySpec(ByteArray(32) { 7 }, "AES").also { key = it }
    }

    class Store : KeyStoreSpi() {
        override fun engineGetKey(alias: String?, password: CharArray?): Key? = key
        override fun engineGetCertificateChain(alias: String?): Array<Certificate>? = null
        override fun engineGetCertificate(alias: String?): Certificate? = null
        override fun engineGetCreationDate(alias: String?): Date? = null
        override fun engineSetKeyEntry(alias: String?, key: Key?, password: CharArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetKeyEntry(alias: String?, key: ByteArray?, chain: Array<out Certificate>?) = Unit
        override fun engineSetCertificateEntry(alias: String?, cert: Certificate?) = Unit
        override fun engineDeleteEntry(alias: String?) = Unit
        override fun engineAliases(): Enumeration<String> = Collections.emptyEnumeration()
        override fun engineContainsAlias(alias: String?) = key != null
        override fun engineSize() = 0
        override fun engineIsKeyEntry(alias: String?) = key != null
        override fun engineIsCertificateEntry(alias: String?) = false
        override fun engineGetCertificateAlias(cert: Certificate?): String? = null
        override fun engineStore(stream: OutputStream?, password: CharArray?) = Unit
        override fun engineLoad(stream: InputStream?, password: CharArray?) = Unit
        override fun engineLoad(param: KeyStore.LoadStoreParameter?) = Unit
    }
}
