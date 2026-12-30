package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.cairn.android.Clock
import app.cairn.android.Connection
import app.cairn.android.Home
import app.cairn.android.Pairing
import app.cairn.android.api.model.Backups
import app.cairn.android.api.model.Leaves
import app.cairn.android.away
import app.cairn.android.canTryAgain
import app.cairn.android.settings.ServerFacts
import app.cairn.android.settings.SettingsPage
import app.cairn.android.status
import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

/**
 * This phone's connection to its server, the pages about that, and Disconnect. [facts]: null before
 * they're known, or from an older server. [unsent]: something here still waits to be sent.
 */
@Composable
fun ServerSettings(home: Home, facts: ServerFacts?, now: Instant, unsent: Boolean, actions: SettingsActions) = Column(verticalArrangement = Arrangement.spacedBy(T.Space4)) {
    StatusCard(home, facts, now, onTryAgain = if (home.pairing.homeOnly) actions.onTryAgain else actions.onCheck)
    val details = details(facts, home.pairing)
    val leaving = facts?.takeIf { it.saysWhatLeaves }
    if (leaving != null || details.isNotEmpty()) {
        Panel {
            if (leaving != null) {
                PageRow("What leaves your server", leaving.leavingNow, { actions.onGo(SettingsPage.LEAVES) }, Icons.Shield)
                RowDivider()
            }
            if (details.isNotEmpty()) PageRow("Details", details.mapNotNull { it.brief }.joinToString(", ").replaceFirstChar(Char::uppercase), { actions.onGo(SettingsPage.DETAILS) }, Icons.Info)
        }
    }
    Disconnect(unsent, actions.onDisconnect)
}

@Composable
private fun StatusCard(home: Home, facts: ServerFacts?, now: Instant, onTryAgain: () -> Unit) = Panel {
    val connection = home.connection
    StatusHead(if (home.away) Icons.WifiOff else Icons.Monitor, facts?.info?.name ?: "Your server", accent = !home.away) {
        StatusLine(
            if (connection is Connection.Ok && connection.atHome) "Connected over home Wi-Fi" else home.status,
            Modifier.semantics { liveRegion = LiveRegionMode.Polite },
            color = if (connection is Connection.Ok) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
    if (home.away) {
        Column(verticalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.padding(start = T.Space4, end = T.Space4, bottom = T.Space4)) {
            Text("Changes are saved on this phone and sent when it reaches the server again.", style = MaterialTheme.typography.bodyLarge.balanced, color = CairnTheme.colors.textSoft)
            if (home.canTryAgain) SecondaryButton("Try again", onTryAgain, Modifier.fillMaxWidth(), enabled = connection == Connection.Unreachable)
        }
    }
    RowDivider()
    FactRow("Last synced", home.source?.state?.lastReachedAt?.let { lastSynced(Instant.ofEpochMilli(it), now) } ?: "Not yet")
    facts?.backups?.let {
        RowDivider()
        FactRow("Last backup", it.last(now))
    }
}

/** At the end of the page. The question takes its button's place. */
@Composable
private fun Disconnect(unsent: Boolean, onDisconnect: () -> Unit) {
    var asking by rememberSaveable { mutableStateOf(false) }
    if (asking) {
        val lost = if (unsent) " What it hasn't sent yet is deleted." else ""
        Column(verticalArrangement = Arrangement.spacedBy(T.Space4)) {
            Text("Disconnect this phone? Connecting it again takes a new code.$lost", style = MaterialTheme.typography.bodyLarge.balanced)
            Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
                SecondaryButton("Yes", onDisconnect, Modifier.weight(1f))
                QuietButton("No", { asking = false })
            }
        }
    } else {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { QuietButton("Disconnect this phone", { asking = true }) }
    }
}

/** Something about the server. [brief]: how the row that opens the page mentions it. */
private class Detail(val title: String, val value: String, val brief: String?)

private fun details(facts: ServerFacts?, pairing: Pairing) = listOfNotNull(
    facts?.let { Detail("Name", it.info.name, null) },
    facts?.let { Detail("Version", it.info.version, "version") },
    pairing.serverUrl?.let { Detail("Address", it, "address") } ?: facts?.syncsOn?.let { Detail("Phones sync on", it, "network") },
    facts?.diskEncrypted?.let { Detail("Disk encryption", onOrOff(it), "disk encryption") },
)

@Composable
fun ServerDetails(facts: ServerFacts?, pairing: Pairing) = SettingsList {
    item {
        Panel {
            details(facts, pairing).forEachIndexed { n, it ->
                if (n > 0) RowDivider()
                FactRow(it.title, it.value)
            }
        }
    }
}

/** What leaves it now, of what this app has words for. */
private val ServerFacts.leaving get() = leaves.filter { it.on }

/** False when there's only more than this app has words for: it can't say anything true about that. */
private val ServerFacts.saysWhatLeaves get() = leaving.isNotEmpty() || !moreLeaves

/** "Google Calendar and 2 more" */
private val ServerFacts.leavingNow: String
    get() = when (leaving.size) {
        0 -> "Nothing"
        1, 2 -> leaving.joinToString(" and ") { it.id.title }
        else -> "${leaving[0].id.title} and ${leaving.size - 1} more"
    }

@Composable
fun WhatLeaves(server: ServerFacts) = SettingsList {
    item {
        val stays = "Check-ins, journal entries, tasks and history stay on your computer and your devices."
        val leaving = server.leaving
        Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
            Panel {
                leaving.forEachIndexed { n, it ->
                    if (n > 0) RowDivider()
                    PanelRow(it.id.title, it.id.about, Modifier.semantics(mergeDescendants = true) {})
                }
                if (leaving.isEmpty()) PanelRow("Nothing", stays, Modifier.semantics(mergeDescendants = true) {}, Icons.Shield)
            }
            if (leaving.isNotEmpty() && !server.moreLeaves) FieldLabel("Nothing else is sent. $stays")
        }
    }
}

