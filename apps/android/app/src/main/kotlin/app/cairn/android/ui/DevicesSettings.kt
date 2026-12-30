package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.em
import app.cairn.android.Pairing
import app.cairn.android.addressToType
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.PairingCode
import java.time.Duration
import java.time.Instant
import app.cairn.android.ui.CairnTokens as T

/** The devices that can connect: removing one, and a code that connects another (SPEC 4.13). */
@Composable
fun DevicesSettings(devices: List<Device>, here: Pairing, code: PairingCode?, now: Instant, actions: SettingsActions) {
    // This phone first, then the newest.
    val shown = devices.sortedBy { it.id != here.deviceId }
    /** The id of the one that's to be removed, until that's answered. */
    var asking by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsList {
        itemsIndexed(shown, key = { _, device -> device.id }) { n, device ->
            Box(Modifier.animateItem().panelPart(first = n == 0, last = n == shown.lastIndex)) {
                val about = when (device.id) {
                    here.deviceId -> "This phone"
                    asking -> "Sign it out and remove it?"
                    else -> device.seen(now)
                }
                PanelRow(device.name, about) {
                    when (device.id) {
                        here.deviceId -> {}
                        asking -> {
                            SecondaryButton("Yes", {
                                asking = null
                                actions.onRemoveDevice(device.id)
                            })
                            QuietButton("No", { asking = null }, tight = true)
                        }
                        else -> QuietButton("Remove", { asking = device.id }, tight = true)
                    }
                }
            }
        }
        item("add") {
            Box(Modifier.animateItem().padding(top = T.Space4)) {
                when {
                    // The PC's address at home is no use on its own: its code to scan has the certificate too.
                    here.serverUrl == null -> FieldLabel("Add a phone on the PC, in Settings > Devices.")
                    code == null -> SecondaryButton("Add a device", actions.onAddDevice, Modifier.fillMaxWidth())
                    else -> NewDevice(addressToType(here.serverUrl), code)
                }
            }
        }
    }
}

/** What to type on the new device. */
@Composable
private fun NewDevice(address: String, code: PairingCode) = Panel {
    Column(verticalArrangement = Arrangement.spacedBy(T.Space4), modifier = Modifier.padding(T.Space4)) {
        Text("In Cairn on the new device, enter:", style = MaterialTheme.typography.bodyLarge.balanced)
        Labeled("Server") { Text(address, style = MaterialTheme.typography.titleMedium) }
        Labeled("Pairing code") { Text(code.code, style = MaterialTheme.typography.headlineSmall.copy(letterSpacing = 0.04.em)) }
        FieldLabel("Works once, for 10 minutes.")
    }
}

/** The same as in apps/web/src/time-text.ts. */
private fun Device.seen(now: Instant): String {
    val minutes = Duration.between(Instant.parse(lastActiveAt ?: return "Not seen yet"), now).toMinutes()
    val days = minutes / (24 * 60)
    return when {
        minutes < 1 -> "Seen just now"
        minutes < 60 -> "Seen $minutes min ago"
        days < 1 -> "Seen ${minutes / 60}h ago"
        days == 1L -> "Seen 1 day ago"
        else -> "Seen $days days ago"
    }
}
