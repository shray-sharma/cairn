package app.cairn.android

import android.app.AlarmManager
import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import app.cairn.android.api.model.DeviceKind
import app.cairn.android.api.model.DevicesResponse
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.checkin.Notifications
import app.cairn.android.data.LocalStore
import app.cairn.android.settings.ServerAnswer
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.Shadows.shadowOf

/** The whole app with a server that answers: pairing it, being removed on another device, and disconnecting it. */
class PairingTest : OfflineTest() {
    private val server = TestServer()
    private var devices = sample.devices
    /** A Google Calendar is connected. */
    private var calendar = true

    @After
    fun stopServer() = server.close()

    /** Lets in this token, and gives the next one for the code. */
    private fun letIn(token: String?) {
        server.token = token
        server.answer = { request ->
            when {
                request.startsWith("POST /api/pair ") -> {
                    server.token = "new"
                    200 to """{"device_id":"new","token":"new"}"""
                }
                request == "GET /api/server" -> {
                    val info = sample.server.info.run { copy(extras = extras.copy(calendar = calendar)) }
                    200 to CairnJson.encodeToString(ServerInfo.serializer(), info)
                }
                request == "GET /api/calendar" && !calendar -> 200 to """{"configured":true,"connected":false,"needs_reauth":false,"sign_in_problem":"cancelled","last_synced_at":null,"calendars":[]}"""
                request == "GET /api/devices" -> 200 to CairnJson.encodeToString(DevicesResponse.serializer(), DevicesResponse(devices))
                request.startsWith("DELETE /api/devices/") -> {
                    devices = devices.filter { it.id != request.substringAfterLast('/') }
                    200 to """{"deleted":true}"""
                }
                request == "POST /api/pairing-codes" -> 200 to """{"code":"K7QM-4XRT","expires_at":"2100-01-01T00:00:00.000Z"}"""
                else -> sample.answer(request)
            }
        }
    }

    private fun paired() = runBlocking {
        letIn("token")
        PairingStore(app).save(Pairing(server.address, "device", "token"))
        open(MainActivity::class.java)
        until("the day") { shows("Book a haircut") }
    }

    /** Its events show at the next sync, and go when it's disconnected. */
    @Test
    fun aCalendarConnectedOnThePc() {
        calendar = false
        paired()
        assertTrue(shows("1 of 3 picks done") && !shows("Dentist"))
        tap("Settings")
        until("the list") { shows("Not connected") }
        tap("Calendar")
        until("where to do it") { shows("Connect it on DESKTOP-7Q2K.") }
        back()
        back()

        calendar = true
        pauseAndResume()
        until("its events") { shows("Dentist") && shows("2 events · 1 of 3 picks done") }
        calendar = false
        pauseAndResume()
        until("none of them") { !shows("Dentist") }
    }

    private fun typeCode() {
        type("Pairing code", "K7QM-4XRT")
        tap("Pair")
    }

    private fun token() = runBlocking { PairingStore(app).load()?.token }

    @Test
    fun aNewPhone() {
        letIn("nobody's")
        runBlocking { PairingStore(app).clear() }
        open(MainActivity::class.java)
        until("the way in") { shows("Type the code instead") }
        tap("Type the code instead")
        assertFalse(texts().any { "removed" in it })
        type("Server", server.address)
        typeCode()
        until("what Android has to allow") { shows("You can change these later in Settings.") }
        assertEquals("new", token())

        // Android closed Cairn while it was in the phone's settings.
        reopen()
        until("the same again") { shows("You can change these later in Settings.") }
        tap("Done")
        until("the day") { shows("Book a haircut") }
        reopen()
        until("the day at once") { shows("Book a haircut") }
    }

