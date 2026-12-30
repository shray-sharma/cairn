package app.cairn.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.AppVersion
import app.cairn.android.BatteryTip
import app.cairn.android.CairnJson
import app.cairn.android.Connection
import app.cairn.android.Home
import app.cairn.android.HomeNetwork
import app.cairn.android.OnWifi
import app.cairn.android.Pairing
import app.cairn.android.PhoneState
import app.cairn.android.Sample
import app.cairn.android.Updating
import app.cairn.android.api.model.Backups
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.DeviceKind
import app.cairn.android.api.model.ExtraDownload.Problem
import app.cairn.android.api.model.ExtraDownload.State
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.PairingCode
import app.cairn.android.api.model.PhoneApp
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.api.model.SettingsDayBoundaryNext
import app.cairn.android.api.model.Slot
import app.cairn.android.data.LocalState
import app.cairn.android.settings.NotSaved
import app.cairn.android.settings.ServerAnswer
import app.cairn.android.settings.ServerFacts
import app.cairn.android.settings.SettingsPage
import app.cairn.android.settings.SettingsView
import app.cairn.android.settings.TimeZones
import app.cairn.android.settings.Downloads
import app.cairn.android.settings.ExtraOnPc
import app.cairn.android.settings.inOrder
import app.cairn.android.settings.turn
import app.cairn.android.settings.with
import app.cairn.android.widget.HomeWidget
import java.time.Instant
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The pages behind the gear. Each change is written down as it's sent. */
class SettingsScreenTest : ScreenTest() {
    private val sample = Sample()
    private val did = mutableListOf<String>()
    private var page by mutableStateOf(SettingsPage.LIST)
    private val meds = Basic("Take meds", false, 4, "meds")
    private var view by mutableStateOf(
        SettingsView(
            day = sample.settings,
            basics = sample.schedule.basics + meds,
            calendars = CalendarStatus(configured = true, connected = true, needsReauth = false, lastSyncedAt = null, calendars = sample.calendars),
            devices = sample.devices,
            server = ServerAnswer(sample.server),
            zones = TimeZones.all(sample.now),
        ),
    )
    private var home by mutableStateOf(
        Home(
            Pairing("https://pc.example.ts.net", "device", "t", HomeNetwork(setOf("https://192.168.1.20:8443"), "c")),
            connection = Connection.Ok("Phone", atHome = true),
            source = sample.source,
            phone = PhoneState(usage = false, homeWifi = true, widgets = setOf(HomeWidget.TODAY), batteryTip = BatteryTip.SAMSUNG),
            app = AppVersion("1.0.0"),
        ),
    )

    private fun <T> json(serializer: kotlinx.serialization.KSerializer<T>, value: T) = CairnJson.encodeToString(serializer, value)

    private val actions = SettingsActions(
        onGo = { page = it },
        onBack = { page = page.up ?: SettingsPage.LIST.also { did += "closed" } },
        onChange = {
            did += json(SettingsChanges.serializer(), it)
            view = view.copy(day = view.day?.with(it))
        },
        onAddBasic = { did += "new $it" },
        onChangeBasic = { id, changes ->
            did += "$id ${json(BasicChanges.serializer(), changes)}"
            view = view.copy(basics = view.basics?.run { with(first { it.id == id }.with(changes)) })
        },
        onOrderBasics = {
            did += it.joinToString(" ")
            view = view.copy(basics = view.basics?.inOrder(it))
        },
        onChangeCalendar = { id, changes ->
            did += "$id ${json(CalendarChanges.serializer(), changes)}"
            view = view.copy(calendars = view.calendars?.with(id, changes))
        },
        onDownloadExtra = { id ->
            did += "download ${id.value}"
            view = view.copy(downloads = view.downloads?.run { with(id, get(id)!!.copy(state = State.DOWNLOADING, problem = null)) })
        },
        onRemoveExtra = { id ->
            did += "remove ${id.value}"
            view = view.copy(downloads = view.downloads?.with(id, if (id == ExtraId.VOICE) sample.voice else sample.keyPoints))
        },
        onFollowDownloads = {
            did += "follow"
            try {
                awaitCancellation()
            } finally {
                did += "leave"
            }
        },
        onRemoveDevice = { id ->
            did += "remove $id"
            view = view.copy(devices = view.devices?.filter { it.id != id })
        },
        onAddDevice = {
            did += "add a device"
            view = view.copy(code = PairingCode("K7QM-4XRT", "2026-12-14T20:10:00.000Z"))
        },
        onProblemShown = { view = view.copy(problem = null) },
        phone = PhoneActions({ did += "notifications" }, { did += "battery" }, { did += "usage" }, { did += "app info" }, { did += "never sleeping" }, { did += "vpn" }, { did += "security" }, { did += "wifi" }, { did += "${it.label} widget" }),
        onCheck = { did += "check" },
        onDisconnect = { did += "disconnect" },
        onTryAgain = { did += "try again" },
        onUpdate = { did += "update" },
    )

    private var unsent by mutableStateOf(false)
    private var updating: Updating by mutableStateOf(Updating.Idle)

    private fun show(at: SettingsPage) {
        page = at
        show { SettingsScreen(page, home, view, sample.now, unsent, actions, updating) }
    }

    /** What was done since this was last asked. */
    private fun done() = did.toList().also { did.clear() }

