package app.cairn.android.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import app.cairn.android.journal.JournalService
import app.cairn.android.settings.LocalExtras
import app.cairn.android.voice.MAX_JOURNAL_SECONDS
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.filterNotNull
import app.cairn.android.ui.CairnTokens as T

/** How long "Saved" shows before going back. */
const val SAVED_MS = 600L

/** Shorter recordings are dropped without asking. */
private const val ASK_OVER_S = 5

/** The levels shown, the last three seconds of them. */
const val LEVELS = 30

/**
 * The journal (SPEC 4.9e): recording starts as it opens. Back leaves it recording, in the
 * notification; Stop and save saves the entry, which uploads when the server is reachable.
 * [onWrite] opens the page to type one instead.
 */
@Composable
fun JournalScreen(onClose: () -> Unit, onWrite: () -> Unit) {
    val context = LocalContext.current
    val voice = LocalExtras.current.voice
    val since by JournalService.recordingSince.collectAsState()
    val startFailed by JournalService.startFailed.collectAsState()
    var levels by remember { mutableStateOf(List(LEVELS) { 0f }) }
    var seconds by remember { mutableIntStateOf(0) }
    var silent by remember { mutableStateOf(false) }
    var began by remember { mutableStateOf(false) }
    var saved by remember { mutableStateOf(false) }
    var denied by remember { mutableStateOf(false) }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) JournalService.start(context) else denied = true
    }

    BackHandler(onBack = onClose)

    // Opened, not already recording: start. Reopened from the notification: carry on.
    LaunchedEffect(Unit) {
        if (JournalService.recordingSince.value != null) return@LaunchedEffect
        // It ended while the screen was turned, and there's nothing to start another with.
        if (!voice) return@LaunchedEffect onWrite()
        val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED
        if (granted) JournalService.start(context) else permission.launch(Manifest.permission.RECORD_AUDIO)
    }
    LaunchedEffect(since) {
        val start = since
        if (start == null) {
            // Stopped from the notification, or by itself at 30 minutes.
            if (began) saved = true
            return@LaunchedEffect
        }
        began = true
        JournalService.sounds.filterNotNull().collect {
            levels = levels.drop(1) + it.level
            silent = it.silent
            seconds = ((System.currentTimeMillis() - start) / 1000).toInt()
        }
    }
    if (saved) return JournalSaved(onClose)

    val instead = when {
        denied -> "Microphone access is off"
        startFailed && since == null -> "Couldn't use the microphone"
        else -> null
    }
    RecordingPage(
        seconds,
        levels,
        instead,
        on = since != null,
        silent = silent,
        onBack = onClose,
        onSave = {
            JournalService.stop(context)
            saved = true
        },
        onDiscard = {
            JournalService.cancel(context)
            onClose()
        },
        onWrite = {
            if (instead == null) JournalService.cancel(context)
            onWrite()
        },
    )
}

/** An entry is saved, spoken or typed. */
@Composable
fun JournalSaved(onClose: () -> Unit) {
    BackHandler(onBack = onClose)
    LaunchedEffect(Unit) {
        delay(SAVED_MS)
        onClose()
    }
    JournalFrame(onClose) { Text("Saved", style = MaterialTheme.typography.titleLarge) }
}

/** What's asked about before the recording goes. */
private enum class Leaving { DISCARD, WRITE }

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun RecordingPage(
    seconds: Int,
    /** How loud it has been, 0 to 1, newest last. */
    levels: List<Float>,
    /** Shown in place of the recording: why there is none. */
    instead: String?,
    /** False for the moment before it starts. */
    on: Boolean,
    /** The microphone gives no sound. */
    silent: Boolean,
    onBack: () -> Unit,
    onSave: () -> Unit,
    onDiscard: () -> Unit,
    /** It goes too, and an entry is typed instead. */
    onWrite: () -> Unit,
) {
    var asking by rememberSaveable { mutableStateOf<Leaving?>(null) }
    fun leave(how: Leaving) = if (how == Leaving.DISCARD) onDiscard() else onWrite()
    fun ask(how: Leaving) = if (seconds >= ASK_OVER_S) asking = how else leave(how)
    JournalFrame(
        onBack,
        below = {
            val how = asking
            val wide = Modifier.fillMaxWidth()
            when {
                instead != null -> SecondaryButton("Type instead", onWrite, wide.heightIn(min = 52.dp))
                how != null -> Ask("Discard the recording?", { leave(how) }, { asking = null }, Modifier.heightIn(min = 52.dp))
                else -> {
                    PrimaryButton("Stop and save", onSave, wide.heightIn(min = 52.dp), enabled = on)
                    // Under each other where the text is large.
                    FlowRow(wide, horizontalArrangement = Arrangement.SpaceEvenly) {
                        QuietButton("Discard", { ask(Leaving.DISCARD) }, tight = true)
                        QuietButton("Type instead", { ask(Leaving.WRITE) }, tight = true)
                    }
                }
            }
        },
    ) {
        if (instead != null) {
            Text(instead, style = MaterialTheme.typography.titleLarge)
            return@JournalFrame
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
            Box(Modifier.size(10.dp).background(T.Lantern, CircleShape))
            FieldLabel("Recording")
        }
        Text(clockTime(seconds), style = MaterialTheme.typography.headlineSmall.copy(fontSize = 44.sp, lineHeight = 52.sp, fontFeatureSettings = "tnum"))
        Levels(levels)
        // One text that changes, so nothing moves and a screen reader says it.
        Text(
            if (silent) NO_SOUND else "Stops by itself at ${MAX_JOURNAL_SECONDS / 60} minutes.",
            style = MaterialTheme.typography.bodyMedium.balanced,
            color = if (silent) CairnTheme.colors.attention else MaterialTheme.colorScheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
            modifier = if (silent) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier,
        )
    }
}

/** The journal's own page, with [content] a little above its middle. It doesn't move as the keyboard goes. */
@Composable
private fun JournalFrame(onBack: () -> Unit, below: (@Composable ColumnScope.() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) = Column(
    Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBars.union(WindowInsets.displayCutout)),
) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = T.Space1, vertical = T.Space2)) {
        QuietIconButton(Icons.ArrowLeft, "Back", onBack)
        Text("Journal", style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
    }
    Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = BiasAlignment(0f, -0.4f)) {
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(28.dp),
            modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = T.Space6),
            content = content,
        )
    }
    if (below != null) {
        Column(
            verticalArrangement = Arrangement.spacedBy(T.Space2),
            modifier = Modifier.padding(start = T.Space6, end = T.Space6, top = T.Space3, bottom = T.Space6),
            content = below,
        )
    }
}

/** Shows that it hears you: a bar for each moment, taller where it was louder. */
@Composable
private fun Levels(levels: List<Float>) {
    val color = MaterialTheme.colorScheme.primary
    Canvas(Modifier.size(width = 295.dp, height = 56.dp)) {
        val wide = 5.dp.toPx()
        val low = 6.dp.toPx()
        val high = 48.dp.toPx()
        levels.forEachIndexed { n, level ->
            val x = wide / 2 + (size.width - wide) * n / (levels.size - 1)
            // The round ends add a bar's width.
            val half = (low + (high - low) * level.coerceIn(0f, 1f) - wide) / 2
            drawLine(color, Offset(x, center.y - half), Offset(x, center.y + half), wide, StrokeCap.Round)
        }
    }
}
