package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import app.cairn.android.Clock
import app.cairn.android.Connection
import app.cairn.android.Home
import app.cairn.android.Updating
import app.cairn.android.api.model.Backups
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.settings.CHECKINS
import app.cairn.android.settings.SettingsPage
import app.cairn.android.settings.SettingsView
import app.cairn.android.settings.asks
import app.cairn.android.settings.canConnectCalendar
import app.cairn.android.settings.dayEnds
import app.cairn.android.quietLine
import app.cairn.android.status
import app.cairn.android.ui.CairnTokens as T
import java.time.Instant

class SettingsActions(
    val onGo: (SettingsPage) -> Unit,
    val onBack: () -> Unit,
    val onChange: (SettingsChanges) -> Unit,
    val onAddBasic: (label: String) -> Unit,
    val onChangeBasic: (id: String, changes: BasicChanges) -> Unit,
    /** All of them, in their new order. */
    val onOrderBasics: (ids: List<String>) -> Unit,
    val onChangeCalendar: (id: String, changes: CalendarChanges) -> Unit,
    /** Starts its download on the PC, or goes on with it. */
    val onDownloadExtra: (ExtraId) -> Unit,
    /** Stops that, or turns it off. */
    val onRemoveExtra: (ExtraId) -> Unit,
    /** Keeps [SettingsView.downloads] up to date while one of them moves, until it's cancelled. */
    val onFollowDownloads: suspend () -> Unit,
    val onRemoveDevice: (id: String) -> Unit,
    val onAddDevice: () -> Unit,
    val onProblemShown: () -> Unit,
    val phone: PhoneActions,
    val onCheck: () -> Unit,
    val onDisconnect: () -> Unit,
    /** Looks for the PC on the Wi-Fi that the phone is on. */
    val onTryAgain: () -> Unit,
    val onUpdate: () -> Unit,
)

/** Behind the gear (SPEC 4.13): a list of pages, and each of them. [unsent]: something here still waits to be sent. */
@Composable
fun SettingsScreen(page: SettingsPage, home: Home, view: SettingsView, now: Instant, unsent: Boolean, actions: SettingsActions, updating: Updating = Updating.Idle) = Box(Modifier.fillMaxSize()) {
    BackHandler(onBack = actions.onBack)
    // Kept here, so Back from a page finds the list where it was.
    val list = rememberLazyListState()
    AnimatedContent(page, transitionSpec = swap, modifier = Modifier.fillMaxSize(), label = "page") { shown ->
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Top))) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = T.Space1, vertical = T.Space2)) {
                QuietIconButton(Icons.ArrowLeft, "Back", actions.onBack)
                Text(shown.title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            }
            // The server's own page says it in its card.
            if (shown != SettingsPage.PHONE && shown != SettingsPage.SERVER) Away(home, view, now)
            when (shown) {
                SettingsPage.LIST -> Pages(home, view, now, updating, actions, list)
                SettingsPage.DAY -> Known(view.day, view) { DaySettings(it, actions) }
                SettingsPage.REASONS -> Known(view.day, view) { ReasonsPage(it.lateNightReasons.orEmpty(), actions.onChange) }
                SettingsPage.TIME_ZONE -> Known(view.day, view) { day ->
                    TimeZonePage(day.timezone, view.zones) {
                        if (it != day.timezone) actions.onChange(SettingsChanges(timezone = it))
                        actions.onBack()
                    }
                }
                SettingsPage.BASICS -> Known(view.basics, view) { BasicsSettings(it, actions) }
                SettingsPage.CALENDAR -> Known(view.calendars, view) { CalendarSettings(it, home.server?.name ?: "the PC", actions.onChangeCalendar) }
                SettingsPage.JOURNAL -> Known(view.downloads?.takeIf { it.all.isNotEmpty() }, view) { JournalSettings(it, home.server?.name ?: "the PC", actions) }
                SettingsPage.PHONE -> SettingsList { item { PhoneSetup(home.phone, home.pairing, actions.phone) } }
                SettingsPage.DEVICES -> Known(view.devices, view) { DevicesSettings(it, home.pairing, view.code, now, actions) }
                SettingsPage.SERVER -> SettingsList { item { ServerSettings(home, view.server?.facts, now, unsent, actions) } }
                SettingsPage.LEAVES -> Known(view.server?.facts, view) { WhatLeaves(it) }
                SettingsPage.DETAILS -> ServerDetails(view.server?.facts, home.pairing)
            }
        }
    }
    Toast(
        view.problem,
        view.problem?.text.orEmpty(),
        onGone = actions.onProblemShown,
        modifier = Modifier.align(Alignment.BottomCenter).safeDrawingPadding().padding(bottom = T.Space4),
    )
}

