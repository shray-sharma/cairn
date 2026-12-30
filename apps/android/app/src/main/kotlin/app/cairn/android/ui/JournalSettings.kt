package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import app.cairn.android.api.model.ExtraDownload.Problem as Why
import app.cairn.android.api.model.ExtraDownload.State
import app.cairn.android.api.model.ExtraId
import app.cairn.android.settings.Downloads
import app.cairn.android.settings.ExtraOnPc
import app.cairn.android.settings.progress
import app.cairn.android.settings.space
import app.cairn.android.ui.CairnTokens as T

/** What's said about each of the downloads. */
private class Words(
    val name: String,
    val icon: ImageVector,
    val about: String,
    /** What it needs besides RAM and space. What keeps that small comes first. */
    val needs: List<Pair<String, String>>,
    /** Asked before it's removed. */
    val remove: String,
    val doesntRun: String,
    /** For a reason that's newer than this app. */
    val failed: String,
    /** For a state that's newer than this app. */
    val newer: String,
)

private val ExtraId.words
    get() = when (this) {
        ExtraId.VOICE -> Words(
            "Voice",
            Icons.Mic,
            "Say journal entries and check-in notes instead of typing them. Your PC turns them into text, and no one else gets them.",
            listOf("Graphics card" to "Not needed", "Languages" to "English and 24 other European ones"),
            "Remove voice? Entries and recordings stay.",
            "Voice doesn't run on your PC",
            "Voice couldn't be turned on",
            "Update Cairn on this phone to see how it stands.",
        )
        ExtraId.KEY_POINTS -> Words(
            "Key points",
            Icons.List,
            "The main points of each longer journal entry, in place of all its text. Your PC writes them, and no one else gets them.",
            listOf("Graphics card" to "Not needed", "Time" to "About a minute for each entry"),
            "Remove key points? The\u00A0ones written so far stay.",
            "Key points don't run on your PC",
            "Key points couldn't be turned on",
            "Update Cairn on this phone to see how they stand.",
        )
    }

/** Voice and key points, which are downloaded onto the [server]'s PC when someone wants them (SPEC 4.15). */
@Composable
fun JournalSettings(downloads: Downloads, server: String, actions: SettingsActions) {
    if (downloads.all.any { it.moves }) {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        // Started again as one begins to download, which is asked about more often than one that waits.
        LaunchedEffect(lifecycle, downloads.all.any { it.state == State.DOWNLOADING }) {
            lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { actions.onFollowDownloads() }
        }
    }
    val shown = ExtraId.entries.mapNotNull { id -> downloads[id]?.let { id to it } }
    SettingsList {
        itemsIndexed(shown, key = { _, (id) -> id }) { n, (id, extra) ->
            ExtraCard(extra, id.words, server, { actions.onDownloadExtra(id) }, { actions.onRemoveExtra(id) }, Modifier.padding(top = if (n == 0) 0.dp else T.Space4))
        }
    }
}

@Composable
private fun ExtraCard(extra: ExtraOnPc, words: Words, server: String, onDownload: () -> Unit, onRemove: () -> Unit, modifier: Modifier) = Panel(modifier) {
    val on = extra.state == State.ON
    // One node all along, so a screen reader hears it change.
    StatusHead(words.icon, words.name, accent = on, Modifier.semantics(mergeDescendants = true) { liveRegion = LiveRegionMode.Polite }, extra.stands) {
        if (extra.stands == null) StatusLine(words.newer)
    }
    when (extra.state) {
        State.OFF -> Off(extra, words, server, onDownload)
        State.DOWNLOADING -> Under { Downloading(extra, onRemove) }
        // The quiet button at its end brings room of its own.
        State.FAILED -> Under(T.Space1) { Stopped(extra.problem, words, onDownload, onRemove) }
        State.ON -> On(extra, words, onRemove)
        null -> {}
    }
}

/** Everything is there, and the PC unpacks it and tries it. */
private val ExtraOnPc.almost get() = done >= size

private val ExtraOnPc.stands
    get() = when (state) {
        State.OFF -> "Off"
        State.DOWNLOADING -> if (almost) "Almost ready" else "Downloading"
        State.FAILED -> "Stopped"
        State.ON -> "On"
        null -> null
    }