    @Test
    fun theList() {
        show(SettingsPage.LIST)
        picture("settings")
        for ((title, inside) in listOf("Day and check-ins" to "CHECK-INS", "Basics" to "Add a basic", "Calendar" to "SHOW EVENTS FROM", "This phone" to "WIDGETS", "Devices" to "Add a device", "Server" to "Disconnect this phone")) {
            tap(title)
            assertTrue(title, shows(inside))
            back()
            assertTrue("back at the list", shows("Day and check-ins"))
        }
        for (line in listOf("4 check-ins · day ends at 5:00 AM", "4 each day", "3 calendars", "Screen time isn't allowed yet", "3 devices", "Connected · backed up yesterday", "Cairn 1.0.0")) assertTrue(line, shows(line))
        back()
        assertEquals(listOf("closed"), done())

        // Some off, one calendar and nothing that answers.
        view = view.copy(
            day = view.day?.with(turn(Slot.MORNING, false))?.with(turn(Slot.EVENING, false))?.with(turn(Slot.LATE_NIGHT, false)),
            basics = listOf(meds),
            calendars = view.calendars?.copy(connected = false, calendars = emptyList()),
            devices = sample.devices.take(1),
            failed = true,
        )
        home = home.copy(connection = Connection.Unreachable)
        settle()
        for (line in listOf("Can't reach Cairn", "1 check-in · day ends at 5:00 AM", "None on", "Not connected", "1 device", "Not connected")) assertTrue(line, shows(line))
        view = view.copy(day = view.day?.with(turn(Slot.AFTERNOON, false)))
        settle()
        assertTrue(shows("Check-ins off · day ends at 5:00 AM"))
    }

    @Test
    fun thisPhoneInTheList() {
        show(SettingsPage.LIST)
        fun says(line: String, phone: PhoneState) {
            home = home.copy(phone = phone)
            settle()
            assertTrue(line, shows(line))
        }
        says("Everything is allowed", PhoneState())
        says("Notifications aren't allowed yet", PhoneState(notifications = false))
        says("Unrestricted battery isn't allowed yet", PhoneState(battery = false, homeWifi = true))
        says("Home Wi-Fi isn't allowed yet", PhoneState(homeWifi = false))
        says("2 things aren't allowed yet", PhoneState(battery = false, usage = false))
        says("4 things aren't allowed yet", PhoneState(notifications = false, battery = false, usage = false, homeWifi = false))
    }

    @Test
    fun theServerInTheList() {
        show(SettingsPage.LIST)
        fun says(line: String, connection: Connection = home.connection, change: (Backups) -> Backups? = { it }) {
            home = home.copy(connection = connection)
            view = view.copy(server = ServerAnswer(sample.server.copy(backups = change(sample.server.backups!!))))
            settle()
            assertTrue("$line: ${texts()}", shows(line))
        }
        says("Connected · backed up today") { it.copy(lastAt = "2026-12-14T05:00:00.000Z") }
        says("Connected · backed up Dec 10") { it.copy(lastAt = "2026-12-11T01:00:00.000Z") }
        says("Connected") { it.copy(state = Backups.State.OFF) }
        says("Connected") { it.copy(lastAt = null) }
        says("Connected") { null }
        says("Checking…", Connection.Checking)
        says("Not connected", Connection.Unreachable)
        view = view.copy(server = null)
        home = home.copy(connection = Connection.Ok("Phone", atHome = false))
        settle()
        assertTrue(shows("Connected"))
    }

    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun theDayAndItsCheckins() {
        show(SettingsPage.DAY)
        picture("settings-day")

        tap("Late night")
        assertFalse(isOn("Late night"))
        assertFalse("its time can't be set while it's off", canTap("Late night time"))
        tap("Morning time")
        assertEquals("9" to "AM", picked("Hour") to picked("AM or PM"))
        picture("settings-checkin-time")
        turn("Hour", 8)
        turn("Minute", 6)
        tap("Set")
        assertTrue(shows("Morning time") && !shows("Set"))
        tap("Morning time")
        tap("Set")
        assertEquals("the same time again isn't a change", listOf("""{"checkins_on":{"late_night":false}}""", """{"checkin_times":{"morning":"08:30"}}"""), done())

        tap("Day ends at")
        picture("settings-day-ends")
        tap("3:00 AM")
        assertEquals(listOf("""{"day_boundary_hour":3}"""), done())
        assertFalse(texts().any { it.startsWith("Next at") })
        view = view.copy(day = view.day?.copy(dayBoundaryNext = SettingsDayBoundaryNext(3, "2026-12-15T08:00:00.000Z")))
        settle()
        assertTrue("what was picked, though it hasn't started", shows("Starts Tue 3:00 AM. Days so far keep their dates."))
        picture("settings-day-changed")
    }

    @Test
    fun theDaysFieldsLineUp() {
        show(SettingsPage.DAY)
        val times = listOf("Morning time", "Afternoon time", "Evening time", "Late night time").map(::bounds)
        val (ends, zone) = listOf("Day ends at", "Time zone").map(::bounds)
        assertEquals("in a column", 1, times.map { it.left }.distinct().size)
        assertEquals("one width", setOf(108f), (times + ends + zone).map { it.width }.toSet())
        assertEquals(ends.right, zone.right)

        view = view.copy(day = view.day?.copy(timezone = "America/North_Dakota/New_Salem"))
        settle()
        assertEquals("a longer city, up to a limit", 180f to ends.right, bounds("Time zone").run { width to right })
        picture("settings-day-long-city")
    }

    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun theReasonsForBeingUp() {
        show(SettingsPage.DAY)
        assertTrue(shows("5 to choose from"))
        tap("Late-night reasons")
        picture("settings-reasons")
        fun reasons() = view.day!!.lateNightReasons!!

        drag("Other", dp = -156, grip = true) { picture("settings-reason-lifted") }
        assertEquals(listOf("Gaming", "Other", "Scrolling", "Work", "Can't sleep"), reasons())
        act("Gaming", "Move down")
        assertEquals(listOf("Other", "Gaming"), reasons().take(2))
        tap("Delete Work")
        assertEquals(listOf("Other", "Gaming", "Scrolling", "Can't sleep"), reasons())
        assertEquals(listOf("late_night_reasons"), done().map { Regex("[a-z_]+").find(it)!!.value }.distinct())

        openRow("Scrolling", "Edit")
        picture("settings-reason")
        type("Name", "Gaming ")
        assertFalse("one of them already", canTap("Save"))
        assertTrue(shows("Already in the list"))
        type("Name", " Phone ")
        tap("Save")
        tap("Add a reason")
        assertFalse(canTap("Add"))
        type("Name", "Baby")
        tap("Add")
        assertEquals(listOf("Other", "Gaming", "Phone", "Can't sleep", "Baby"), reasons())
        done()
        openRow("Phone", "Edit")
        tap("Save")
        assertEquals("nothing changed", emptyList<String>(), done())

        view = view.copy(day = view.day?.copy(lateNightReasons = listOf("Other")))
        settle()
        assertFalse("the last one stays", shows("Delete Other"))
        view = view.copy(day = view.day?.copy(lateNightReasons = List(12) { "Reason $it" }))
        settle()
        assertFalse("no more than the server takes", shows("Add a reason"))
        back()
        assertTrue("back at the day", shows("CHECK-INS") && shows("12 to choose from"))
    }