private fun onOrOff(on: Boolean) = if (on) "On" else "Off"

/** Null when phones can't. */
private val ServerFacts.syncsOn: String?
    get() = listOfNotNull(
        "Home Wi-Fi".takeIf { homeNetwork },
        "Tailscale".takeIf { leaves.any { it.id == Leaves.Id.TAILSCALE && it.on } },
    ).joinToString(" and ").ifEmpty { null }

/** The phone syncs every minute while Cairn is open, and this doesn't change in between. */
private val JUST_NOW: Duration = Duration.ofMinutes(2)

private fun lastSynced(at: Instant, now: Instant) = if (Duration.between(at, now) < JUST_NOW) "Just now" else moment(at, now)

private fun Backups.last(now: Instant): String {
    if (state == Backups.State.OFF) return "Off"
    return moment(Instant.parse(lastAt ?: return "None yet"), now)
}

/** "8:40 AM", "Yesterday, 8:00 PM", then "Thu, Dec 10, 8:00 PM". */
private fun moment(at: Instant, now: Instant) =
    listOfNotNull(dayBefore(at, now, headerDate)?.replaceFirstChar(Char::uppercase), Clock.time(at.toString())).joinToString(", ")

/** "backed up yesterday", for the list of pages. Null while it's off or there's none. */
fun Backups.briefly(now: Instant): String? {
    val at = lastAt?.takeIf { state != Backups.State.OFF } ?: return null
    return "backed up ${dayBefore(Instant.parse(at), now, monthAndDay) ?: "today"}"
}

private val monthAndDay = DateTimeFormatter.ofPattern("MMM d", Locale.US)

/**
 * "yesterday", or the date as [earlier] has it. Null for today. The days are the calendar's: next to a
 * time of day, Cairn's own would read wrong before 5:00 AM.
 */
private fun dayBefore(at: Instant, now: Instant, earlier: DateTimeFormatter): String? {
    val zone = ZoneId.systemDefault()
    val date = at.atZone(zone).toLocalDate()
    val today = now.atZone(zone).toLocalDate()
    return when (date) {
        today -> null
        today.minusDays(1) -> "yesterday"
        else -> date.format(earlier)
    }
}

private val Leaves.Id.title: String
    get() = when (this) {
        Leaves.Id.GOOGLE_CALENDAR -> "Google Calendar"
        Leaves.Id.CLAUDE -> "Claude"
        Leaves.Id.TAILSCALE -> "Tailscale"
        Leaves.Id.OFFSITE_BACKUP -> "Off-site backup"
    }

/** What of the data goes there. */
private val Leaves.Id.about: String
    get() = when (this) {
        Leaves.Id.GOOGLE_CALENDAR -> "Events you add or change."
        Leaves.Id.CLAUDE -> "What you capture with Unpack."
        Leaves.Id.TAILSCALE -> "Which of your devices connect, and when. It can't read what they send."
        Leaves.Id.OFFSITE_BACKUP -> "The encrypted backups. They don't open without the key."
    }