    /** Android's installer offers Open, but the code is on the page in the browser. */
    @Test
    fun justInstalledFromThePage() {
        letIn("nobody's")
        runBlocking { PairingStore(app).clear() }
        val packages = shadowOf(app.packageManager)
        val web = ComponentName("org.example.browser", "Links")
        packages.addActivityIfNotPresent(web)
        packages.addIntentFilterForActivity(
            web,
            IntentFilter(Intent.ACTION_VIEW).apply {
                addCategory(Intent.CATEGORY_BROWSABLE)
                addCategory(Intent.CATEGORY_DEFAULT)
                addDataScheme("http")
            },
        )
        val front = ComponentName("org.example.browser", "Browser")
        packages.addActivityIfNotPresent(front)
        packages.addIntentFilterForActivity(front, IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        val own = packages.getInternalMutablePackageInfo(app.packageName)

        own.firstInstallTime = System.currentTimeMillis() - 9 * 60_000
        val activity = open(MainActivity::class.java).get()
        until("the way back") { shows("Open the browser") }
        tap("Open the browser")
        val opened = shadowOf(activity).nextStartedActivity
        assertEquals(front, opened.component)
        assertEquals("as it was left", null, opened.data)

        own.firstInstallTime = System.currentTimeMillis() - 11 * 60_000
        reopen()
        until("the way in, with a new code") { shows("No PC with Cairn yet?") }
    }

    /** A new server has nothing set up, and that's known before the first screen. */
    @Test
    fun aNewPhoneOnANewServer() {
        letIn("nobody's")
        val answers = server.answer
        val bare = sample.server.info.copy(extras = sample.noExtras)
        server.answer = { if (it == "GET /api/server") 200 to CairnJson.encodeToString(ServerInfo.serializer(), bare) else answers(it) }
        runBlocking { PairingStore(app).clear() }
        shadowOf(AppWidgetManager.getInstance(app)).setRequestPinAppWidgetSupported(true)
        open(MainActivity::class.java)
        until("the way in") { shows("Type the code instead") }
        tap("Type the code instead")
        type("Server", server.address)
        typeCode()
        until("what Android has to allow") { shows("Picks, the backlog and basics.") }
        assertFalse(shows("Agenda"))
        tap("Done")
        until("the day") { shows("Book a haircut") }
        assertTrue(shows("Journal") && !shows("Dentist"))
        tap("Calendar")
        tap("Add")
        until("a task for that day") { shows("Title") }
        assertTrue(isOn("✓ Today"))
        assertFalse(shows("Event"))
    }

    /** What was changed here meanwhile goes to the server once the phone is paired again. */
    @Test
    fun removedOnAnotherDevice() {
        paired()
        Notifications.createChannels(app)
        Notifications.showCheckin(app, afternoon)
        val answers = server.answer
        server.answer = { if ("/status" in it) 503 to "{}" else answers(it) }
        tap("Book a haircut")
        until("it waits") { queue().size == 1 }
        tap("Settings")

        letIn("another")
        pauseAndResume()
        until("it says so") { shows("This phone was removed. Pair it again to use Cairn here. What it hasn't sent yet is kept until then.") }
        assertEquals(null, token())
        assertEquals("nothing of the server's is left", null to null, runBlocking { LocalStore.today(app) to LocalStore.schedule(app) })
        assertTrue("no notification", shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.isEmpty())
        assertTrue("no alarm", shadowOf(app.getSystemService(AlarmManager::class.java)).scheduledAlarms.isEmpty())

        server.got.clear()
        assertTrue("where it was", shows(server.address))
        typeCode()
        until("what Android has to allow") { shows("Done") }
        tap("Done")
        until("Today, not Settings") { shows("Book a haircut") }
        assertTrue(server.got.toString(), """PUT /api/tasks/haircut/status {"status":"done","done_on":"${sample.date}"}""" in server.got)
        assertTrue(queue().isEmpty())
    }

    @Test
    fun disconnectedByHand() {
        paired()
        tap("Settings")
        tap("Server")
        tap("Disconnect this phone")
        tap("Yes")
        until("the way in") { shows("Type the code instead") }
        tap("Type the code instead")
        assertFalse("by its own doing", texts().any { "removed" in it } || shows(server.address))
        until("the server knows") { "DELETE /api/devices/device" in server.got }
        assertEquals(null, token())
    }

    @Test
    fun whatTheServerIs() {
        paired()
        val answers = server.answer
        fun kept() = runBlocking { LocalStore.server(app) }
        tap("Settings")
        tap("Server")
        until("it's fetched") { shows("DESKTOP-7Q2K") }
        until("and kept") { kept() == ServerAnswer(sample.server) }

        var failed = 0
        server.answer = {
            if ("/api/server" in it) {
                failed++
                500 to "{}"
            } else {
                answers(it)
            }
        }
        back()
        tap("Server")
        until("the rest of it answers") { failed > 0 && shows("Connected") }
        assertTrue("what was known stays", shows("DESKTOP-7Q2K") && shows("What leaves your server"))

        server.answer = { if ("/api/server" in it) 404 to "{}" else answers(it) }
        back()
        tap("Server")
        until("one without the routes") { shows("Your server") && !shows("What leaves your server") }
        until("and kept too") { kept() == ServerAnswer(null) }
        tap("Details")
        assertTrue(shows(server.address) && !shows("Version"))
    }

    /** Opening its page asks the server again, and so does Try again. Coming back from a page behind it doesn't. */
    @Test
    fun theServersPageChecksByItself() {
        paired()
        tap("Settings")
        until("a first sync") { texts().any { it.startsWith("Connected · backed up ") } }
        fun asked() = server.got.count { it == "GET /api/devices/me" }
        val before = asked()
        tap("Server")
        until("it's asked") { asked() > before && shows("Connected") }

        val answers = server.answer
        server.answer = { 503 to "{}" }
        back()
        tap("Server")
        until("not there") { shows("Not connected") && canTap("Try again") }
        server.answer = answers
        tap("Try again")
        until("there again") { shows("Connected") && !shows("Try again") }

        val after = asked()
        tap("Details")
        back()
        repeat(5) { settle() }
        assertTrue("still on its page", shows("Disconnect this phone"))
        assertEquals(after, asked())
    }

    @Test
    fun theOtherDevices() {
        paired()
        tap("Settings")
        until("how many") { shows("3 devices") }
        tap("Devices")
        tap("Remove")
        tap("Yes")
        assertFalse("at once", shows("PC"))
        until("it's sent") { "DELETE /api/devices/pc" in server.got }

        tap("Add a device")
        until("the code") { shows("K7QM-4XRT") }
        devices = listOf(sample.device("desk", "Desk", DeviceKind.DESKTOP, seen = 0)) + devices
        until("the new one, by itself") { shows("Desk") }
        assertTrue("its code is used", shows("Add a device") && !shows("K7QM-4XRT"))

        tap("Add a device")
        until("another code") { shows("K7QM-4XRT") }
        back()
        tap("Devices")
        assertFalse("not after leaving", shows("K7QM-4XRT"))

        // Out of reach: it stays, and it says why.
        val answers = server.answer
        server.answer = { if (it.startsWith("DELETE")) 500 to "{}" else answers(it) }
        tap("Remove")
        tap("Yes")
        until("back again") { shows("Couldn't remove it") && shows("Desk") }
    }
}
