package app.cairn.android

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.activity.viewModels
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import app.cairn.android.checkin.Notifications
import app.cairn.android.history.HistoryView
import app.cairn.android.journal.JournalService
import app.cairn.android.settings.LocalExtras
import app.cairn.android.settings.SettingsPage
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DayView
import app.cairn.android.ui.CalendarActions
import app.cairn.android.ui.CalendarScreen
import app.cairn.android.ui.CairnTheme
import app.cairn.android.ui.CardActions
import app.cairn.android.ui.ConnectProblem
import app.cairn.android.ui.EntriesScreen
import app.cairn.android.ui.Framed
import app.cairn.android.ui.HistoryActions
import app.cairn.android.ui.HistoryScreen
import app.cairn.android.ui.JournalActions
import app.cairn.android.ui.JournalSaved
import app.cairn.android.ui.JournalScreen
import app.cairn.android.ui.JournalState
import app.cairn.android.ui.LateNightScreen
import app.cairn.android.ui.MainScreen
import app.cairn.android.ui.NewVersion
import app.cairn.android.ui.UpdateActions
import app.cairn.android.ui.UpdateLine
import app.cairn.android.ui.Notice
import app.cairn.android.ui.PairScreen
import app.cairn.android.ui.PhoneActions
import app.cairn.android.ui.PhoneConnect
import app.cairn.android.ui.PhoneGet
import app.cairn.android.ui.PhoneInstalled
import app.cairn.android.ui.QuietButton
import app.cairn.android.ui.SettingsActions
import app.cairn.android.ui.SettingsScreen
import app.cairn.android.ui.SetupScreen
import app.cairn.android.ui.SheetActions
import app.cairn.android.ui.Tab
import app.cairn.android.ui.TaskActions
import app.cairn.android.ui.TodayActions
import app.cairn.android.ui.TodayScreen
import app.cairn.android.ui.TodayStatus
import app.cairn.android.ui.VpnHelp
import app.cairn.android.ui.WritingPage
import java.time.Instant
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.launch