    @Test
    fun theTimeZone() {
        show(SettingsPage.DAY)
        assertFalse(texts().any { it.startsWith("This phone's time zone") })
        view = view.copy(day = view.day?.copy(timezone = "America/Chicago"))
        settle()
        assertTrue(shows("This phone's time zone is New York."))
        picture("settings-time-zone-away")
        tap("Use New York")
        assertEquals(listOf("""{"timezone":"America/New_York"}"""), done())

        view = view.copy(day = view.day?.copy(timezone = "America/Chicago"))
        settle()
        tap("Time zone")
        picture("settings-time-zones", androids = true)
        assertTrue("the chosen one first, then the phone's", selected("Chicago") && shows("Eastern Time · This phone"))
        type("Search time zones", "ny")
        assertTrue("words in the middle too", texts().any { "ny" in it.lowercase() })
        type("Search time zones", "central time")
        assertTrue("before Central European Time", shows("Chicago") && !shows("Berlin"))
        type("Search time zones", "nowhere")
        assertTrue(shows("No time zones match"))
        type("Search time zones", "london")
        tap("London")
        assertEquals(listOf("""{"timezone":"Europe/London"}"""), done())
        assertTrue("back where it was asked for", shows("DAY") && shows("Use New York"))
        tap("Time zone")
        openRowSelected("London")
        assertEquals("the same one again", emptyList<String>(), done())
    }

    /** The chosen one, tapped again. */
    private fun openRowSelected(city: String) {
        assertTrue(selected(city))
        tap(city)
    }

    @Test
    fun theBasics() {
        show(SettingsPage.BASICS)
        picture("settings-basics")
        drag("Take meds", dp = -118, grip = true)
        act("Brush teeth", "Move down")
        assertEquals("the one that's off too", listOf("teeth stretch meds outside water", "stretch teeth meds outside water"), done())

        openRow("Stretch", "Edit")
        type("Name", "Stretch the back")
        picture("settings-basic")
        tap("Save")
        openRow("Go outside", "Edit")
        type("Name", " ")
        assertFalse(canTap("Save"))
        assertFalse("its switch does that", shows("Turn off"))
        tap("Cancel")
        assertEquals(listOf("""stretch {"label":"Stretch the back"}"""), done())

        assertTrue(isOn("Go outside") && !isOn("Take meds"))
        flip("Go outside")
        flip("Take meds")
        assertEquals(listOf("""outside {"active":false}""", """meds {"active":true}"""), done())
        assertTrue(!isOn("Go outside") && isOn("Take meds"))
        act("Take meds", "Move down")
        assertEquals("each is where it was", listOf("stretch teeth outside meds water"), done())

        tap("Add a basic")
        type("Name", "Water ")
        tap("Add")
        openRow("Take meds", "Edit")
        tap("Cancel")
        assertEquals(listOf("new Water"), done())
    }

    @Test
    fun theCalendars() {
        show(SettingsPage.CALENDAR)
        picture("settings-calendar")
        assertTrue("busy times only are work", isOn("✓ Work"))
        tap("Family")
        tap("Old")
        // Personal's: the first without one.
        tap("Work")
        assertEquals(listOf("""home {"selected":false}""", """old {"selected":true}""", """me {"work":true}"""), done())

        view = view.copy(calendars = view.calendars?.copy(needsReauth = true))
        settle()
        picture("settings-calendar-expired")
        assertTrue(shows("Google sign-in expired") && shows("Reconnect it on the PC.") && shows("SHOW EVENTS FROM"))

        home = home.copy(server = sample.server.info.copy(extras = sample.noExtras, calendarAvailable = true))
        view = view.copy(calendars = view.calendars?.copy(connected = false, needsReauth = false, calendars = emptyList()))
        settle()
        picture("settings-calendar-not-connected")
        assertTrue(shows("Not connected") && shows("Connect it on DESKTOP-7Q2K.") && !shows("SHOW EVENTS FROM"))
    }

    /** It's in the list where one can be connected. A server from before 1.1 only says whether there are events. */
    @Test
    fun whereACalendarCanBeConnected() {
        show(SettingsPage.LIST)
        for ((available, connected, there) in listOf(Triple(true, false, true), Triple(true, true, true), Triple(false, false, false), Triple(null, true, true), Triple(null, false, false))) {
            val extras = sample.noExtras.copy(calendar = connected)
            home = home.copy(extras = extras, server = sample.server.info.copy(extras = extras, calendarAvailable = available))
            settle()
            assertEquals("$available, $connected", there, shows("Calendar"))
        }
    }

