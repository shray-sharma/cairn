package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.cairn.android.settings.NotSaved
import app.cairn.android.settings.SettingsPage
import app.cairn.android.ui.CairnTokens as T

/** Why connecting to the PC didn't work. */
enum class ConnectProblem(val text: String) {
    NOT_ALLOWED("Cairn needs that to find your PC. Allow it in Android's settings."),
    OLD_CODE("That code no longer works. Make a new one on the PC."),
    TOO_MANY("Too many attempts. Try again in 10 minutes."),
    UNREACHABLE("Can't reach your PC. The phone has to be on the same Wi-Fi."),
    /** [VpnHelp] says it instead. */
    VPN(""),
    OTHER("Couldn't connect. Try again."),
}

private val mainButton = Modifier.fillMaxWidth().heightIn(min = 52.dp)

/** A page of the way into the app: a title, what it's about, and the buttons at the bottom. */
@Composable
private fun WayIn(title: String, about: String, content: @Composable ColumnScope.() -> Unit, buttons: @Composable ColumnScope.() -> Unit) {
    val safe = WindowInsets.safeDrawing
    Column(Modifier.fillMaxSize().windowInsetsPadding(safe.only(WindowInsetsSides.Horizontal)).padding(horizontal = T.Space6)) {
        Column(
            verticalArrangement = Arrangement.spacedBy(T.Space6),
            modifier = Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .windowInsetsPadding(safe.only(WindowInsetsSides.Top).union(WindowInsets(top = 132.dp)))
                .padding(bottom = T.Space4),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                Text(title, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
                Text(about, style = MaterialTheme.typography.bodyLarge.balanced, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            content()
        }
        Column(
            verticalArrangement = Arrangement.spacedBy(T.Space1),
            modifier = Modifier.windowInsetsPadding(safe.only(WindowInsetsSides.Bottom).union(WindowInsets(bottom = 36.dp))).padding(top = T.Space3),
            content = buttons,
        )
    }
}

/** A line over whatever is open, clear of the tab bar. */
@Composable
fun Notice(notice: NotSaved?, onGone: () -> Unit, onOpen: (SettingsPage) -> Unit) = Box(
    contentAlignment = Alignment.BottomCenter,
    modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(start = T.Space4, end = T.Space4, bottom = 80.dp),
) {
    val page = notice?.open
    Toast(notice, notice?.text.orEmpty(), onGone, action = page?.let { "Open" }, onAction = { page?.let(onOpen) })
}

/** What a link from the PC would connect this phone to. [asks]: Android will ask about the network first. */
@Composable
fun PhoneConnect(pc: String, asks: Boolean, busy: Boolean, problem: ConnectProblem?, onConnect: () -> Unit, onCancel: () -> Unit, onAllow: () -> Unit) = WayIn(
    "Connect this phone",
    "Your entries stay on your phone and PC.",
    content = {
        Panel {
            Column(Modifier.padding(horizontal = T.Space4)) {
                Fact("Your PC", pc)
                RowDivider()
                Fact("Syncs on", "Home Wi-Fi")
            }
        }
        if (asks) FieldLabel("Android asks if Cairn can connect to devices on your network. That's how it finds your PC.")
        if (problem != null && !busy) {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                Problem(problem.text)
                if (problem == ConnectProblem.NOT_ALLOWED) Footer({}) { SecondaryButton("Open settings", onAllow) }
            }
        }
    },
) {
    PrimaryButton(if (busy) "Connecting…" else "Connect", onConnect, mainButton, enabled = !busy)
    QuietButton("Cancel", onCancel, Modifier.fillMaxWidth(), enabled = !busy)
}

@Composable
private fun Fact(title: String, value: String) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space4),
    modifier = Modifier.fillMaxWidth().semantics(mergeDescendants = true) {}.heightIn(min = 48.dp).padding(vertical = T.Space2),
) {
    FieldLabel(title)
    Text(value, style = MaterialTheme.typography.titleMedium, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
}

/** The app was just installed from the PC's page, which is still open in the browser. [onBrowser] is null where the browser isn't known. */
@Composable
fun PhoneInstalled(onBrowser: (() -> Unit)?, onType: () -> Unit) = WayIn(
    "Connect to your PC",
    "Go back to the page in your browser and tap Connect.",
    content = {
        Panel {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(T.Space4)) {
                Text("Can't find the page?", style = MaterialTheme.typography.titleMedium)
                FieldLabel("Scan the code on the PC again.")
            }
        }
    },
) {
    if (onBrowser != null) PrimaryButton("Open the browser", onBrowser, mainButton)
    QuietButton("Type the code instead", onType, Modifier.fillMaxWidth())
}

/** Where a phone starts that isn't connected yet. */
@Composable
fun PhoneGet(onType: () -> Unit) = WayIn(
    "Connect to your PC",
    "On the PC, open Settings > Devices and choose Add a device. Then scan the code with your camera.",
    content = {
        Panel {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(T.Space4)) {
                Text("No PC with Cairn yet?", style = MaterialTheme.typography.titleMedium)
                FieldLabel("Set it up there first. The phone connects to it.")
            }
        }
    },
) { SecondaryButton("Type the code instead", onType, mainButton) }

/** The phone is on the Wi-Fi, but a VPN keeps Cairn from the PC. [connected]: it was before, so changes wait. */
@Composable
fun VpnHelp(connected: Boolean, busy: Boolean, onTryAgain: () -> Unit, onLater: () -> Unit) = WayIn(
    "Can't reach your PC",
    "A VPN may be blocking your home network.",
    content = {
        Panel {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space4), modifier = Modifier.padding(T.Space4)) {
                Text("In the VPN app, do one of these:", style = MaterialTheme.typography.titleMedium)
                Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                    Bullet("Allow local network (LAN) access.")
                    Bullet("Leave Cairn out (split tunneling).")
                }
            }
        }
        if (connected) FieldLabel("Until then, everything works and is sent later.")
    },
) {
    PrimaryButton(if (busy) "Trying…" else "Try again", onTryAgain, mainButton, enabled = !busy)
    QuietButton("Later", onLater, Modifier.fillMaxWidth(), enabled = !busy)
}

@Composable
private fun Bullet(text: String) = Row(horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
    Text("•", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.clearAndSetSemantics {})
    Text(text, style = MaterialTheme.typography.bodyLarge.balanced)
}
