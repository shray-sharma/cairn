package app.cairn.android

import android.app.Application
import android.os.Build
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import app.cairn.android.api.model.Alert
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.DeviceKind
import app.cairn.android.api.model.Extras
import app.cairn.android.api.model.HistoryCheckin
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.PairRequest
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.VoiceRequest
import app.cairn.android.checkin.AnswerFields
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.checkin.Checkins
import app.cairn.android.checkin.Notifications
import app.cairn.android.checkin.SyncResult
import app.cairn.android.data.KeptJournal
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.slotKey
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.Past
import app.cairn.android.history.PastDays
import app.cairn.android.history.withClip
import app.cairn.android.journal.Journal
import app.cairn.android.journal.JournalQueue
import app.cairn.android.journal.JournalService
import app.cairn.android.journal.JournalUploadWorker
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.journal.gone
import app.cairn.android.settings.EVERYTHING
import app.cairn.android.settings.NotSaved
import app.cairn.android.settings.SettingsModel
import app.cairn.android.settings.SettingsPage
import app.cairn.android.settings.extras
import app.cairn.android.today.CalendarSpot
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DaySource
import app.cairn.android.today.DayView
import app.cairn.android.today.FarDays
import app.cairn.android.today.NewItem
import app.cairn.android.today.TaskEdits
import app.cairn.android.today.Today
import app.cairn.android.today.done
import app.cairn.android.ui.Correction
import app.cairn.android.ui.DeletedTask
import app.cairn.android.ui.ConnectProblem
import app.cairn.android.ui.NOTE_MAX
import app.cairn.android.ui.OpenCard
import app.cairn.android.ui.OpenTask
import app.cairn.android.ui.Place
import app.cairn.android.ui.ROLLED_ASK_AT
import app.cairn.android.ui.Tab
import app.cairn.android.ui.TaskEditing
import app.cairn.android.ui.TaskMove
import app.cairn.android.ui.VoiceHooks
import app.cairn.android.ui.rolledAnswer
import app.cairn.android.voice.Playback
import app.cairn.android.widget.UpcomingWidget
import app.cairn.android.widget.Widgets
import java.io.IOException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.onStart
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException

sealed interface Connection {
    data object Checking : Connection
    data class Ok(val name: String, val atHome: Boolean) : Connection
    data object Unreachable : Connection
}

/** The journal over the tabs (SPEC 4.9e). */
sealed interface OpenJournal {
    data object Recording : OpenJournal

    /** Typing an entry. [text] is null until what was typed before is here. */
    data class Writing(val text: String? = null, val saved: Boolean = false) : OpenJournal
}

/** The late-night check-in over the screen. [answered] once Yes is given (what they're up to follows). */
data class OpenLateNight(val slot: ScheduleSlot, val answered: Boolean)

/** Until the schedule says otherwise (SPEC 4.4); the same list as packages/shared. */
val DEFAULT_LATE_NIGHT_REASONS = listOf("Gaming", "Scrolling", "Work", "Can't sleep", "Other")

data class Home(
    val pairing: Pairing,
    val connection: Connection = Connection.Checking,
    /** The last try didn't reach the server. It stays while that's checked again. */
    val missed: Boolean = false,
    val alerts: List<Alert> = emptyList(),
    val checkinsOn: Boolean = false,
    /** The late-night check-in's reasons, from Settings. */
    val lateNightReasons: List<String> = DEFAULT_LATE_NIGHT_REASONS,
    /** Null until a first sync. [DayView.of] turns it into what Today shows. */
    val source: DaySource? = null,
    /** Changes made here that the server doesn't have yet. */
    val unsent: Int = 0,
    /** A journal entry was begun and isn't saved yet. */
    val drafted: Boolean = false,
    val phone: PhoneState = PhoneState(),
    /** What the server has set up: the rest doesn't show. */
    val extras: Extras = EVERYTHING,
    /** Null for one from before it could be asked. */
    val server: ServerInfo? = null,
    val app: AppVersion = AppVersion(),
)

/** An answered check-in left alone this long is closed when the app comes back. */
private const val CARD_LEFT_MS = 60_000L

/** The scratch note, and a journal entry being typed, are saved once typing stops for this long. */
private const val NOTE_SAVE_MS = 800L

/** How often an entry that's being transcribed is asked for its text. */
private const val TRANSCRIBED_EVERY_MS = 5000L

/** While the app is open, so changes made on the PC show up. */
private const val SYNC_EVERY_MS = 60_000L

/** The waits before each sync on a new network, until one reaches the server. */
private val NEW_NETWORK_AFTER_MS = listOf(0L, 2_000L, 5_000L, 10_000L)

/** The basics a check-in asks about: what isn't done yet, but not late at night. */
fun basicsFor(slot: Slot, day: DayView): List<Basic> = if (slot == Slot.LATE_NIGHT) emptyList() else day.basics.filter { it.id !in day.doneBasics }

/** The check-in card after the day changed. Once a face is picked it stays until Done. */
fun nextCard(current: OpenCard?, day: DayView, now: Long): OpenCard? {
    if (current?.mood != null) return current
    val slot = day.checkin ?: return null
    if (current?.slot?.slot == slot.slot && current.slot.logicalDate == slot.logicalDate) return current
    return OpenCard(slot, past = now >= CheckinEngine.expiryOf(slot), basics = basicsFor(slot.slot, day))
}

/**
 * "Can't reach Cairn. Last synced 8:40 AM.", or "Last synced 8:40 AM. Changes are sent later." once
 * something waits: both fit on a line. [at]: when what's shown was fetched (epoch ms), and [failed]:
 * fetching it again didn't work. A phone that only syncs at home has [quietLine] instead.
 */
