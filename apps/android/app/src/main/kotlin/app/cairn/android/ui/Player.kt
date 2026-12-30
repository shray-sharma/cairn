package app.cairn.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp
import app.cairn.android.voice.Heard
import app.cairn.android.voice.Recording
import app.cairn.android.voice.Sound
import kotlin.math.roundToInt
import kotlinx.coroutines.delay
import app.cairn.android.ui.CairnTokens as T

/** Fetching a recording says so once it takes this long. */
private const val SLOW_MS = 400L

/** "4:12" */
fun clockTime(seconds: Int) = "%d:%02d".format(seconds / 60, seconds % 60)

/** Play or pause, a track to skip along, and the time (ClipItem README). */
@Composable
fun Player(recording: Recording, state: JournalState, actions: JournalActions) {
    // Read here, so nothing around it is drawn again as it plays.
    val heard = state.heard[recording.id] ?: Heard()
    /** Where a finger on the track is, until it lets go. */
    var held by remember { mutableStateOf<Double?>(null) }
    var slow by remember(heard.sound) { mutableStateOf(false) }
    LaunchedEffect(heard.sound) {
        if (heard.sound != Sound.LOADING) return@LaunchedEffect
        delay(SLOW_MS)
        slow = true
    }
    val at = held ?: heard.at
    val time = listOf(at.toInt(), recording.seconds.roundToInt()).map(::clockTime)
    Row(verticalAlignment = Alignment.CenterVertically) {
        // The icon lines up with the words under it, and its touch target reaches past them.
        Box(Modifier.width(34.dp).wrapContentWidth(Alignment.End, unbounded = true)) {
            val still = heard.sound == Sound.STILL
            QuietIconButton(if (still) Icons.Play else Icons.Pause, if (still) "Play" else "Pause", { actions.onPlay(recording) }, tint = MaterialTheme.colorScheme.onSurface)
        }
        Track(at, recording.seconds, time.joinToString(" of "), { held = it }, { actions.onSeek(recording, it) }, Modifier.weight(1f))
        Text(
            if (slow) "Loading…" else time.joinToString(" / "),
            // Digits of one width, so the track doesn't move as it plays.
            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = T.Space3),
        )
    }
}

/** A tap goes there, and a finger moved along it when it lets go. */
@Composable
private fun Track(at: Double, length: Double, said: String, onHold: (Double?) -> Unit, onSeek: (Double) -> Unit, modifier: Modifier) {
    val fill = MaterialTheme.colorScheme.primary
    val hold by rememberUpdatedState(onHold)
    val seek by rememberUpdatedState(onSeek)
    var to by remember { mutableDoubleStateOf(0.0) }
    fun Offset.seconds(width: Int) = (x / width).coerceIn(0f, 1f) * length
    Canvas(
        modifier
            .height(T.SizeTouch)
            .semantics {
                contentDescription = "Position"
                stateDescription = said
                progressBarRangeInfo = ProgressBarRangeInfo(at.toFloat(), 0f..length.toFloat())
                setProgress { seconds ->
                    seek(seconds.toDouble())
                    true
                }
            }
            .pointerInput(length) { detectTapGestures { seek(it.seconds(size.width)) } }
            .pointerInput(length) {
                detectHorizontalDragGestures(
                    onDragEnd = {
                        seek(to)
                        hold(null)
                    },
                    onDragCancel = { hold(null) },
                ) { change, _ ->
                    to = change.position.seconds(size.width)
                    hold(to)
                }
            },
    ) {
        val thick = 4.dp.toPx()
        val ends = thick / 2
        fun line(part: Float, color: Color) =
            drawLine(color, Offset(ends, center.y), Offset(ends + (size.width - thick) * part, center.y), thick, StrokeCap.Round)
        line(1f, T.BgSunken)
        val part = if (length > 0) (at / length).coerceIn(0.0, 1.0).toFloat() else 0f
        if (part > 0) line(part, fill)
    }
}