/** For the list of pages: "Voice on, key points off", or only what's under way or stopped. */
val Downloads.about: String?
    get() {
        val states = ExtraId.entries.mapNotNull { id -> this[id]?.state?.let { id.words.name.replace(' ', '\u00A0') to it } }
        val now = states.filter { (_, state) -> state == State.DOWNLOADING || state == State.FAILED }.ifEmpty { states }
        val parts = if (now.size > 1 && now.distinctBy { it.second }.size == 1) {
            listOf(now.joinToString(" and ") { it.first } to now.first().second)
        } else {
            now
        }
        return parts.joinToString(", ") { (name, state) ->
            val how = when (state) {
                State.OFF -> "off"
                State.DOWNLOADING -> "downloading"
                State.FAILED -> "stopped"
                State.ON -> "on"
            }
            "$name $how"
        }.lowercase().replaceFirstChar(Char::uppercase).ifEmpty { null }
    }

/** The rest of the card, under its head. */
@Composable
private fun Under(bottom: Dp = T.Space4, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.padding(start = T.Space4, end = T.Space4, bottom = bottom), verticalArrangement = Arrangement.spacedBy(14.dp), content = content)

@Composable
private fun Off(extra: ExtraOnPc, words: Words, server: String, onDownload: () -> Unit) {
    Under { Text(words.about, style = MaterialTheme.typography.bodyLarge.balanced, color = CairnTheme.colors.textSoft) }
    Facts(words.needs + listOf("RAM" to extra.ramWhile, "Download" to "${space(extra.size)}, once", "Space" to space(extra.disk)))
    RowDivider()
    Column(Modifier.padding(T.Space4), verticalArrangement = Arrangement.spacedBy(T.Space3)) {
        FieldLabel("Downloads on $server, not on this phone.")
        PrimaryButton("Download", onDownload, Modifier.fillMaxWidth())
    }
}

@Composable
private fun Downloading(extra: ExtraOnPc, onCancel: () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        ProgressBar("Download", (extra.done.toDouble() / extra.size).toFloat())
        // Digits of one width, so the words after them stay where they are.
        if (!extra.almost) Text(progress(extra.done, extra.size), style = MaterialTheme.typography.bodyLarge.copy(fontFeatureSettings = "tnum"))
        FieldLabel("It goes on when you close the app.")
    }
    SecondaryButton("Cancel", onCancel, Modifier.fillMaxWidth())
}

@Composable
private fun Stopped(why: Why?, words: Words, onDownload: () -> Unit, onCancel: () -> Unit) {
    Problem(
        when (why) {
            Why.OFFLINE -> "Your PC has no connection. It\u00A0goes on by itself once there is one."
            Why.NO_SPACE -> "Your PC's drive with Cairn's data is too full"
            Why.DAMAGED -> "The download was damaged"
            Why.GONE -> "These files have moved. Update\u00A0Cairn on the PC, then try again."
            Why.DOESNT_RUN -> words.doesntRun
            null -> words.failed
        },
    )
    Column {
        SecondaryButton("Try again", onDownload, Modifier.fillMaxWidth())
        QuietButton("Cancel", onCancel, Modifier.fillMaxWidth())
    }
}

@Composable
private fun On(extra: ExtraOnPc, words: Words, onRemove: () -> Unit) {
    var asking by rememberSaveable { mutableStateOf(false) }
    Facts(listOf("Space" to space(extra.disk), "RAM" to extra.ramWhile))
    RowDivider()
    if (asking) {
        Ask(
            words.remove,
            {
                // If the server refuses, it's on again with nothing asked.
                asking = false
                onRemove()
            },
            { asking = false },
            Modifier.padding(start = T.Space4, end = T.Space3, top = T.Space2, bottom = T.Space2),
        )
    } else {
        Box(Modifier.fillMaxWidth().padding(vertical = T.Space1), contentAlignment = Alignment.Center) { QuietButton("Remove", { asking = true }) }
    }
}

private val ExtraOnPc.ramWhile get() = "${space(ram)}, only while it works"

@Composable
private fun Facts(facts: List<Pair<String, String>>) {
    for ((title, value) in facts) {
        RowDivider()
        FactRow(title, value)
    }
}