    /** [state] of a server where voice can be downloaded. */
    private fun voice(state: State?, page: SettingsPage = SettingsPage.JOURNAL, change: ExtraOnPc.() -> ExtraOnPc = { this }) {
        home = home.copy(server = sample.server.info.copy(voiceAvailable = true))
        view = view.copy(downloads = Downloads(sample.voice.copy(state = state).change()))
        if (this.page != page) show(page) else settle()
    }

    private val part: ExtraOnPc.() -> ExtraOnPc = { copy(done = 318_000_000) }

    /** [points] next to voice, or without it where the server's PC has that on its own. */
    private fun both(voice: State?, points: State, page: SettingsPage = SettingsPage.JOURNAL, change: ExtraOnPc.() -> ExtraOnPc = { this }) {
        home = home.copy(server = sample.server.info.copy(voiceAvailable = voice != null, keyPointsAvailable = true))
        view = view.copy(downloads = Downloads(voice?.let { sample.voice.copy(state = it) }, sample.keyPoints.copy(state = points).change()))
        if (this.page != page) show(page) else settle()
    }

    @Test
    fun theJournalInTheList() {
        show(SettingsPage.LIST)
        assertFalse("a server that doesn't say", shows("Journal"))
        for (available in listOf(false, null)) {
            home = home.copy(server = sample.server.info.copy(voiceAvailable = available))
            settle()
            assertFalse("$available", shows("Journal"))
        }
        voice(State.OFF, SettingsPage.LIST)
        picture("settings-journal-in-list")
        assertTrue(shows("Voice off"))
        for ((state, says) in listOf(State.DOWNLOADING to "Voice downloading", State.FAILED to "Voice stopped", State.ON to "Voice on")) {
            voice(state, SettingsPage.LIST)
            assertTrue(says, shows(says))
        }
        voice(null, SettingsPage.LIST)
        assertTrue("a word that's newer than the app", shows("Journal") && texts().none { it.startsWith("Voice") })
        tap("Journal")
        assertTrue(shows("Voice"))
        back()
        assertTrue(shows("Day and check-ins"))
        assertEquals("nothing to follow", emptyList<String>(), done())
    }

    @Test
    fun turningVoiceOn() {
        voice(State.OFF)
        picture("settings-journal-off")
        assertTrue(texts().toString(), texts().containsAll(listOf("Off", "Not needed", "1.5 GB, only while it works", "750 MB, once", "840 MB", "Downloads on DESKTOP-7Q2K, not on this phone.")))
        tap("Download")
        assertEquals(listOf("download voice", "follow"), done())

        voice(State.DOWNLOADING, change = part)
        picture("settings-journal-downloading")
        assertTrue(texts().toString(), shows("Downloading") && shows("310 of 750 MB") && shows("It goes on when you close the app."))
        voice(State.DOWNLOADING) { copy(done = size) }
        picture("settings-journal-almost-ready")
        assertTrue(shows("Almost ready") && texts().none { "MB" in it })
        assertEquals("the same one all along", emptyList<String>(), done())
        voice(State.ON)
        assertEquals("it's done", listOf("leave"), done())
    }

    /** Only as long as someone looks. */
    @Test
    fun followingADownload() {
        voice(State.DOWNLOADING, change = part)
        assertEquals(listOf("follow"), done())
        leave()
        assertEquals("the app was left", listOf("leave"), done())
        comeBack()
        assertEquals(listOf("follow"), done())
        back()
        assertEquals("the page was left", listOf("leave"), done())
        tap("Journal")
        tap("Cancel")
        assertEquals(listOf("follow", "remove voice", "leave"), done())
        assertTrue(shows("Off") && canTap("Download"))
    }

    @Test
    fun aDownloadThatStopped() {
        val lines = mapOf(
            Problem.OFFLINE to "Your PC has no connection. It goes on by itself once there is one.",
            Problem.NO_SPACE to "Your PC's drive with Cairn's data is too full",
            Problem.DAMAGED to "The download was damaged",
            Problem.GONE to "These files have moved. Update Cairn on the PC, then try again.",
            Problem.DOESNT_RUN to "Voice doesn't run on your PC",
            null to "Voice couldn't be turned on",
        )
        for ((problem, line) in lines) {
            voice(State.FAILED) { part().copy(problem = problem) }
            picture("settings-journal-stopped-${problem?.value?.replace('_', '-') ?: "newer"}")
            assertTrue(line, shows("Stopped") && shows(line) && canTap("Try again"))
        }
        assertEquals("only the one that waits for a connection is followed", listOf("follow", "leave"), done())
        tap("Cancel")
        assertEquals("what's there goes", listOf("remove voice"), done())
        voice(State.FAILED) { part().copy(problem = Problem.DAMAGED) }
        tap("Try again")
        assertEquals(listOf("download voice", "follow"), done())
        assertTrue(shows("310 of 750 MB"))
    }

    @Test
    fun turningVoiceOff() {
        voice(State.ON)
        picture("settings-journal-on")
        assertTrue(shows("On") && shows("840 MB") && shows("1.5 GB, only while it works") && !shows("Download"))
        tap("Remove")
        picture("settings-journal-remove")
        assertTrue(shows("Remove voice? Entries and recordings stay."))
        tap("No")
        assertEquals(emptyList<String>(), done())
        tap("Remove")
        tap("Yes")
        assertEquals(listOf("remove voice"), done())
        voice(State.ON)
        assertTrue("not asked yet", shows("Remove"))
    }

    /** What stands there is newer than the app, or hasn't been fetched. */
    @Test
    fun voiceTheAppDoesntKnow() {
        voice(null)
        picture("settings-journal-newer")
        assertTrue(shows("Voice") && shows("Update Cairn on this phone to see how it stands."))
        assertFalse(shows("Download") || shows("Remove") || shows("Cancel"))
        view = view.copy(downloads = null, failed = true)
        settle()
        assertTrue(shows("Not on this phone") && shows("Can't reach Cairn"))
    }