/** The server couldn't be asked, so this is what the phone has. */
@Composable
private fun Away(home: Home, view: SettingsView, now: Instant) {
    if (!view.failed) return
    val away = if (home.pairing.homeOnly) quietLine(home.source?.state?.lastReachedAt, now) else "Can't reach Cairn"
    away?.let { Box(Modifier.padding(horizontal = T.Space4)) { FieldLabel(it) } }
}

/** Below what's on a page: the phone's own bar or the keyboard, and some room. */
private val clearOfTheBar @Composable get() = T.Space6 + WindowInsets.safeDrawing.only(WindowInsetsSides.Bottom).asPaddingValues().calculateBottomPadding()

/** What's on a page, which scrolls clear of what's at the bottom. */
@Composable
fun SettingsList(state: LazyListState = rememberLazyListState(), content: LazyListScope.() -> Unit) = LazyColumn(
    state = state,
    modifier = Modifier.fillMaxSize(),
    contentPadding = PaddingValues(
        start = T.Space4,
        end = T.Space4,
        top = T.Space3,
        bottom = clearOfTheBar,
    ),
    content = content,
)

/** Settings that belong together, under a title. */
@Composable
fun Group(title: String, content: @Composable ColumnScope.() -> Unit) =
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(bottom = T.Space5)) {
        Box(Modifier.semantics { heading() }) { Overline(title) }
        content()
    }

/** A page of settings that aren't here before they've been fetched once. */
@Composable
private fun <V : Any> Known(settings: V?, view: SettingsView, page: @Composable (V) -> Unit) {
    if (settings != null) page(settings) else Box(Modifier.padding(horizontal = T.Space4, vertical = T.Space3)) { FieldLabel(if (view.failed) "Not on this phone" else "Loading…") }
}

/** A page in the list, with how it stands. */
private class Entry(val page: SettingsPage, val icon: ImageVector, val about: String?)

@Composable
private fun Pages(home: Home, view: SettingsView, now: Instant, updating: Updating, actions: SettingsActions, list: LazyListState) = SettingsList(list) {
    item {
        val shared = listOfNotNull(
            Entry(SettingsPage.DAY, Icons.Clock, view.day?.about),
            Entry(SettingsPage.BASICS, Icons.CheckSquare, view.basics?.count { it.active }?.let { if (it == 0) "None on" else "$it each day" }),
            Entry(SettingsPage.CALENDAR, Icons.Calendar, view.calendars?.about).takeIf { home.server?.canConnectCalendar ?: home.extras.calendar },
            Entry(SettingsPage.JOURNAL, Icons.Journal, view.downloads?.about).takeIf { home.server?.run { voiceAvailable == true || keyPointsAvailable == true } == true },
        )
        val own = listOf(
            Entry(SettingsPage.PHONE, Icons.Phone, home.phone.about),
            Entry(SettingsPage.DEVICES, Icons.Devices, view.devices?.size?.let { if (it == 1) "1 device" else "$it devices" }),
            Entry(SettingsPage.SERVER, Icons.Server, home.serverLine(view.server?.facts?.backups, now)),
        )
        Column(verticalArrangement = Arrangement.spacedBy(T.Space4)) {
            for (entries in listOf(shared, own)) {
                Panel {
                    entries.forEachIndexed { n, it ->
                        if (n > 0) RowDivider()
                        PageRow(it.page.title, it.about, { actions.onGo(it.page) }, it.icon)
                    }
                }
            }
            AppVersionPanel(home.app, updating, actions.onUpdate, actions.phone.onSecurity)
        }
    }
}

/** "Connected · backed up yesterday" */
private fun Home.serverLine(backups: Backups?, now: Instant) =
    listOfNotNull(status, backups?.briefly(now)?.takeIf { connection is Connection.Ok }).joinToString(" · ")

/** "4 check-ins · day ends at 5:00 AM" */
private val Settings.about: String
    get() {
        val asked = CHECKINS.count { (slot) -> asks(slot) }
        val checkins = when (asked) {
            0 -> "Check-ins off"
            1 -> "1 check-in"
            else -> "$asked check-ins"
        }
        return "$checkins · day ends at ${dayEnds.format(Clock.format)}"
    }

private val CalendarStatus.about: String
    get() = when (val shown = calendars.count { it.selected }) {
        else if !connected -> "Not connected"
        0 -> "None shown"
        1 -> "1 calendar"
        else -> "$shown calendars"
    }
