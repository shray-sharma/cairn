package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import app.cairn.android.AppVersion
import app.cairn.android.Updating
import app.cairn.android.ui.CairnTokens as T

/** [version] is ready, or being installed. */
data class NewVersion(val version: String, val updating: Updating = Updating.Idle)

class UpdateActions(
    val onUpdate: () -> Unit,
    val onLater: () -> Unit,
    /** To the phone's security settings, where something keeps an update out. */
    val onSecurity: () -> Unit,
)

/** Over the tab bar, on every tab: the PC has a newer version of the app. One line, so it stays out of the way. */
@Composable
fun UpdateLine(new: NewVersion, actions: UpdateActions) = Column(Modifier.padding(start = T.Space4, end = T.Space3, top = T.Space1, bottom = T.Space1)) {
    (new.updating as? Updating.Failed)?.let { Box(Modifier.padding(top = T.Space2)) { NotUpdated(it, actions.onSecurity) } }
    Footer({ Text("Cairn ${new.version} is ready.", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(vertical = T.Space1)) }) {
        UpdateButton(new.updating, actions.onUpdate)
        if (!new.updating.busy) QuietButton("Later", actions.onLater, tight = true)
    }
}

/** At the end of Settings: the app's version, with Update once the PC has a newer one. */
@Composable
fun AppVersionPanel(app: AppVersion, updating: Updating, onUpdate: () -> Unit, onSecurity: () -> Unit) {
    if (app.newer == null) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { FieldLabel("Cairn ${app.name}") }
        return
    }
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        Panel { PanelRow("Version", app.name) { UpdateButton(updating, onUpdate) } }
        (updating as? Updating.Failed)?.let { NotUpdated(it, onSecurity) }
    }
}

/** Why it wasn't installed, with the way to what may be keeping it out. */
@Composable
private fun NotUpdated(why: Updating.Failed, onSecurity: () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
) {
    Box(Modifier.weight(1f)) { Problem(why.text) }
    if (why.blocked) SecondaryButton("Open", onSecurity)
}

@Composable
private fun UpdateButton(updating: Updating, onUpdate: () -> Unit) {
    val label = when (updating) {
        is Updating.Downloading -> "${updating.percent}%"
        Updating.Installing -> "Installing…"
        Updating.Idle, is Updating.Failed -> "Update"
    }
    SecondaryButton(label, onUpdate, enabled = !updating.busy)
}

private val Updating.busy get() = this is Updating.Downloading || this == Updating.Installing
