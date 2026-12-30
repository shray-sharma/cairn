package app.cairn.android

import android.app.Application
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageInstaller
import android.content.pm.Signature
import android.content.pm.SigningInfo
import app.cairn.android.api.model.PhoneApp
import app.cairn.android.data.LocalState
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadow.api.Shadow
import org.robolectric.shadows.ShadowSigningInfo

/** From the server's newer version to an installed one, as far as that goes without a phone. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = Application::class)
class UpdaterTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private val server = TestServer()
    private val scope = CoroutineScope(Dispatchers.Default)
    private val apk = "x".repeat(200_000)
    private val offered = PhoneApp(versionCode = 1010000, version = "1.1.0", propertySize = apk.length)
    private val installed = mutableListOf<String>()
    private var result = Installer.Result.DONE
    private val updater = Updater(app, scope, CairnApi()) { Pairing(server.address, "device", "token") }

    @Before
    fun aServerWithTheApp() {
        HomeRoute.start(app)
        server.answer = { if (it == "GET /api/phone-app") 200 to apk else 404 to "{}" }
        own().versionName = "1.0.0"
        own().longVersionCode = 1000000
        own().signingInfo = signed("aa")
        offers(app.packageName, 1010000, "aa")
        Updater.installer = { Installer { file -> result.also { installed += file.readText() } } }
    }

    @After
    fun close() {
        server.close()
        scope.cancel()
        Updater.installer = ::PhoneInstaller
    }

    private fun own() = shadowOf(app.packageManager).getInternalMutablePackageInfo(app.packageName)

    private fun signed(by: String): SigningInfo = SigningInfo().also { Shadow.extract<ShadowSigningInfo>(it).setSignatures(arrayOf(Signature(by))) }

    /** What Android reads in the file. */
    private fun offers(name: String, version: Long, signer: String) = shadowOf(app.packageManager).setPackageArchiveInfo(
        Updater.file(app).path,
        PackageInfo().apply {
            packageName = name
            longVersionCode = version
            signingInfo = signed(signer)
        },
    )

    private fun wait(met: () -> Boolean) {
        val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (!met()) {
            check(System.nanoTime() < end) { "Never. It's ${updater.state}" }
            Thread.sleep(5)
        }
    }

    private fun update(): Updating {
        updater.start(offered)
        wait { (updater.state == Updating.Idle || updater.state is Updating.Failed) && !Updater.file(app).exists() }
        return updater.state
    }

    @Test
    fun aNewerVersion() {
        assertEquals(Updating.Idle, update())
        assertEquals(listOf(apk), installed)
        assertEquals(listOf("GET /api/phone-app"), server.got)
        assertFalse("nothing is left", Updater.file(app).exists())
    }

    @Test
    fun onlyThisAppFromWhoeverMadeIt() {
        val refused = Updating.Failed("Couldn't install it")
        offers("com.example.other", 1010000, "aa")
        assertEquals(refused, update())
        offers(app.packageName, 1010000, "bb")
        assertEquals("another signature", refused, update())
        offers(app.packageName, 1020000, "aa")
        assertEquals("not the version it said", refused, update())
        own().longVersionCode = 1010000
        offers(app.packageName, 1010000, "aa")
        assertEquals("not newer", refused, update())
        assertEquals(emptyList<String>(), installed)
    }

    @Test
    fun aDownloadThatIsntWhole() {
        val failed = Updating.Failed("Couldn't download it. Try again on your home Wi-Fi.")
        for (body in listOf(apk.drop(1), apk + "x", "")) {
            server.answer = { 200 to body }
            assertEquals(failed, update())
        }
        server.answer = { 404 to "{}" }
        assertEquals(failed, update())
        server.close()
        assertEquals(failed, update())
        assertEquals(emptyList<String>(), installed)
    }

    @Test
    fun whatAndroidSays() {
        result = Installer.Result.DECLINED
        assertEquals("the person said no", Updating.Idle, update())
        result = Installer.Result.FAILED
        assertEquals(Updating.Failed("Couldn't install it"), update())
        org.robolectric.shadows.ShadowBuild.setManufacturer("samsung")
        assertEquals(Updating.Failed("Couldn't install it. If Auto Blocker is on, turn it off.", blocked = true), update())
        assertFalse(Updater.file(app).exists())
    }

    /** Android's installer: a session with the file, its question for the person, and the answer. */
    @Test
    fun throughAndroidsInstaller() {
        Updater.installer = ::PhoneInstaller
        updater.start(offered)
        wait { InstallReceiver.waiting.isNotEmpty() }
        val id = InstallReceiver.waiting.keys.single()
        val session = app.packageManager.packageInstaller.getSessionInfo(id)!!
        assertEquals(app.packageName, session.appPackageName)
        fun says(status: Int, more: Intent.() -> Unit = {}) = InstallReceiver().onReceive(
            app,
            Intent().putExtra(PackageInstaller.EXTRA_SESSION_ID, id).putExtra(PackageInstaller.EXTRA_STATUS, status).apply(more),
        )
        says(PackageInstaller.STATUS_PENDING_USER_ACTION) { putExtra(Intent.EXTRA_INTENT, Intent("ask")) }
        assertEquals("ask", InstallReceiver.question.value?.action)
        assertEquals(Updating.Installing, updater.state)
        says(PackageInstaller.STATUS_FAILURE_ABORTED)
        wait { updater.state == Updating.Idle && !Updater.file(app).exists() }
        assertNull(InstallReceiver.question.value)
    }

    @Test
    fun laterIsAWeekForThatVersion() {
        val day = 24 * 3600_000L
        val put = LocalState(laterVersion = 1010000, laterAt = 1000)
        fun version(offered: PhoneApp?, state: LocalState = LocalState(), now: Long = 2000) = AppVersion.of(app, offered, state, now)
        assertEquals(AppVersion("1.0.0", offered, later = false), version(offered))
        assertNull(version(null).newer)
        assertNull("the same", version(offered.copy(versionCode = 1000000)).newer)
        assertNull("older", version(offered.copy(versionCode = 999999)).newer)
        assertTrue(version(offered, put, 1000 + 7 * day - 1).later)
        assertFalse("a week later", version(offered, put, 1000 + 7 * day).later)
        assertFalse("the next version", version(offered.copy(versionCode = 1020000), put).later)
    }

    @Test
    fun oneThatWasLeftBehind() {
        val file: File = Updater.file(app)
        file.parentFile!!.mkdirs()
        file.writeText("x")
        Updater.clear(app)
        assertFalse(file.exists())
    }
}
