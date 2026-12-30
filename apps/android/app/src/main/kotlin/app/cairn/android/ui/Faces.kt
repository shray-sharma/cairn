package app.cairn.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import app.cairn.android.ui.CairnTokens as T

// The mood faces (MoodPicker README): filled circles, gray until one is picked and then in its mood's color.

/** Moods and energy as words, 1 to 5 (owner's call, 2026-12-14: words, not numbers). */
val MoodWords = listOf("Awful", "Bad", "Meh", "Good", "Great")
val EnergyWords = listOf("Drained", "Low", "Okay", "Good", "High")

private val moodColors = listOf(T.Mood1, T.Mood2, T.Mood3, T.Mood4, T.Mood5)

// Drawn on a square of 32. The notification's are the same, in res/drawable/face_1.xml to face_5.xml.
private fun path(data: String) = PathParser().parsePathString(data).toPath()

private val mouths by lazy {
    listOf(
        "M9.6 24c1.9-5.4 10.9-5.4 12.8 0",
        "M10.2 22.6c2.7-3 8.9-3 11.6 0",
        "M10.8 21h10.4",
        "M10.2 19.8c2.7 3 8.9 3 11.6 0",
        "M9.6 18.6h12.8c-.5 3.6-3 5.7-6.4 5.7s-5.9-2.1-6.4-5.7z",
    ).map(::path)
}

/** Awful's eyes. The others have two dots. */
private val slantedEyes by lazy { path("M9 14.3l3.8-2M23 14.3l-3.8-2") }

/** A face [width] across, in its mood's color or gray. A small one has thicker lines. */
fun DrawScope.face(mood: Int, colored: Boolean, width: Float = size.width) = scale(width / 32, pivot = Offset.Zero) {
    val ink = if (colored) T.OnAccent else T.Text
    val line = Stroke(if (width < T.SizeTouch.toPx()) 2.6f else 2.2f, cap = StrokeCap.Round, join = StrokeJoin.Round)
    drawCircle(if (colored) moodColors[mood - 1] else T.BorderStrong, 16f, Offset(16f, 16f))
    if (mood == 1) drawPath(slantedEyes, ink, style = line) else for (x in listOf(10.9f, 21.1f)) drawCircle(ink, 1.75f, Offset(x, 13f))
    drawPath(mouths[mood - 1], ink, style = line)
    // Great's mouth is open.
    if (mood == 5) drawPath(mouths[mood - 1], ink)
}

/**
 * The 5 faces to pick from. They shrink below [maxSize] when the screen is narrow (large display
 * size), keeping a space-2 gap.
 */
@Composable
fun Faces(picked: Int?, onPick: (Int) -> Unit, maxSize: Dp = T.SizeFacePhone) = BoxWithConstraints {
    val size = minOf(maxSize, (maxWidth - T.Space2 * 4) / 5)
    Row(
        modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Mood" },
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        for (mood in 1..5) {
            val selected = picked == mood
            Box(
                Modifier
                    .size(size)
                    .drawBehind { face(mood, colored = selected) }
                    .clip(CircleShape)
                    .selectable(selected = selected, role = Role.Button) { onPick(mood) }
                    .semantics { contentDescription = MoodWords[mood - 1] },
            )
        }
    }
}

/** A small face where a mood is only shown. [gray] at the ends of a scale: nobody recorded those. */
@Composable
fun MoodFace(mood: Int, size: Dp, gray: Boolean = false) =
    Canvas(Modifier.requiredSize(size).semantics { contentDescription = MoodWords[mood - 1] }) { face(mood, colored = !gray) }
