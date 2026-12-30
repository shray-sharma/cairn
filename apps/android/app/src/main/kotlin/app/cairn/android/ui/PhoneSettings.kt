package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.cairn.android.BatteryTip
import app.cairn.android.Pairing
import app.cairn.android.PhoneState
import app.cairn.android.settings.LocalExtras
import app.cairn.android.viaTailscale
import app.cairn.android.widget.HomeWidget
import app.cairn.android.ui.CairnTokens as T

/** Each opens where Android lets it be allowed. */
class PhoneActions(
    val onNotifications: () -> Unit,
    val onBattery: () -> Unit,
    val onUsage: () -> Unit,
    val onAppInfo: () -> Unit,
    /** Samsung's list of the apps that may keep running. */
    val onNeverSleeping: () -> Unit,
    val onVpn: () -> Unit,
    val onSecurity: () -> Unit,
    val onHomeWifi: () -> Unit,
    val onWidget: (HomeWidget) -> Unit,
)

/** What Cairn needs from Android, in the order it's listed. */
private enum class Need(val title: String, val about: String) {
    NOTIFICATIONS("Notifications", "Check-ins arrive as notifications."),
    BATTERY("Unrestricted battery", "Android won't close Cairn."),
    USAGE("Screen time", "Shows hours in History."),
    HOME_WIFI("Home Wi-Fi", "Syncs with the server directly at home."),
}

/** Null for what isn't needed here. */
private fun PhoneState.allows(need: Need): Boolean? = when (need) {
    Need.NOTIFICATIONS -> notifications
    Need.BATTERY -> battery
    Need.USAGE -> usage
    Need.HOME_WIFI -> homeWifi
}

private fun PhoneActions.allow(need: Need) = when (need) {
    Need.NOTIFICATIONS -> onNotifications()
    Need.BATTERY -> onBattery()
    Need.USAGE -> onUsage()
    Need.HOME_WIFI -> onHomeWifi()
}

/** For the list of pages: "Screen time isn't allowed yet". */
val PhoneState.about: String
    get() {
        val missing = Need.entries.filter { allows(it) == false }
        return when (missing.size) {
            0 -> "Everything is allowed"
            1 -> "${missing[0].title} ${if (missing[0] == Need.NOTIFICATIONS) "aren't" else "isn't"} allowed yet"
            else -> "${missing.size} things aren't allowed yet"
        }
    }

/** What Android has to allow, and Cairn's widgets (SPEC §6). */
@Composable
fun PhoneSetup(phone: PhoneState, server: Pairing, actions: PhoneActions) = Column {
    val (allowed, missing) = Need.entries.filter { phone.allows(it) != null }.partition { phone.allows(it) == true }
    if (missing.isNotEmpty()) {
        Group("Not allowed yet") {
            Rows(missing) { need -> PanelRow(need.title, need.about) { SecondaryButton("Allow", { actions.allow(need) }) } }
            if (phone.usageBlocked && !phone.usage) {
                // Android offers it in App info only after the switch was tapped once.
                FieldLabel("If Android says Controlled by Restricted Setting: tap that line once and close the message. Then open App info, tap the three dots, and Allow restricted settings.")
                Footer({}) { SecondaryButton("App info", actions.onAppInfo) }
            }
        }
    }
    if (allowed.isNotEmpty()) {
        Group("Allowed") {
            Rows(allowed) { need ->
                ControlRow(need.title, Modifier.semantics(mergeDescendants = true) {}) {
                    Icon(Icons.Check, contentDescription = "allowed", tint = CairnTheme.colors.accentStrong, modifier = Modifier.padding(end = T.Space1).size(18.dp))
                }
            }
        }
    }
    phone.batteryTip?.let { tip ->
        Group("Battery") {
            Panel {
                PanelRow("Keep Cairn running", tip.text) {
                    // Samsung's isn't in App info.
                    if (tip == BatteryTip.SAMSUNG) SecondaryButton("Open", actions.onNeverSleeping) else SecondaryButton("App info", actions.onAppInfo)
                }
            }
        }
    }
    if (viaTailscale(server.serverUrl)) {
        Group("Away from home") {
            Panel { PanelRow("Always-on VPN", "Turn it on for Tailscale, so Cairn also syncs away from home.") { SecondaryButton("Open", actions.onVpn) } }
        }
    } else if (server.homeOnly) {
        Group("Away from home") { FieldLabel("This phone syncs at home. To sync elsewhere too, open Settings > Devices on the PC.") }
    }
    val widgets = HomeWidget.entries.filter { (it in phone.widgets || phone.takesWidgets) && (it != HomeWidget.AGENDA || LocalExtras.current.calendar) }
    if (widgets.isNotEmpty()) {
        Group("Widgets") {
            Rows(widgets) { widget ->
                PanelRow(widget.label, widget.about) { if (widget in phone.widgets) Added() else SecondaryButton("Add", { actions.onWidget(widget) }) }
            }
        }
    }
}

/** A panel with a row for each. */
@Composable
private fun <R> Rows(all: List<R>, row: @Composable (R) -> Unit) = Panel {
    all.forEachIndexed { n, it ->
        if (n > 0) RowDivider()
        row(it)
    }
}

/** Nothing left to do about it. */
@Composable
private fun Added() = Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(end = T.Space1)) {
    Icon(Icons.Check, contentDescription = null, tint = CairnTheme.colors.accentStrong, modifier = Modifier.size(18.dp))
    Text("Added", style = MaterialTheme.typography.labelMedium, color = CairnTheme.colors.accentStrong)
}