fun syncLine(
    home: Home,
    now: Instant,
    zone: ZoneId = ZoneId.systemDefault(),
    at: Long? = home.source?.state?.lastReachedAt,
    failed: Boolean = home.connection == Connection.Unreachable,
): String? {
    if (!failed) return null
    if (home.pairing.homeOnly) return quietLine(at, now, zone)
    val synced = at?.let { Instant.ofEpochMilli(it).atZone(zone) }
    val day = synced?.takeIf { it.toLocalDate() != now.atZone(zone).toLocalDate() }?.format(DateTimeFormatter.ofPattern("MMM d, ", Locale.US)).orEmpty()
    return listOfNotNull(
        "Can't reach Cairn".takeIf { synced == null || home.unsent == 0 },
        synced?.let { "Last synced $day${it.format(Clock.format)}" },
        "Changes are sent later".takeIf { home.unsent > 0 },
    ).let { said -> said.singleOrNull() ?: said.joinToString(" ") { "$it." } }
}

/** This phone was removed on another device. It was paired with [address], empty if it only synced at home, and [unsent] says if something still waits to be sent. */
data class Removed(val address: String, val unsent: Boolean)

sealed interface Screen {
    data object Loading : Screen

    /** [removed]: it was paired before. */
    data class Unpaired(val removed: Removed? = null) : Screen
    data class Paired(val home: Home) : Screen
}

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val app = application
    private val store = PairingStore(application)
    private val api = CairnApi()

    var screen: Screen by mutableStateOf(Screen.Loading)
        private set
    var pairing by mutableStateOf(false)
        private set
    var pairError: String? by mutableStateOf(null)
        private set

    /** Just paired: what Android has to allow is on the screen, until Done. */
    var settingUp by mutableStateOf(false)
        private set

    fun doneSettingUp() {
        settingUp = false
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(settingUp = false) } }
    }

    /** What a link from the PC wants to connect to. Nothing is asked of it before [connect]. */
    var link: ConnectLink? by mutableStateOf(null)
        private set
    var connectProblem: ConnectProblem? by mutableStateOf(null)
        private set

    /** Android lets Cairn use the home network, or doesn't ask about it. */
    var mayConnect by mutableStateOf(HomeRoute.allowed(application))
        private set

    /** The code is typed instead of scanned. */
    var typing by mutableStateOf(false)
        private set

    /** The PC can't be reached from here with a VPN on. */
    var vpnHelp by mutableStateOf(false)
        private set
    private var tryingAgain = false

    /** A short line over whatever is open. */
    var notice: NotSaved? by mutableStateOf(null)
        private set

    fun noticeShown() {
        notice = null
    }

    /** To the page it's about, from whatever is open. */
    fun openFromNotice(page: SettingsPage) {
        notice = null
        closeJournal()
        vpnHelp = false
        if (lateNight != null) hideLateNight()
        settings.stopAdding()
        openSettings(page)
    }

    fun type(on: Boolean) {
        typing = on
        pairError = null
    }

    /** From any app or website: one that isn't right opens the app as if there were none. */
    fun openLink(text: String) {
        val to = ConnectLink.parse(text) ?: return
        viewModelScope.launch {
            val now = store.load()
            when {
                pairing -> Unit
                now == null -> {
                    link = to
                    connectProblem = null
                }
                now.home?.certificate != to.certificate -> notice = NotSaved("This phone is already connected. Disconnect it first.", SettingsPage.SERVER)
            }
        }
    }

    fun leaveLink() {
        link = null
        connectProblem = null
    }

    /** Back from [VpnHelp] to the link. */
    fun connectLater() {
        connectProblem = null
    }

    /** Android's answer about the home network. */
    fun askedForNetwork(allowed: Boolean) {
        mayConnect = allowed
        if (allowed) connect() else connectProblem = ConnectProblem.NOT_ALLOWED
    }

    fun connect() {
        val to = link ?: return
        if (pairing) return
        pairing = true
        viewModelScope.launch {
            try {
                connected(api.connect(to, deviceName(app)))
            } catch (e: ApiException) {
                connectProblem = when {
                    e.status == 0 -> if (HomeRoute.vpnInTheWay(app)) ConnectProblem.VPN else ConnectProblem.UNREACHABLE
                    e.code == "invalid_code" -> ConnectProblem.OLD_CODE
                    e.code == "too_many_attempts" -> ConnectProblem.TOO_MANY
                    else -> ConnectProblem.OTHER
                }
            } catch (_: SerializationException) {
                connectProblem = ConnectProblem.OTHER
            } finally {
                pairing = false
            }
        }
    }

    /** Looks for the PC on this Wi-Fi, whichever it is. */
    fun tryAgain() {
        HomeRoute.ask()
        tryingAgain = true
        check()
    }

    fun closeVpnHelp() {
        vpnHelp = false
    }

    val updater = Updater(app, viewModelScope, api, ::currentPairing)

    fun update() {
        (screen as? Screen.Paired)?.home?.app?.newer?.let(updater::start)
    }

    fun updateLater() {
        val version = (screen as? Screen.Paired)?.home?.app?.newer?.versionCode ?: return
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(laterVersion = version, laterAt = System.currentTimeMillis()) } }
    }

    /** Back from Android's page for usage access. */
    fun askedForUsage() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) usageAsked = true
        refresh(sync = false)
    }

    private var usageAsked = false

    private fun phone(server: Pairing) = PhoneState.read(app, server).let { it.copy(usageBlocked = usageAsked && !it.usage) }

    /** What the journal has open, or null. */
    var journalOpen: OpenJournal? by mutableStateOf(null)
        private set

    /** Asked for before it was known what the server has. */
    private var journalAsked = false

    /** The entry's text as its file has it, or is about to. Null when there's none. */
    private var draftKept: String? = null
    private var draftTimer: Job? = null

    /** The file is changed in the order things were typed. */
    private val drafting = Mutex()

    /** The recording that's under way, or a new one, or without voice the page to type on. */
    fun openJournal() {
        val home = (screen as? Screen.Paired)?.home
        if (home == null) {
            journalAsked = screen == Screen.Loading
            return
        }
        if (!home.extras.voice && JournalService.recordingSince.value == null) return writeEntry()
        keepDraft()
        journalOpen = OpenJournal.Recording
    }

    /** Opens the page to type an entry, with what was typed there before. */
    fun writeEntry() {
        if ((journalOpen as? OpenJournal.Writing)?.saved == false) return
        journalOpen = OpenJournal.Writing()
        viewModelScope.launch {
            val kept = drafting.withLock { LocalStore.journalDraft(app) }
            if (journalOpen != OpenJournal.Writing()) return@launch
            draftKept = kept
            journalOpen = OpenJournal.Writing(kept.orEmpty())
        }
    }

    fun typeEntry(text: String) {
        if (writing() == null) return
        journalOpen = OpenJournal.Writing(text)
        draftTimer?.cancel()
        draftTimer = viewModelScope.launch {
            delay(NOTE_SAVE_MS)
            keepDraft()
        }
    }

    fun saveEntry() {
        val text = writing()?.trim()?.ifEmpty { null } ?: return
        try {
            JournalQueue.add(app, text, System.currentTimeMillis())
        } catch (e: IOException) {
            notice = NotSaved("Couldn't save")
            return
        }
        keepDraft(null)
        journalOpen = OpenJournal.Writing(text, saved = true)
    }

    fun discardEntry() {
        if (writing() != null) keepDraft(null)
        journalOpen = null
    }

    /** What's typed stays for the next time. */
    fun closeJournal() {
        keepDraft()
        journalOpen = null
    }

    /** What's typed and not saved yet. */
    private fun writing() = (journalOpen as? OpenJournal.Writing)?.takeIf { !it.saved }?.text

    private fun keepDraft() {
        writing()?.let(::keepDraft)
    }

    private fun keepDraft(text: String?) {
        draftTimer?.cancel()
        val kept = text?.ifBlank { null }
        if (kept == draftKept) return
        draftKept = kept
        // Also when the app is closing.
        viewModelScope.launch { withContext(NonCancellable) { drafting.withLock { LocalStore.saveJournalDraft(app, kept) } } }
    }

    /** The page of Settings that's open over the tabs, and the one it was opened at. */
    var settingsPage: SettingsPage? by mutableStateOf(null)
        private set
    private var settingsFrom = SettingsPage.LIST

    /** The settings every device shares. */
    val settings = SettingsModel(app, viewModelScope, api, ::currentPairing, ::voiceIs) {
        // The schedule, the days and the widgets are different now: a sync that's under way is too old.
        syncAgain = true
        refresh()
    }

    /** It was turned on or off, here or on another device: everything else shows that at once, before the next sync. */
    private fun voiceIs(on: Boolean) {
        val home = (screen as? Screen.Paired)?.home ?: return
        if (home.extras.voice == on) return
        viewModelScope.launch {
            try {
                Checkins.learnServer(app, home.pairing)
            } catch (_: ApiException) {
                // This phone was removed: the next sync says so.
                return@launch
            }
            Widgets.update(app)
        }
    }

    fun openSettings(page: SettingsPage = SettingsPage.LIST) {
        settingsFrom = page
        goToSettings(page)
        settings.load()
    }

    fun goToSettings(page: SettingsPage) {
        settingsPage = page
        if (page == SettingsPage.SERVER) check()
    }

    fun leaveSettingsPage() {
        settings.stopAdding()
        settingsPage = if (settingsPage == settingsFrom) null else settingsPage?.up
    }

    var tab by mutableStateOf(Tab.TODAY)
        private set

    /** A day or an entry's text is open on it. */
    val deeper get() = corrections[tab] != null || (tab == Tab.HISTORY && looking.open != null)

    /** Where the calendar stands. */
    var spot by mutableStateOf(CalendarSpot())
        private set

    /** What it has of the days that aren't kept on the phone. */
    var far by mutableStateOf(FarDays())
        private set
    private var loadingFar: Job? = null

    /** Where History stands, and the days it has. */
    var looking by mutableStateOf(HistorySpot())
        private set
    var past by mutableStateOf(PastDays())
        private set
    private var loadingPast: Job? = null

    /** The journal's entries as they're kept here, null until there are any. */
    var journal: KeptJournal? by mutableStateOf(null)
        private set

    /** Fetching them again didn't work. */
    var journalFailed by mutableStateOf(false)
        private set
    private var watchingJournal: Job? = null

    /** The entries still on the phone, newest first. */
    var waiting by mutableStateOf(JournalQueue.pending.value)
        private set

    /** The entries whose text is being put right, each on the tab it was opened on. */
    var corrections by mutableStateOf(emptyMap<Tab, Correction>())
        private set

    /** The recordings being deleted on the server, by id. */
    var deleting by mutableStateOf(emptySet<String>())
        private set

    /** What went wrong with a recording, by its id, until something else is done with it. */
    var problems by mutableStateOf(emptyMap<String, String>())
        private set

    val playback = Playback(
        app,
        viewModelScope,
        waiting = { JournalQueue.file(app, it) },
        fetch = { id, into -> api.audio(currentPairing(), id, into) },
        onProblem = { id, e -> problem(id, e?.let { failure(it, if ((it as? ApiException)?.status == 404) "The file is gone" else "Couldn't play it") }) },
    )

    /** The mood check-in on Today. */
    var card: OpenCard? by mutableStateOf(null)
        private set

    var lateNight: OpenLateNight? by mutableStateOf(null)
        private set

    /** The late-night check-in opened from its notification (its logical date). */
    private var lateNightAsked: String? = null

    /** Back was pressed on it: it stays away until its notification is tapped. */
    private var lateNightHidden: String? = null

    /** The task sheet, the rolled-over question and Undo. */
    var tasks by mutableStateOf(TaskEditing())
        private set

    /** The scratch note, as typed. */
    var note by mutableStateOf("")
        private set

    /** The part of [note] that's saved here: what another edit starts from. */
    private var noteSaved = ""

    /** Typed in and not left yet, so another device's change waits. */
    private var noteOpen = false
    private var noteTimer: Job? = null
    private var noteSaves = 0

    /** Goes up when a check-in's notification opens Today, which then shows its top. */
    var toTop by mutableIntStateOf(0)
        private set

    /** Goes up when the Calendar tab is tapped again, which then shows today from its top. */
    var calendarToTop by mutableIntStateOf(0)
        private set

    /** When the app was last left, 0 while it's open. */
    private var leftAt = 0L
    private var savedNote: Pair<String, List<String>>? = null

    /** Answers are saved in the order they were tapped. */
    private val answering = Mutex()

    /** So are changes to tasks. */
    private val saving = Mutex()
    private var syncing: Job? = null

    /** Something was changed on the server since [syncing] began. */
    private var syncAgain = false
    private var sendingEntries: Job? = null

    init {
        viewModelScope.launch {
            val saved = store.load()
            if (saved == null) {
                journalAsked = false
                screen = Screen.Unpaired(removed())
            } else {
                settingUp = LocalStore.state(app).settingUp
                paired(saved)
            }
            // Widgets, alarms and syncs change the same data while this is open.
            LocalStore.version.collectLatest { rebuild() }
        }
        viewModelScope.launch {
            JournalQueue.pending.collect { now ->
                // One that's uploaded is in the journal by now, and shows there as it goes from here.
                if (waiting.any { was -> now.none { it.id == was.id } }) {
                    val kept = LocalStore.journal(app)
                    if (screen is Screen.Paired) journal = kept
                }
                waiting = now
            }
        }
    }

    /** Opened from a check-in's notification. A mood check-in is at the top of Today anyway. */
    fun openedFor(slot: String?, logicalDate: String?) {
        if (slot == null || logicalDate == null) return
        settings.stopAdding()
        settingsPage = null
        closeJournal()
        if (slot == Slot.LATE_NIGHT.value) {
            lateNightAsked = logicalDate
            lateNightHidden = null
        } else {
            closeSheets()
            showTab(Tab.TODAY)
            toTop++
        }
        refresh(sync = false)
    }

    /** Opened from the Agenda widget: the same list, from today on. */
    fun openAgenda() {
        settings.stopAdding()
        settingsPage = null
        closeJournal()
        closeSheets()
        showTab(Tab.CALENDAR)
        spot = CalendarSpot()
        calendarToTop++
    }

    /** The app came back: a check-in left open is closed, or asked again if its window has passed. */
    fun opened() {
        Clock.read(app)
        mayConnect = HomeRoute.allowed(app)
        if (mayConnect && connectProblem == ConnectProblem.NOT_ALLOWED) connectProblem = null
        val now = System.currentTimeMillis()
        val away = if (leftAt == 0L) 0 else now - leftAt
        leftAt = 0
        val open = card
        if (open?.mood == null) {
            card = null
        } else if (away > CARD_LEFT_MS && !open.voiceBusy) {
            finishCheckin()
        }
        lateNight?.let { if (now >= CheckinEngine.expiryOf(it.slot)) lateNight = null }
        refresh(sync = false)
        load()
    }

    /** The app was left: a note being written is saved, in case it doesn't come back. */
    fun left() {
        leftAt = System.currentTimeMillis()
        playback.pause()
        watchingJournal?.cancel()
        saveTyped()
    }

    private fun saveTyped() {
        card?.let(::saveNote)
        keepDraft()
        leaveScratchNote()
        tasks.open?.let { open ->
            val edited = open.edited()
            save(TaskEdits.change(open.task, edited))
            tasks = tasks.copy(open = open.copy(task = edited))
        }
    }

    fun pair(server: String, code: String, name: String) {
        val serverUrl = normalizeServerUrl(server)
        if (serverUrl == null) {
            pairError = "Enter the server address"
            return
        }
        pairing = true
        pairError = null
        viewModelScope.launch {
            try {
                val result = api.pair(serverUrl, PairRequest(code = code, name = name.trim(), kind = DeviceKind.PHONE))
                connected(Pairing(serverUrl, result.deviceId, result.token))
            } catch (e: ApiException) {
                pairError = when {
                    e.status == 0 -> "Can't reach the server"
                    e.code == "invalid_code" -> "Code not accepted. It may be used or expired."
                    e.code == "too_many_attempts" -> "Too many attempts. Try again in 10 minutes."
                    else -> e.message
                }
            } finally {
                pairing = false
            }
        }
    }

    private suspend fun connected(to: Pairing) {
        store.save(to)
        // A phone that was paired before has allowed it already.
        settingUp = !PhoneState.read(app, to).setUp
        LocalStore.updateState(app) { it.copy(settingUp = settingUp) }
        // Known before anything shows, so nothing that isn't there is offered first.
        try {
            Checkins.learnServer(app, to)
        } catch (_: ApiException) {
            // Removed already: the sync says so.
        }
        paired(to)
        leaveLink()
        typing = false
    }

    private suspend fun paired(with: Pairing) {
        screen = Screen.Paired(Home(with, phone = phone(with), extras = extras(app), server = LocalStore.serverInfo(app)))
        if (journalAsked) openJournal()
        journalAsked = false
        refresh(sync = true)
    }

    /** Reads what's on the phone again, after a sync with the server if [sync]. */
    fun refresh(sync: Boolean = true) {
        if (!sync) {
            viewModelScope.launch { rebuild() }
            return
        }
        if (syncing?.isActive == true) return
        // Journal entries made offline go up with the sync that reaches the server. This is for when the app is closed before.
        if (JournalQueue.read(app).isNotEmpty()) JournalUploadWorker.ensure(app)
        syncing = viewModelScope.launch {
            do {
                syncAgain = false
                sync()
            } while (syncAgain)
        }
    }

    /** Syncs now and every minute, while the app is in front. A new network doesn't wait for that. */
    suspend fun keepSynced() = HomeRoute.networks(app).changes().map { true }.onStart { emit(false) }.collectLatest { new ->
        if (new) syncOnNewNetwork() else refresh()
        while (true) {
            delay(SYNC_EVERY_MS)
            refresh()
        }
    }

    /** Wi-Fi and Tailscale can take a moment, so it tries again until one gets through. */
    private suspend fun syncOnNewNetwork() {
        for (wait in NEW_NETWORK_AFTER_MS) {
            delay(wait)
            HomeRoute.lookAgain()
            // One that's under way began on the network before.
            syncAgain = true
            refresh()
            syncing?.join()
            if ((screen as? Screen.Paired)?.home?.missed != true) return
        }
    }

    /** Uploads the entries that wait, beside the sync, which a long recording would hold up. */
    private fun sendEntries() {
        if (sendingEntries?.isActive == true || JournalQueue.pending.value.isEmpty()) return
        sendingEntries = viewModelScope.launch { JournalQueue.flush(app) }
    }

    private suspend fun sync() {
        val current = (screen as? Screen.Paired)?.home ?: return
        if (settingsPage != null) settings.load()
        val result = Checkins.sync(app)
        if (!store.isPaired()) return signedOut()
        if (result == SyncResult.OK) sendEntries()
        // The sync may have learned the server's home address.
        val pairing = store.load() ?: current.pairing
        val connection = when (result) {
            SyncResult.OK -> runCatching { api.me(pairing).name }
                .map { Connection.Ok(it, atHome = HomeRoute.inUse) }
                .getOrDefault(Connection.Unreachable)
            else -> Connection.Unreachable
        }
        val alerts = runCatching { api.alerts(pairing).alerts }.getOrDefault(current.alerts)
        update { it.copy(pairing = pairing, connection = connection, missed = connection == Connection.Unreachable, alerts = alerts) }
        rebuild()
        if (connection is Connection.Ok) vpnHelp = false
        if (tryingAgain && !syncAgain) {
            tryingAgain = false
            vpnHelp = connection == Connection.Unreachable && HomeRoute.vpnInTheWay(app)
        }
        if (result != SyncResult.OK) return
        when (tab) {
            Tab.TODAY -> Unit
            Tab.CALENDAR -> loadFar(again = true)
            Tab.JOURNAL -> Unit
            // Not every time: only today changes, and it's fetched whenever History opens.
            Tab.HISTORY -> if (past.failed || past.days.lastOrNull()?.logicalDate != today()) loadPast()
        }
        if (tab.hasEntries && journalFailed) watchJournal()
    }

    /** Asks the server again, from Settings. */
    fun check() {
        update { it.copy(connection = Connection.Checking) }
        // One that's nearly done has given its answer already.
        syncAgain = true
        refresh()
    }

    private fun update(change: (Home) -> Home) {
        (screen as? Screen.Paired)?.let { screen = Screen.Paired(change(it.home)) }
    }

    private suspend fun rebuild() {
        val home = (screen as? Screen.Paired)?.home ?: return
        // A sync in the background heard that it was removed.
        if (!store.isPaired()) return signedOut()
        val source = DaySource.load(app)
        val extras = source?.extras ?: extras(app)
        val stored = LocalStore.note(app)
        if (!noteOpen && noteSaves == 0) {
            note = stored.text
            noteSaved = stored.text
        }
        val schedule = source?.schedule
        val now = Instant.now()
        val server = LocalStore.serverInfo(app)
        val drafted = LocalStore.hasJournalDraft(app)
        val version = AppVersion.of(app, server?.phoneApp, LocalStore.state(app), now.toEpochMilli())
        update {
            it.copy(
                checkinsOn = schedule?.checkinsOn ?: false,
                lateNightReasons = schedule?.lateNightReasons?.takeIf { reasons -> reasons.isNotEmpty() } ?: DEFAULT_LATE_NIGHT_REASONS,
                source = source,
                unsent = (source?.queue?.size ?: 0) + (if (stored.unsent) 1 else 0),
                drafted = drafted,
                phone = phone(home.pairing),
                extras = extras,
                server = server,
                app = version,
            )
        }
        if (source != null) {
            card = nextCard(card, DayView.of(source, now), now.toEpochMilli())
            far = far.keeping(source)
        }
        lateNight = source?.let { lateNightNow(it, now.toEpochMilli()) }
        // An upload finished in the background, or something was changed here.
        if (tab.hasEntries) journal = LocalStore.journal(app)
        // Voice coming on turns the recordings without text into text, which the journal waits for.
        if (tab.hasEntries && extras.voice != home.extras.voice && leftAt == 0L) watchJournal()
    }

    private fun lateNightNow(source: DaySource, now: Long): OpenLateNight? {
        fun phase(slot: ScheduleSlot) = source.state.slots[slotKey(slot.slot.value, slot.logicalDate)]?.phase
        // On screen it stays past its window, until it's answered or left.
        lateNight?.let { if (it.answered || phase(it.slot) == SlotPhase.SHOWN) return it }
        val slot = source.schedule.slots.firstOrNull {
            it.slot == Slot.LATE_NIGHT && now >= Instant.parse(it.at).toEpochMilli() && now < CheckinEngine.expiryOf(it)
        } ?: return null
        if (slot.logicalDate == lateNightHidden) return null
        return when (phase(slot)) {
            SlotPhase.SHOWN -> OpenLateNight(slot, answered = false)
            // Yes from the notification: tapping its body opens what they're up to.
            SlotPhase.ANSWERED -> OpenLateNight(slot, answered = true).takeIf { lateNightAsked == slot.logicalDate }
            else -> null
        }
    }

    fun showTab(to: Tab) {
        // The note's field goes away without being left.
        leaveScratchNote()
        // Its own button leads back from an entry or a day to the list, and in the calendar to today.
        // The one that's left goes back too: a swipe shows it again before it's opened.
        for (each in setOf(tab, to)) if (corrections[each]?.changed != true) correct(each, null)
        if (to == Tab.HISTORY || tab == Tab.HISTORY) looking = looking.copy(open = null)
        if (to == Tab.CALENDAR && tab == to) {
            spot = spot.copy(day = null)
            calendarToTop++
        }
        val before = tab
        tab = to
        if (before != to) load()
        if (!to.hasEntries) watchingJournal?.cancel()
        if (to == Tab.CALENDAR) loadFar()
    }

    fun goTo(to: CalendarSpot) {
        spot = to
        loadFar()
    }

    /** Fetches what [spot] shows that isn't on the phone; with [again], also what was fetched before. */
    private fun loadFar(again: Boolean = false) {
        val source = (screen as? Screen.Paired)?.home?.source ?: return
        val today = LocalDate.parse(today() ?: return)
        val kept = source.days?.days.orEmpty().mapTo(mutableSetOf()) { it.logicalDate }
        loadingFar?.cancel()
        val (first, count) = spot.missing(today, if (again) kept else kept + far.days.keys) ?: return
        if (far.failed && !again) far = far.copy(failed = false)
        loadingFar = viewModelScope.launch {
            far = try {
                val days = api.days(currentPairing(), first, count).days
                FarDays(far.days + days.associateBy { it.logicalDate })
            } catch (e: ApiException) {
                far.copy(failed = true)
            } catch (e: SerializationException) {
                far.copy(failed = true)
            }
        }
    }

    fun look(to: HistorySpot) {
        looking = to
        if (past.last(to.shown) == null) loadPast()
    }

    /** The journal's own, and the days in History. */
    private val Tab.hasEntries get() = this == Tab.JOURNAL || this == Tab.HISTORY

    /** Fetches what the tab shows that a sync doesn't bring. */
    private fun load() {
        if (tab == Tab.HISTORY) loadPast()
        if (tab.hasEntries) watchJournal()
    }

    /** Fetches the journal, and again every few seconds while the server is transcribing an entry. */
    private fun watchJournal() {
        watchingJournal?.cancel()
        watchingJournal = viewModelScope.launch {
            LocalStore.journal(app)?.let { journal = it }
            do {
                journalFailed = try {
                    Journal.fetch(app, currentPairing())
                    false
                } catch (e: ApiException) {
                    true
                } catch (e: SerializationException) {
                    true
                }
                do delay(TRANSCRIBED_EVERY_MS) while (journal?.entries.orEmpty().none { it.status == JournalEntry.Status.TRANSCRIBING })
            } while (true)
        }
    }

    private fun problem(id: String, text: String?) {
        problems = if (text == null) problems - id else problems + (id to text)
    }

    /** What to say when something that needs the server didn't work. */
    private fun failure(e: Exception, otherwise: String) = when {
        e !is ApiException -> otherwise
        e.status == 0 -> "Can't reach Cairn"
        e.code == "not_configured" -> "Voice is off"
        else -> otherwise
    }

    /** Changes something about a recording on the server. What went wrong shows with it. */
    private fun change(id: String, failed: String, work: suspend (Pairing) -> Unit) {
        problem(id, null)
        viewModelScope.launch {
            try {
                work(currentPairing())
            } catch (e: ApiException) {
                problem(id, failure(e, failed))
            } catch (e: SerializationException) {
                problem(id, failed)
            }
        }
    }

    fun retranscribe(entry: JournalEntry) = change(entry.id, "Couldn't start") { Journal.retranscribe(app, it, entry.id) }

    /** [work] deletes it on the server. */
    private fun remove(id: String, work: suspend (Pairing) -> Unit) {
        deleting += id
        change(id, "Couldn't delete it") {
            try {
                work(it)
                playback.forget(id)
            } finally {
                deleting -= id
            }
        }
    }

    fun deleteEntry(entry: JournalEntry) = remove(entry.id) { Journal.delete(app, it, entry.id) }

    fun deleteWaiting(entry: WaitingEntry) {
        playback.forget(entry.id)
        JournalQueue.delete(app, entry.id)
    }

    fun correct(to: Correction?) = correct(tab, to)

    private fun correct(on: Tab, to: Correction?) {
        if (to == null) corrections[on]?.let { problem(it.entry.id, null) }
        corrections = if (to == null) corrections - on else corrections + (on to to)
    }

    fun saveCorrection(done: Correction) {
        val id = done.entry.id
        val on = tab
        correct(done.copy(saving = true))
        change(id, "Couldn't save") {
            try {
                Journal.correct(app, it, id, done.changes)
                if (corrections[on]?.entry?.id == id) corrections -= on
            } finally {
                corrections[on]?.let { corrections += on to it.copy(saving = false) }
            }
        }
    }

    fun keepClip(clip: AudioClip, keep: Boolean) = change(clip.id, "Couldn't save") {
        // On screen at once, and as it was if the server doesn't take it.
        showClip(clip.id, clip.copy(kept = keep))
        try {
            clipIs(clip.id, api.keepAudio(it, clip.id, keep))
        } catch (e: Exception) {
            showClip(clip.id, clip)
            throw e
        }
    }

    fun deleteClip(clip: AudioClip) = remove(clip.id) {
        gone { api.deleteAudio(it, clip.id) }
        clipIs(clip.id, null)
    }

    private fun showClip(id: String, now: AudioClip?) {
        past = past.copy(days = withClip(past.days, id, now))
        journal = journal?.withClip(id, now)
    }

    /** Its check-in's day and note have it like this now, or without it. */
    private suspend fun clipIs(id: String, now: AudioClip?) {
        showClip(id, now)
        LocalStore.updateHistory(app) { kept -> kept?.copy(days = withClip(kept.days, id, now)) }
        Journal.clipIs(app, id, now)
    }

    /** Fetches the days [looking] shows. The ones here stay until they're in. */
    private fun loadPast() {
        loadingPast?.cancel()
        loadingPast = viewModelScope.launch {
            // A sync in the background may have brought newer ones.
            LocalStore.history(app)?.let { if (it.at > (past.at ?: 0)) past = past.with(it) }
            past = past.copy(failed = false)
            // An answer given a moment ago is one of them.
            withContext(NonCancellable) { Checkins.flushQueue(app) }
            val count = looking.shown.days
            try {
                past = past.with(Past.fetch(app, currentPairing(), count), whole = count == null)
                // Cairn is back before the next sync noticed.
                if ((screen as? Screen.Paired)?.home?.connection == Connection.Unreachable) refresh()
            } catch (e: ApiException) {
                past = past.copy(failed = true)
            } catch (e: SerializationException) {
                past = past.copy(failed = true)
            }
        }
    }

    fun correctMood(day: HistoryDay, checkin: HistoryCheckin, mood: Int) {
        viewModelScope.launch { saving.withLock { Checkins.correctMood(app, checkin.id, day.logicalDate, mood) } }
    }

    fun tickPast(day: HistoryDay, basicId: String, done: Boolean) {
        viewModelScope.launch { saving.withLock { Checkins.setBasic(app, basicId, day.logicalDate, done) } }
    }

    fun showPastWork(show: Boolean) {
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(showPastWork = show) } }
    }

    /** Leaves the work calendars out of the calendar and the Agenda widget. */
    fun hideWork(hide: Boolean) {
        viewModelScope.launch {
            LocalStore.updateState(app) { it.copy(hideWork = hide) }
            runCatching { Widgets.reload(app, UpcomingWidget()) }
        }
    }

    fun toggleBasic(basicId: String, done: Boolean) {
        val date = view()?.date?.toString() ?: return
        viewModelScope.launch { Checkins.setBasic(app, basicId, date, done) }
    }

    private fun save(vararg changes: QueuedOp?) = save(changes.filterNotNull())

    private fun save(changes: List<QueuedOp>) {
        viewModelScope.launch { saving.withLock { Today.save(app, changes) } }
    }

    private fun today(): String? = view()?.date?.toString()

    fun tickTask(task: Task, place: Place, done: Boolean) = save(TaskEdits.tick(task.id, done, goal = place == Place.GOAL, on = today(), seen = task.scheduledDate.takeIf { task.repeat != null }))

    fun openTask(task: Task, place: Place) {
        tasks = tasks.copy(open = OpenTask(task, place))
    }

    fun editTask(change: (OpenTask) -> OpenTask) {
        tasks = tasks.copy(open = tasks.open?.let(change))
    }

    /** Saves what was changed in the sheet, and moves or deletes the task if [move] says so. */
    fun closeTask(move: TaskMove?) {
        val open = tasks.open ?: return
        val today = today() ?: return
        tasks = tasks.copy(open = null)
        if (move == TaskMove.DELETE) return delete(open.task)
        if (move == TaskMove.SKIP) return skip(open.skipping(), open.changes(move, today))
        if (open.asks && (move == null || move == TaskMove.PIN)) tasks = tasks.copy(asking = open.task.id)
        save(open.changes(move, today))
    }

    /** Closes what's open over the tabs, without saving. */
    fun closeSheets() {
        tasks = tasks.copy(open = null, event = null, adding = null)
    }

    fun openEvent(event: CalendarEvent) {
        tasks = tasks.copy(event = event)
    }

    /** Closes the event's sheet and saves what was changed in it. */
    fun closeEvent(change: QueuedOp?) {
        tasks = tasks.copy(event = null)
        save(change)
    }

    /** From the backlog to today's picks. One that keeps rolling over asks first (SPEC 4.8). */
    fun pickTask(task: Task) {
        if (task.rolledCount >= ROLLED_ASK_AT) tasks = tasks.copy(asking = task.id) else save(TaskEdits.pick(task.id, today() ?: return))
    }

    fun answerRolled(task: Task, move: TaskMove?) {
        tasks = tasks.copy(asking = null)
        when (move) {
            TaskMove.DELETE -> delete(task)
            TaskMove.SKIP -> skip(task, rolledAnswer(task, move, today() ?: return))
            else -> save(rolledAnswer(task, move, today() ?: return))
        }
    }

    fun movePick(id: String, before: String?) {
        save(TaskEdits.pick(id, today() ?: return, before))
    }

    private fun delete(task: Task) {
        val deleted = DeletedTask.of(task, view()?.picks.orEmpty())
        save(TaskEdits.delete(task))
        tasks = tasks.copy(added = null, deleted = deleted)
    }

    /** Skip this time: [changes] moves [task] to its next day. */
    private fun skip(task: Task, changes: List<QueuedOp>) {
        val skipped = DeletedTask.of(task, view()?.picks.orEmpty()).copy(skipped = true)
        save(changes)
        tasks = tasks.copy(added = null, deleted = skipped)
    }

    fun undoDelete() {
        val gone = tasks.deleted ?: return
        tasks = tasks.copy(deleted = null)
        save(gone.restored(today() ?: return))
    }

    fun forgetDeleted() {
        tasks = tasks.copy(deleted = null)
    }

    /** From the calendar it starts as an event on the day that's shown (today in the agenda), or as a task without a calendar. */
    fun startAdding() {
        val now = LocalDateTime.now()
        val shown = calendar()?.takeIf { tab == Tab.CALENDAR }
        val adding = when {
            shown == null -> NewItem.blank(now)
            (screen as? Screen.Paired)?.home?.extras?.calendar == false -> NewItem.task(now, shown.listed, shown.today)
            else -> NewItem.event(now, shown.listed, shown.today)
        }
        tasks = tasks.copy(adding = adding)
    }

    fun add(item: NewItem, last: Boolean) {
        val today = view()?.date ?: return
        save(item.changes(today, ZoneId.systemDefault()))
        if (!last) return
        val visible = when (tab) {
            Tab.TODAY -> item.onToday(today)
            Tab.CALENDAR -> calendar()?.lists(item.calendarDay(today)) == true
            Tab.JOURNAL, Tab.HISTORY -> false
        }
        tasks = tasks.copy(adding = null, deleted = null, added = item.takeIf { !visible })
    }

    fun stopAdding() {
        tasks = tasks.copy(adding = null)
    }

    fun forgetAdded() {
        tasks = tasks.copy(added = null)
    }

    fun typeScratchNote(text: String) {
        // One put together from two devices can already be longer.
        if (text.length > maxOf(NOTE_MAX, note.length)) return
        note = text
        noteOpen = true
        noteTimer?.cancel()
        noteTimer = viewModelScope.launch {
            delay(NOTE_SAVE_MS)
            saveScratchNote()
        }
    }

    /** The field or the app was left: what was typed is saved, and another device's change can show. */
    fun leaveScratchNote() {
        if (!noteOpen) return
        noteTimer?.cancel()
        noteOpen = false
        saveScratchNote()
        refresh(sync = false)
    }

    private fun saveScratchNote() {
        val text = note
        val over = noteSaved
        if (text == over) return
        noteSaved = text
        noteSaves++
        viewModelScope.launch {
            try {
                saving.withLock { Checkins.setNote(app, text, over) }
            } finally {
                noteSaves--
            }
        }
    }

    fun foldBacklog(folded: Boolean) {
        val day = today() ?: return
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(backlogFoldedOn = day.takeIf { folded }) } }
    }

    fun foldRepeating(folded: Boolean) {
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(repeatingOpen = !folded) } }
    }

    fun foldGoals(folded: Boolean) {
        viewModelScope.launch { LocalStore.updateState(app) { it.copy(goalsFolded = folded) } }
    }

    private fun view() = (screen as? Screen.Paired)?.home?.source?.let { DayView.of(it, Instant.now()) }

    private fun calendar() = (screen as? Screen.Paired)?.home?.source?.let { CalendarView.of(it, spot, Instant.now(), far.days) }

    private fun answer(slot: ScheduleSlot, fields: AnswerFields) {
        viewModelScope.launch {
            answering.withLock { Checkins.answer(app, slot.slot, slot.logicalDate, fields) }
            Notifications.cancel(app, slot.slot.value, slot.logicalDate)
        }
    }

    /** A face tapped: that saves the check-in. */
    fun pickMood(mood: Int) {
        val open = card ?: return
        card = open.copy(mood = mood)
        if (open.mood == null) savedNote = null
        if (open.mood != mood) answer(open.slot, AnswerFields(mood = mood))
    }

    fun pickEnergy(energy: Int) {
        val open = card ?: return
        card = open.copy(energy = energy)
        answer(open.slot, AnswerFields(energy = energy))
    }

    fun skipCheckin() {
        val open = card ?: return
        card = null
        answer(open.slot, AnswerFields(skipped = true))
    }

    fun editNote(change: (OpenCard) -> OpenCard) {
        card = card?.let(change)
    }

    fun finishCheckin() {
        val open = card ?: return
        saveNote(open)
        if (open.keep && open.audioIds.isNotEmpty()) voice.keep(open.audioIds)
        card = null
    }

    /** Adds the note to the answer, if it changed since it was last saved. */
    private fun saveNote(open: OpenCard) {
        val note = open.note?.trim() ?: return
        val now = note to open.audioIds
        if (now == (savedNote ?: ("" to emptyList<String>()))) return
        savedNote = now
        answer(open.slot, AnswerFields(note = note, audioIds = open.audioIds.ifEmpty { null }))
    }

    /** The evening's "Talk about it", or "Write about it": with a face picked the check-in is done; else it waits. */
    fun talkAboutIt() {
        if (card?.mood != null) finishCheckin()
        openJournal()
    }

    /** The late-night answer. [finished] false: Yes, which leads to what they're up to. */
    fun answerLateNight(fields: AnswerFields, finished: Boolean) {
        val open = lateNight ?: return
        lateNight = if (finished) null else open.copy(answered = true)
        if (finished) lateNightAsked = null
        // "Done" with nothing picked: nothing to send.
        if (fields != AnswerFields()) answer(open.slot, fields) else Notifications.cancel(app, open.slot.slot.value, open.slot.logicalDate)
    }

    fun hideLateNight() {
        lateNightHidden = lateNight?.slot?.logicalDate
        lateNightAsked = null
        lateNight = null
    }

    private fun currentPairing(): Pairing =
        (screen as? Screen.Paired)?.home?.pairing ?: throw ApiException(401, "unpaired", "Not paired")

    /** The check-in note's mic (SPEC 4.9a): the server transcribes; kept clips stay for good. */
    val voice = VoiceHooks(
        transcribe = { file, id ->
            val data = withContext(Dispatchers.IO) { Base64.getEncoder().encodeToString(file.readBytes()) }
            api.voice(
                currentPairing(),
                VoiceRequest(id = id, mediaType = VoiceRequest.MediaType.AUDIO_SLASH_OGG, `data` = data),
            )
        },
        keep = { ids ->
            viewModelScope.launch {
                val p = runCatching { currentPairing() }.getOrNull() ?: return@launch
                for (id in ids) runCatching { api.keepAudio(p, id, true) }
            }
        },
    )

    override fun onCleared() = playback.close()

    /** Null if this phone was never paired, or was unpaired here. */
    private suspend fun removed(): Removed? {
        if (!store.wasPaired()) return null
        return Removed(store.serverUrl()?.let(::addressToType).orEmpty(), unsent = LocalStore.anyUnsent(app) || JournalQueue.read(app).isNotEmpty())
    }

    /** Unpaired, or removed on another device: the screen has nothing of the server's any more. */
    private suspend fun signedOut() {
        val removed = removed()
        if (screen !is Screen.Paired) return
        // It's sent once the phone is paired again.
        if (removed != null) saveTyped()
        settings.forget()
        draftTimer?.cancel()
        draftKept = null
        journalOpen = null
        settingsPage = null
        settingUp = false
        card = null
        lateNight = null
        tab = Tab.TODAY
        spot = CalendarSpot()
        loadingFar?.cancel()
        far = FarDays()
        loadingPast?.cancel()
        watchingJournal?.cancel()
        looking = HistorySpot()
        past = PastDays()
        journal = null
        journalFailed = false
        corrections = emptyMap()
        problems = emptyMap()
        playback.close()
        tasks = TaskEditing()
        noteTimer?.cancel()
        noteOpen = false
        note = ""
        noteSaved = ""
        pairError = null
        vpnHelp = false
        tryingAgain = false
        updater.stop()
        screen = Screen.Unpaired(removed)
    }

    fun unpair() {
        val pairing = (screen as? Screen.Paired)?.home?.pairing ?: return
        viewModelScope.launch {
            // One that's under way would bring things back.
            syncing?.cancel()
            // Here first, or the server's answer would read as removed on another device.
            SignOut.unpair(app)
            signedOut()
            // Out of reach, it stays in the server's list, and can be removed on another device.
            runCatching { api.deleteDevice(pairing, pairing.deviceId) }
        }
    }
}