class MainActivity : ComponentActivity() {
    private val viewModel: AppViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Always dark, whatever the phone's own theme, so the status bar's icons stay light.
        enableEdgeToEdge(SystemBarStyle.dark(Color.TRANSPARENT), SystemBarStyle.dark(Color.TRANSPARENT))
        Notifications.createChannels(this)
        JournalService.createChannel(this)
        openCheckin(intent)
        // Not again when the screen turns, or from the list of recent apps: that code was used, and a recording is over.
        if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) {
            openPart(intent)
            handleLink(intent)
        }
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                viewModel.opened()
                viewModel.keepSynced()
            }
        }
        lifecycleScope.launch {
            // Android's question before it installs an update, once the app is in front.
            repeatOnLifecycle(Lifecycle.State.RESUMED) {
                InstallReceiver.question.filterNotNull().collect {
                    InstallReceiver.question.value = null
                    open(it)
                }
            }
        }
        setContent {
            CairnTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
                    when (val screen = viewModel.screen) {
                        Screen.Loading -> Unit
                        is Screen.Unpaired -> Unpaired(screen.removed)
                        is Screen.Paired -> CompositionLocalProvider(LocalExtras provides screen.home.extras) { Paired(screen.home) }
                    }
                    Notice(viewModel.notice, viewModel::noticeShown, viewModel::openFromNotice)
                }
            }
        }
    }

    @Composable
    private fun Unpaired(removed: Removed?) {
        val link = viewModel.link
        val ask = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission(), viewModel::askedForNetwork)
        val connect = { if (viewModel.mayConnect) viewModel.connect() else ask.launch(localNetwork) }
        when {
            link != null && viewModel.connectProblem == ConnectProblem.VPN -> {
                BackHandler(enabled = !viewModel.pairing, onBack = viewModel::connectLater)
                VpnHelp(connected = false, viewModel.pairing, connect, viewModel::connectLater)
            }
            link != null -> {
                BackHandler(enabled = !viewModel.pairing, onBack = viewModel::leaveLink)
                PhoneConnect(
                    link.name,
                    asks = !viewModel.mayConnect,
                    viewModel.pairing,
                    viewModel.connectProblem,
                    connect,
                    viewModel::leaveLink,
                    onAllow = { open(appInfo) },
                )
            }
            removed != null || viewModel.typing -> {
                BackHandler(enabled = removed == null) { viewModel.type(false) }
                Framed { PairScreen(removed, viewModel.pairing, viewModel.pairError, viewModel::pair) }
            }
            justInstalled -> {
                val browser = remember { browser() }
                PhoneInstalled(onBrowser = browser?.let { { open(it) } }, onType = { viewModel.type(true) })
            }
            else -> PhoneGet(onType = { viewModel.type(true) })
        }
    }

    @Composable
    private fun Paired(home: Home) {
        val now by produceState(Instant.now(), home) {
            while (true) {
                value = Instant.now()
                delay(CLOCK_EVERY_MS)
            }
        }
        val late = viewModel.lateNight
        val settingsPage = viewModel.settingsPage
        val open = viewModel.journalOpen
        when {
            open is OpenJournal.Recording -> JournalScreen(onClose = viewModel::closeJournal, onWrite = viewModel::writeEntry)
            open is OpenJournal.Writing ->
                if (open.saved) JournalSaved(viewModel::closeJournal) else WritingPage(open.text, viewModel::typeEntry, viewModel::saveEntry, viewModel::discardEntry)
            late != null -> {
                BackHandler(onBack = viewModel::hideLateNight)
                LateNightScreen(
                    time = Clock.time(now.toString()),
                    answeredYes = late.answered,
                    reasons = home.lateNightReasons,
                    onAnswer = viewModel::answerLateNight,
                )
            }
            viewModel.vpnHelp -> {
                BackHandler(onBack = viewModel::closeVpnHelp)
                VpnHelp(connected = true, busy = home.connection == Connection.Checking, viewModel::tryAgain, viewModel::closeVpnHelp)
            }
            settingsPage != null -> Settings(settingsPage, home, now)
            viewModel.settingUp -> SetupScreen(home.phone, home.pairing, rememberPhoneActions(), viewModel::doneSettingUp)
            home.source == null -> Framed {
                Text(if (home.connection == Connection.Checking) "Syncing…" else syncLine(home, now) ?: "Nothing synced yet")
                QuietButton("Settings", onClick = { viewModel.openSettings() })
            }
            else -> {
                val recording by JournalService.recordingSince.collectAsState()
                val entries = viewModel.waiting
                val day = remember(home.source, now) { DayView.of(home.source, now) }
                val status = TodayStatus(
                    sync = syncLine(home, now),
                    homeOnly = home.pairing.homeOnly,
                    alerts = home.alerts.map { it.message },
                    setupNeeded = home.checkinsOn && !home.phone.setUp,
                    entriesWaiting = entries.size,
                    goalsFolded = home.source.state.goalsFolded,
                    repeatingOpen = home.source.state.repeatingOpen,
                    backlogFolded = home.source.state.backlogFolded(day.date),
                )
                val editing = viewModel.tasks
                val install = rememberUpdate()
                val update = remember(install) { UpdateActions(install, viewModel::updateLater, ::openSecurity) }
                // Not next to an entry that's being edited: installing it closes the app, and the edit would be lost.
                val newer = home.app.newer?.takeIf { !home.app.later && viewModel.corrections.isEmpty() }
                MainScreen(
                    viewModel.tab,
                    viewModel::showTab,
                    day.date,
                    home.source.calendars,
                    editing,
                    tasks,
                    viewModel::openJournal,
                    recording = recording != null,
                    deeper = viewModel.deeper,
                    news = newer?.let { { UpdateLine(NewVersion(it.version, viewModel.updater.state), update) } },
                ) { tab, bottom ->
                    when (tab) {
                        Tab.TODAY -> TodayScreen(day, viewModel.card, status, editing.asking, today, viewModel.note, bottom, viewModel.toTop)
                        Tab.CALENDAR -> {
                            val spot = viewModel.spot
                            val far = viewModel.far
                            val view = remember(home.source, now, spot, far) { CalendarView.of(home.source, spot, now, far.days) }
                            CalendarScreen(view, status, editing.asking, calendar, bottom, far.failed, viewModel.calendarToTop)
                        }
                        Tab.JOURNAL, Tab.HISTORY -> {
                            val looking = viewModel.looking
                            val past = viewModel.past
                            val kept = viewModel.journal
                            val view = remember(home.source, day.date, looking, past, kept) { HistoryView.of(past, kept?.entries, home.source, looking, day.date, kept?.notes) }
                            val journal = JournalState(entries, viewModel.playback.heard, viewModel.deleting, viewModel.problems, viewModel.corrections[tab])
                            fun sync(at: Long?, failed: Boolean) = syncLine(home, now, at = at, failed = failed || home.connection == Connection.Unreachable)
                            if (tab == Tab.JOURNAL) {
                                val failed = viewModel.journalFailed
                                EntriesScreen(view, journal, sync(kept?.at, failed), history.journal, history.onSettings, viewModel::writeEntry, bottom, failed, onVoice.takeIf { home.server?.voiceAvailable == true })
                            } else {
                                HistoryScreen(view, journal, status.copy(sync = sync(past.at, past.failed)), history, bottom, past.failed)
                            }
                        }
                    }
                }
            }
        }
    }

    private val tasks by lazy {
        TaskActions(
            onTick = viewModel::tickTask,
            onOpen = viewModel::openTask,
            onRolled = viewModel::answerRolled,
            onUndo = viewModel::undoDelete,
            onDeleted = viewModel::forgetDeleted,
            onStartAdding = viewModel::startAdding,
            onAdd = viewModel::add,
            onStopAdding = viewModel::stopAdding,
            onAdded = viewModel::forgetAdded,
            sheet = SheetActions(onChange = viewModel::editTask, onClose = viewModel::closeTask, onCancel = viewModel::closeSheets),
            onOpenEvent = viewModel::openEvent,
            onCloseEvent = viewModel::closeEvent,
        )
    }

    private val calendar by lazy {
        CalendarActions(
            onGo = viewModel::goTo,
            onHideWork = viewModel::hideWork,
            onSettings = { viewModel.openSettings() },
            tasks = tasks,
        )
    }

    private val history by lazy {
        HistoryActions(
            onGo = viewModel::look,
            onShowWork = viewModel::showPastWork,
            onMood = viewModel::correctMood,
            onBasic = viewModel::tickPast,
            onSettings = { viewModel.openSettings() },
            journal = JournalActions(
                onPlay = viewModel.playback::toggle,
                onSeek = viewModel.playback::seek,
                onLeave = viewModel.playback::pause,
                onRetranscribe = viewModel::retranscribe,
                onDelete = viewModel::deleteEntry,
                onDeleteWaiting = viewModel::deleteWaiting,
                onKeep = viewModel::keepClip,
                onDeleteClip = viewModel::deleteClip,
                onCorrect = viewModel::correct,
                onSave = viewModel::saveCorrection,
            ),
        )
    }

    private val onVoice = { viewModel.openSettings(SettingsPage.JOURNAL) }

    private val today by lazy {
        TodayActions(
            onSettings = { viewModel.openSettings() },
            onSetup = { viewModel.openSettings(SettingsPage.PHONE) },
            onBasic = viewModel::toggleBasic,
            onPick = viewModel::pickTask,
            onMove = viewModel::movePick,
            onFoldGoals = viewModel::foldGoals,
            onFoldRepeating = viewModel::foldRepeating,
            onFoldBacklog = viewModel::foldBacklog,
            onNote = viewModel::typeScratchNote,
            onNoteLeft = viewModel::leaveScratchNote,
            tasks = tasks,
            card = CardActions(
                onMood = viewModel::pickMood,
                onEnergy = viewModel::pickEnergy,
                onSkip = viewModel::skipCheckin,
                onNote = viewModel::editNote,
                onDone = viewModel::finishCheckin,
                onTalk = viewModel::talkAboutIt,
                voice = viewModel.voice,
            ),
        )
    }

    /** Installs the new version, after Android's page where Cairn may do that. */
    @Composable
    private fun rememberUpdate(): () -> Unit {
        val asking = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) {
            if (packageManager.canRequestPackageInstalls()) viewModel.update()
        }
        return remember(asking) {
            {
                if (packageManager.canRequestPackageInstalls()) {
                    viewModel.update()
                } else {
                    runCatching { asking.launch(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, thisApp)) }
                }
            }
        }
    }

    /** Each asks Android, or opens where it's allowed. */
    @Composable
    private fun rememberPhoneActions(): PhoneActions {
        val notificationSettings = remember { Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName) }
        val askForNotifications = rememberPermission(Manifest.permission.POST_NOTIFICATIONS) { notificationSettings }
        // Android 12 allows them from the start, and has no question for someone who turned them off.
        val notifications = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) askForNotifications else ({ open(notificationSettings) })
        val homeWifi = rememberPermission(localNetwork) { appInfo }
        val usage = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { viewModel.askedForUsage() }
        return remember(notifications, homeWifi, usage) {
            PhoneActions(
                onNotifications = notifications,
                onBattery = { open(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, thisApp), Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) },
                // On Cairn's own entry where the phone allows it, else the list.
                onUsage = { listOf(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS, thisApp), Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS)).firstOrNull { runCatching { usage.launch(it) }.isSuccess } },
                onAppInfo = { open(appInfo) },
                onNeverSleeping = {
                    // Samsung's own pages have no public names, so each has another after it.
                    open(
                        Intent("com.samsung.android.sm.ACTION_OPEN_CHECKABLE_LISTACTIVITY").setPackage(SAMSUNG_CARE).putExtra("activity_type", 2),
                        Intent("com.samsung.android.sm.ACTION_BATTERY").setPackage(SAMSUNG_CARE),
                        Intent(Intent.ACTION_POWER_USAGE_SUMMARY),
                        appInfo,
                    )
                },
                onVpn = { open(Intent(Settings.ACTION_VPN_SETTINGS)) },
                onSecurity = ::openSecurity,
                onHomeWifi = homeWifi,
                onWidget = { it.add(this) },
            )
        }
    }

    @Composable
    private fun Settings(page: SettingsPage, home: Home, now: Instant) {
        val actions = rememberSettingsActions(rememberUpdate())
        SettingsScreen(page, home, viewModel.settings.view, now, unsent = home.unsent > 0 || home.drafted || viewModel.waiting.isNotEmpty(), actions, viewModel.updater.state)
    }

    @Composable
    private fun rememberSettingsActions(install: () -> Unit): SettingsActions {
        val phone = rememberPhoneActions()
        return remember(phone, install) {
            SettingsActions(
                onGo = viewModel::goToSettings,
                onBack = viewModel::leaveSettingsPage,
                onChange = viewModel.settings::change,
                onAddBasic = viewModel.settings::addBasic,
                onChangeBasic = viewModel.settings::changeBasic,
                onOrderBasics = viewModel.settings::orderBasics,
                onChangeCalendar = viewModel.settings::changeCalendar,
                onDownloadExtra = viewModel.settings::downloadExtra,
                onRemoveExtra = viewModel.settings::removeExtra,
                onFollowDownloads = viewModel.settings::followDownloads,
                onRemoveDevice = viewModel.settings::removeDevice,
                onAddDevice = viewModel.settings::addDevice,
                onProblemShown = viewModel.settings::problemShown,
                phone = phone,
                onCheck = viewModel::check,
                onDisconnect = viewModel::unpair,
                onTryAgain = viewModel::tryAgain,
                onUpdate = install,
            )
        }
    }

    /**
     * Asks for a permission. Android no longer asks once it's been turned down twice: then
     * [otherwise] opens where it can still be allowed.
     */
    @Composable
    private fun rememberPermission(name: String, otherwise: () -> Intent): () -> Unit {
        var couldAsk by remember { mutableStateOf(false) }
        val asking = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { allowed ->
            if (!allowed && !couldAsk && !shouldShowRequestPermissionRationale(name)) open(otherwise())
            viewModel.refresh(sync = true)
        }
        return remember(asking) {
            {
                couldAsk = shouldShowRequestPermissionRationale(name)
                asking.launch(name)
            }
        }
    }

    /** Before Android 17 nothing asks for it. */
    private val localNetwork = Manifest.permission.ACCESS_LOCAL_NETWORK

    /** The code on the page that the app came from still works. */
    private val justInstalled get() = System.currentTimeMillis() - packageManager.getPackageInfo(packageName, 0).firstInstallTime < CODE_LASTS_MS

    /** Opens the browser as it was left. With an address it would open another page. */
    private fun browser(): Intent? {
        val page = Intent(Intent.ACTION_VIEW, Uri.parse("http://localhost")).addCategory(Intent.CATEGORY_BROWSABLE)
        val browser = packageManager.resolveActivity(page, PackageManager.MATCH_DEFAULT_ONLY)?.activityInfo?.packageName
        return browser?.let(packageManager::getLaunchIntentForPackage)
    }

    private val thisApp by lazy { Uri.fromParts("package", packageName, null) }
    private val appInfo get() = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, thisApp)

    private fun openSecurity() = open(Intent(Settings.ACTION_SECURITY_SETTINGS))

    /** The first of these the phone has. */
    private fun open(vararg screens: Intent) {
        screens.firstOrNull { runCatching { startActivity(it) }.isSuccess }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        openCheckin(intent)
        openPart(intent)
        handleLink(intent)
    }

    override fun onStop() {
        super.onStop()
        viewModel.left()
    }

    private fun openCheckin(intent: Intent) = viewModel.openedFor(intent.getStringExtra(EXTRA_SLOT), intent.getStringExtra(EXTRA_DATE))

    /** What a widget or the recording's notification opens. */
    private fun openPart(intent: Intent) {
        if (intent.getBooleanExtra(EXTRA_JOURNAL, false)) viewModel.openJournal()
        if (intent.getBooleanExtra(EXTRA_AGENDA, false)) viewModel.openAgenda()
    }

    private fun handleLink(intent: Intent) {
        if (intent.action == Intent.ACTION_VIEW) intent.dataString?.let(viewModel::openLink)
    }

    companion object {
        /** How often "in 24 min" and the day itself move on. */
        private const val CLOCK_EVERY_MS = 15_000L

        /** A pairing code's 10 minutes (PAIRING_CODE_TTL_MS in apps/server/src/devices.ts). */
        private const val CODE_LASTS_MS = 10 * 60_000L

        /** Device care, which has Samsung's battery settings. */
        private const val SAMSUNG_CARE = "com.samsung.android.lool"

        const val EXTRA_SLOT = "slot"
        const val EXTRA_DATE = "date"

        /** Opens the journal, to record or to type (the widget, the recording notification). */
        const val EXTRA_JOURNAL = "journal"

        /** Opens the calendar's agenda (the widget with the same name). */
        const val EXTRA_AGENDA = "agenda"
    }
}