    @Test
    @Config(qualifiers = "w393dp-h852dp-xhdpi")
    fun voiceOnAWiderPhone() {
        voice(State.OFF)
        picture("settings-journal-393")
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun voiceOnTheWidestPhone() {
        voice(State.OFF)
        picture("settings-journal-412")
        voice(State.ON)
        tap("Remove")
        picture("settings-journal-remove-412")
    }

    @Test
    fun keyPointsNextToVoice() {
        both(State.OFF, State.OFF)
        assertTrue("voice first", shows("Voice") && shows("750 MB, once"))
        scroll("Languages", dp = 560)
        picture("settings-journal-key-points-off")
        assertTrue(texts().toString(), texts().containsAll(listOf("Key points", "Off", "Not needed", "About a minute for each entry", "3.7 GB, only while it works", "4.2 GB, once", "4.3 GB")))
        tapLast("Download")
        assertEquals(listOf("download key_points", "follow"), done())
        assertEquals("only that one", listOf(State.OFF, State.DOWNLOADING), view.downloads?.all?.map { it.state })
    }

    @Test
    fun keyPointsWithVoiceOn() {
        both(State.ON, State.DOWNLOADING) { copy(done = 1_290_000_000) }
        picture("settings-journal-key-points-downloading")
        assertTrue(texts().toString(), shows("On") && shows("Downloading") && shows("1.2 of 4.2 GB"))
        tap("Cancel")
        assertEquals(listOf("follow", "remove key_points", "leave"), done())
        both(State.ON, State.ON)
        picture("settings-journal-key-points-on")
        tapLast("Remove")
        picture("settings-journal-key-points-remove")
        assertTrue(shows("Remove key points? The ones written so far stay.") && !shows("Remove voice? Entries and recordings stay."))
        tap("Yes")
        assertEquals(listOf("remove key_points"), done())
        for ((problem, line) in listOf(Problem.DOESNT_RUN to "Key points don't run on your PC", null to "Key points couldn't be turned on")) {
            both(State.ON, State.FAILED) { copy(problem = problem) }
            picture("settings-journal-key-points-${if (problem == null) "stopped-newer" else "stopped"}")
            assertTrue(line, shows(line))
        }
        tap("Try again")
        assertEquals(listOf("download key_points", "follow"), done())
    }

    /** Voice is set up on the server itself, as on the owner's. */
    @Test
    fun onlyKeyPoints() {
        show(SettingsPage.LIST)
        both(null, State.ON, SettingsPage.LIST)
        assertTrue(shows("Key points on"))
        tap("Journal")
        assertTrue(shows("Key points") && !shows("Voice"))
        both(null, State.OFF)
        picture("settings-journal-only-key-points")
        tap("Download")
        assertEquals(listOf("download key_points", "follow"), done())
    }

    private fun lines(vararg lines: Pair<Pair<State, State>, String>) {
        show(SettingsPage.LIST)
        for ((states, line) in lines) {
            both(states.first, states.second, SettingsPage.LIST)
            assertTrue("$line: ${texts()}", shows(line))
        }
    }

    @Test
    fun bothInTheList() {
        lines(
            (State.OFF to State.OFF) to "Voice and key points off",
            (State.ON to State.ON) to "Voice and key points on",
            (State.ON to State.OFF) to "Voice on, key points off",
            (State.DOWNLOADING to State.OFF) to "Voice downloading",
            (State.ON to State.FAILED) to "Key points stopped",
            (State.DOWNLOADING to State.DOWNLOADING) to "Voice and key points downloading",
        )
        picture("settings-journal-both-in-list")
        lines((State.FAILED to State.DOWNLOADING) to "Voice stopped, key points downloading")
        picture("settings-journal-longest-in-list")
    }

    @Test
    @Config(fontScale = 1.3f)
    fun bothInTheListWithLargeText() {
        lines((State.ON to State.OFF) to "Voice on, key points off")
        picture("settings-journal-in-list-large-text")
        lines((State.FAILED to State.DOWNLOADING) to "Voice stopped, key points downloading")
        picture("settings-journal-longest-in-list-large-text")
    }

    private fun thisPhone(phone: PhoneState, server: String? = "https://pc.example.ts.net") {
        home = home.copy(pairing = home.pairing.copy(serverUrl = server), phone = phone)
        if (page != SettingsPage.PHONE) show(SettingsPage.PHONE) else settle()
    }

    /** The titles over the cards. */
    private fun groups() = texts().filter { it.length > 3 && it == it.uppercase() }

    @Test
    fun thisPhoneOnASamsung() {
        thisPhone(home.phone)
        picture("settings-phone")
        assertEquals(listOf("NOT ALLOWED YET", "ALLOWED", "BATTERY", "AWAY FROM HOME", "WIDGETS"), groups())
        assertEquals("each spoken with its title", 3, texts().count { it == "allowed" })
        assertFalse("its setting is somewhere else", shows("App info"))
        assertTrue(shows("Add it to Never auto sleeping apps, under Background usage limits."))
        tap("Allow")
        tap("Add")
        assertEquals(listOf("usage", "Agenda widget"), done())
        assertEquals("the battery's and the VPN's", 2, texts().count { it == "Open" })
        tap("Open")
        thisPhone(home.phone.copy(batteryTip = null))
        tap("Open")
        assertEquals(listOf("never sleeping", "vpn"), done())
    }

    @Test
    fun whatIsAllowed() {
        thisPhone(PhoneState(notifications = false, battery = false, usage = false, homeWifi = false), server = null)
        picture("settings-phone-nothing-allowed")
        assertEquals(listOf("NOT ALLOWED YET", "AWAY FROM HOME", "WIDGETS"), groups())
        assertTrue("where it's set up", shows("This phone syncs at home. To sync elsewhere too, open Settings > Devices on the PC."))
        for (kind in listOf("notifications", "battery", "usage", "wifi")) {
            tap("Allow")
            assertEquals(listOf(kind), done())
            thisPhone(
                when (kind) {
                    "notifications" -> home.phone.copy(notifications = true)
                    "battery" -> home.phone.copy(battery = true)
                    "usage" -> home.phone.copy(usage = true)
                    else -> home.phone.copy(homeWifi = true)
                },
                server = null,
            )
        }
        assertEquals(listOf("ALLOWED", "AWAY FROM HOME", "WIDGETS"), groups())
        thisPhone(PhoneState(widgets = HomeWidget.entries.toSet()), server = null)
        picture("settings-phone-all-allowed")
        assertFalse("nothing to do, and no home network", shows("Allow") || shows("Add") || shows("Home Wi-Fi"))
        thisPhone(PhoneState(takesWidgets = false), server = null)
        assertEquals("a home screen that takes none", listOf("ALLOWED", "AWAY FROM HOME"), groups())
        thisPhone(PhoneState(takesWidgets = false, widgets = setOf(HomeWidget.TODAY)), server = null)
        assertTrue("one that's there all the same", shows("Today") && !shows("Agenda"))
    }

    @Test
    @Config(qualifiers = "w393dp-h852dp-xhdpi")
    fun thisPhoneOnAXiaomi() {
        thisPhone(home.phone.copy(widgets = emptySet(), batteryTip = BatteryTip.XIAOMI), server = null)
        picture("settings-phone-xiaomi")
        assertTrue(shows("Turn on Background autostart."))
        tap("App info")
        assertEquals(listOf("app info"), done())
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun thisPhoneOnAPixel() {
        thisPhone(home.phone.copy(widgets = emptySet(), batteryTip = null), server = null)
        picture("settings-phone-pixel")
        assertEquals(listOf("NOT ALLOWED YET", "ALLOWED", "AWAY FROM HOME", "WIDGETS"), groups())
    }

    /** Android may refuse usage access until something is changed in App info. */
    @Test
    fun screenTimeThatsBlocked() {
        thisPhone(home.phone.copy(usageBlocked = true))
        picture("settings-phone-blocked")
        tap("App info")
        assertEquals(listOf("app info"), done())
        thisPhone(home.phone.copy(usage = true))
        assertFalse(shows("App info"))
    }

    @Test
    fun whichMakersCloseApps() {
        fun tips(vararg makers: String) = makers.map { BatteryTip.of(it) }.distinct()
        assertEquals(listOf(BatteryTip.SAMSUNG), tips("samsung", "SAMSUNG"))
        assertEquals(listOf(BatteryTip.XIAOMI), tips("Xiaomi", "Redmi", "POCO"))
        assertEquals(listOf(BatteryTip.OPPO), tips("OnePlus", "OPPO", "realme"))
        assertEquals(listOf(BatteryTip.VIVO), tips("vivo", "iQOO"))
        assertEquals(listOf(BatteryTip.HUAWEI), tips("HUAWEI", "HONOR"))
        assertEquals(listOf(null), tips("Google", "motorola", "Nothing", "Sony", ""))
        // Each tip says what's in its place, with a way to it. A Samsung's is a page of its own.
        for (tip in BatteryTip.entries) {
            thisPhone(PhoneState(batteryTip = tip), server = null)
            picture("settings-phone-battery-${tip.name.lowercase()}")
            assertTrue(shows("Keep Cairn running") && shows(tip.text))
            assertEquals(tip != BatteryTip.SAMSUNG, shows("App info"))
            assertEquals(tip == BatteryTip.SAMSUNG, shows("Open"))
        }
    }

    /** A phone that was connected with the PC's link, and hasn't synced since [last]. */
    private fun onlyAtHome(last: String, wifi: OnWifi = OnWifi.HOME) {
        home = home.copy(
            pairing = Pairing(null, "device", "t", HomeNetwork(setOf("https://192.168.1.20:8443"), "c")),
            connection = Connection.Unreachable,
            source = sample.source.copy(state = LocalState(lastReachedAt = Instant.parse(last).toEpochMilli())),
            phone = home.phone.copy(wifi = wifi),
        )
        view = view.copy(failed = true)
    }

    @Test
    fun aPhoneThatSyncsAtHome() {
        onlyAtHome("2026-12-14T13:40:00Z", OnWifi.NO)
        show(SettingsPage.SERVER)
        picture("settings-server-home-only")
        assertTrue("being away is normal", shows("Away from home Wi-Fi") && shows("8:40 AM"))
        assertFalse("nowhere to look", shows("Try again") || texts().any { "Can't" in it })
        assertTrue("it has no address", shows("Version, network, disk encryption"))

        onlyAtHome("2026-12-14T13:40:00Z", OnWifi.OTHER)
        settle()
        assertTrue("it may be a new router", shows("Away from home Wi-Fi"))
        tap("Try again")
        assertEquals("with its look for the PC", listOf("try again"), done())

        onlyAtHome("2026-12-11T13:40:00Z")
        settle()
        assertTrue("at home it should be there", shows("Not connected") && canTap("Try again") && shows("Fri, Dec 11, 8:40 AM"))
        page = SettingsPage.DETAILS
        settle()
        assertTrue(shows("Phones sync on") && shows("Home Wi-Fi and Tailscale") && !shows("Address"))
        page = SettingsPage.DEVICES
        settle()
        picture("settings-devices-home-only")
        assertTrue(shows("Add a phone on the PC, in Settings > Devices.") && !shows("Add a device"))
        assertFalse(shows("Add a device"))
        onlyAtHome("2026-12-11T13:40:00Z", OnWifi.NO)
        page = SettingsPage.LIST
        settle()
        assertTrue(shows("Synced Dec 11") && shows("Away from home Wi-Fi"))
    }

    @Test
    fun aNewVersion() {
        home = home.copy(app = AppVersion("1.0.0", PhoneApp(1010000, "1.1.0", 9)))
        show(SettingsPage.LIST)
        picture("settings-update")
        assertFalse(shows("Cairn 1.0.0"))
        tap("Update")
        assertEquals(listOf("update"), done())
        updating = Updating.Downloading(40)
        settle()
        assertFalse(canTap("40%"))
        updating = Updating.Failed("Couldn't install it. If Auto Blocker is on, turn it off.", blocked = true)
        settle()
        picture("settings-update-failed")
        tap("Open")
        assertEquals("what may be keeping it out", listOf("security"), done())
        updating = Updating.Failed("Couldn't install it")
        settle()
        assertFalse("nothing to say about why", shows("Open"))
        page = SettingsPage.PHONE
        settle()
        assertFalse("only in the list", shows("Version"))
    }

    @Test
    fun theDevices() {
        // This phone isn't the newest, but it's first all the same.
        view = view.copy(devices = view.devices?.reversed())
        show(SettingsPage.DEVICES)
        picture("settings-devices")
        assertTrue("instead of when it was seen", shows("This phone") && !shows("Seen just now"))
        assertEquals("not this phone: that's Disconnect", 2, texts().count { it == "Remove" })

        tap("Remove")
        assertTrue("where it said when it was seen", shows("Sign it out and remove it?") && !shows("Seen 3 days ago"))
        picture("settings-device-remove")
        tap("No")
        assertEquals(emptyList<String>(), done())
        tap("Remove")
        tap("Yes")
        assertEquals(listOf("remove laptop"), done())
        assertFalse(shows("Laptop") || shows("Sign it out and remove it?"))

        tap("Add a device")
        assertEquals(listOf("add a device"), done())
        assertTrue("as it's typed there", shows("pc.example.ts.net") && !shows("Add a device"))
        picture("settings-add-device")
        // It's there, so the code has been used.
        view = view.copy(devices = listOf(sample.device("new", "New laptop", DeviceKind.DESKTOP, seen = 0).copy(lastActiveAt = null)) + view.devices!!, code = null)
        settle()
        assertTrue(shows("Not seen yet") && shows("Add a device") && !shows("K7QM-4XRT"))
    }

    private fun server(change: (ServerFacts) -> ServerFacts?) {
        view = view.copy(server = ServerAnswer(change(sample.server)))
        settle()
    }

    @Test
    fun theServer() {
        show(SettingsPage.SERVER)
        picture("settings-server")
        assertTrue(shows("DESKTOP-7Q2K") && shows("Connected over home Wi-Fi") && shows("Just now") && shows("Yesterday, 8:00 PM"))
        assertFalse("there's nothing to press", shows("Try again") || shows("Check"))
        home = home.copy(connection = Connection.Ok("Phone", atHome = false))
        settle()
        assertTrue(shows("Connected"))

        // The calendar's days, in the phone's time zone.
        fun backups(change: (Backups) -> Backups) = server { it.copy(backups = change(it.backups!!)) }
        backups { it.copy(lastAt = "2026-12-14T05:00:00.000Z") }
        assertTrue(shows("12:00 AM"))
        backups { it.copy(state = Backups.State.FIXED, lastAt = "2026-12-11T01:00:00.000Z") }
        assertTrue(shows("Thu, Dec 10, 8:00 PM"))
        backups { it.copy(lastAt = null) }
        assertTrue(shows("None yet"))
        backups { it.copy(state = Backups.State.OFF) }
        assertTrue(shows("Off"))

        fun synced(at: String?) {
            home = home.copy(source = sample.source.copy(state = LocalState(lastReachedAt = at?.let { Instant.parse(it).toEpochMilli() })))
            settle()
        }
        synced("2026-12-14T19:58:00Z")
        assertTrue(shows("2:58 PM"))
        synced("2026-12-14T01:00:00Z")
        assertTrue(shows("Yesterday, 8:00 PM"))
        synced(null)
        assertTrue(shows("Not yet"))
    }

    @Test
    fun aServerThatsOutOfReach() {
        home = home.copy(connection = Connection.Checking)
        view = view.copy(failed = true)
        show(SettingsPage.SERVER)
        picture("settings-server-checking")
        assertTrue(shows("Checking…") && !shows("Try again"))

        val last = LocalState(lastReachedAt = Instant.parse("2026-12-14T13:40:00Z").toEpochMilli())
        home = home.copy(connection = Connection.Unreachable, missed = true, source = sample.source.copy(state = last))
        settle()
        picture("settings-server-away")
        assertTrue(shows("Not connected") && shows("8:40 AM"))
        assertFalse("the card says it", shows("Can't reach Cairn"))
        tap("Try again")
        assertEquals(listOf("check"), done())
        val before = bounds("Try again") to bounds("Disconnect this phone")
        home = home.copy(connection = Connection.Checking)
        settle()
        picture("settings-server-checking-again")
        assertTrue(shows("Checking…") && !canTap("Try again"))
        assertEquals("nothing moves", before, bounds("Try again") to bounds("Disconnect this phone"))
        home = home.copy(connection = Connection.Ok("Phone", atHome = true), missed = false)
        settle()
        assertFalse(shows("Try again"))
    }

    @Test
    fun whatLeavesTheServer() {
        show(SettingsPage.SERVER)
        assertTrue(shows("Google Calendar and 2 more"))
        tap("What leaves your server")
        picture("settings-server-leaves")
        assertTrue("only what's on", shows("Google Calendar") && shows("Tailscale") && shows("Off-site backup") && !shows("Claude"))
        assertTrue(texts().any { it.startsWith("Nothing else is sent. ") })
        back()
        assertTrue("back at the server", shows("Disconnect this phone"))

        // One that a friend has just set up.
        server { it.copy(leaves = emptyList()) }
        assertTrue(shows("Nothing"))
        page = SettingsPage.LEAVES
        settle()
        picture("settings-server-nothing-leaves")
        assertTrue(shows("Nothing") && texts().any { it.startsWith("Check-ins, ") })
    }

    @Test
    fun theServersDetails() {
        show(SettingsPage.SERVER)
        assertTrue(shows("Version, address, disk encryption"))
        tap("Details")
        picture("settings-server-details")
        assertTrue(shows("DESKTOP-7Q2K") && shows("1.4.0") && shows("https://pc.example.ts.net") && shows("On"))
        server { it.copy(diskEncrypted = null) }
        assertFalse(shows("Disk encryption"))
        back()
        assertTrue(shows("Version, address"))

        // By what the server says, for a phone without an address.
        home = home.copy(pairing = home.pairing.copy(serverUrl = null))
        page = SettingsPage.DETAILS
        fun without(tailscale: Boolean, homeWifi: Boolean) =
            server { it.copy(homeNetwork = homeWifi, leaves = it.leaves.map { one -> one.copy(on = tailscale) }) }
        without(tailscale = false, homeWifi = true)
        assertTrue(shows("Home Wi-Fi"))
        without(tailscale = false, homeWifi = false)
        assertFalse(shows("Phones sync on"))
    }

    /** What's newer than the app is left out, and so is what can't be said without it. */
    @Test
    fun aNewerServer() {
        show(SettingsPage.SERVER)
        server { it.copy(backups = null, moreLeaves = true) }
        assertFalse(shows("Last backup"))
        tap("What leaves your server")
        assertTrue(shows("Google Calendar"))
        assertFalse(texts().any { it.startsWith("Nothing") })
        back()
        server { it.copy(leaves = it.leaves.map { one -> one.copy(on = false) }, moreLeaves = true) }
        assertTrue(!shows("What leaves your server") && shows("Details"))
    }

    /** From before it could be asked what it is. */
    @Test
    fun anOlderServer() {
        view = view.copy(server = ServerAnswer(null))
        show(SettingsPage.SERVER)
        picture("settings-server-older")
        assertTrue(shows("Your server") && shows("Connected over home Wi-Fi"))
        assertFalse(shows("Last backup") || shows("What leaves your server"))
        assertTrue(shows("Address"))
        tap("Details")
        assertTrue(shows("https://pc.example.ts.net") && !shows("Version"))
        back()
        home = home.copy(pairing = home.pairing.copy(serverUrl = null))
        settle()
        assertFalse("nothing would be on it", shows("Details"))
    }

    @Test
    fun disconnecting() {
        view = view.copy(server = null)
        show(SettingsPage.SERVER)
        tap("Disconnect this phone")
        assertTrue(shows("Disconnect this phone? Connecting it again takes a new code."))
        view = view.copy(server = ServerAnswer(sample.server))
        settle()
        picture("settings-disconnect")
        assertTrue("still asked", shows("DESKTOP-7Q2K") && canTap("Yes"))
        tap("No")
        assertEquals(emptyList<String>(), done())
        unsent = true
        settle()
        tap("Disconnect this phone")
        assertTrue(shows("Disconnect this phone? Connecting it again takes a new code. What it hasn't sent yet is deleted."))
        picture("settings-disconnect-unsent")
        tap("Yes")
        assertEquals(listOf("disconnect"), done())
    }

    @Test
    fun aChangeThatIsntSaved() {
        show(SettingsPage.BASICS)
        view = view.copy(problem = NotSaved("Can't reach Cairn"))
        settle()
        picture("settings-not-saved")
        repeat(20) { settle() }
        assertFalse("it goes by itself", shows("Can't reach Cairn"))

        view = SettingsView(null, null, null)
        settle()
        assertTrue(shows("Loading…"))
        view = view.copy(failed = true)
        settle()
        assertTrue(shows("Can't reach Cairn") && shows("Not on this phone"))
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        show(SettingsPage.LIST)
        picture("settings-large-text")
        page = SettingsPage.SERVER
        home = home.copy(connection = Connection.Unreachable)
        settle()
        tap("Disconnect this phone")
        picture("settings-server-large-text")
        page = SettingsPage.LEAVES
        settle()
        picture("settings-server-leaves-large-text")
        page = SettingsPage.DETAILS
        settle()
        picture("settings-server-details-large-text")
    }

    /** As large as Android goes. */
    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi", fontScale = 2f)
    fun largestText() {
        show(SettingsPage.DAY)
        picture("settings-day-largest-text")
        voice(State.OFF)
        picture("settings-journal-largest-text")
        voice(State.DOWNLOADING, change = part)
        picture("settings-journal-downloading-largest-text")
        voice(State.FAILED) { copy(problem = Problem.OFFLINE) }
        picture("settings-journal-stopped-largest-text")
        voice(State.ON)
        tap("Remove")
        picture("settings-journal-remove-largest-text")
        both(null, State.OFF)
        picture("settings-journal-key-points-largest-text")
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi", fontScale = 1.5f)
    fun largeTextElsewhere() {
        show(SettingsPage.DAY)
        picture("settings-day-large-text")
        page = SettingsPage.CALENDAR
        settle()
        picture("settings-calendar-large-text")
        page = SettingsPage.PHONE
        settle()
        picture("settings-phone-large-text")
        page = SettingsPage.DEVICES
        settle()
        tap("Remove")
        picture("settings-device-remove-large-text")
        tap("Add a device")
        picture("settings-devices-large-text")
        page = SettingsPage.BASICS
        settle()
        picture("settings-basics-large-text")
        tap("Add a basic")
        picture("settings-basic-large-text")
    }
}
