package app.cairn.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.dp
import app.cairn.android.history.ChartPoint
import app.cairn.android.history.Measure
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sign
import app.cairn.android.ui.CairnTokens as T

/** From the Awful line to the Great one. */
private val moodHeight = 88.dp
private val barsHeight = 40.dp
private val barsGap = T.Space3
private val faceSize = 18.dp

/** Where the days start, past the faces. */
private val plotStart = 28.dp

/** Dates along the bottom. */
private const val LABELS = 3

private val monthAndDay = DateTimeFormatter.ofPattern("MMM d", Locale.US)
private val monthAndYear = DateTimeFormatter.ofPattern("MMM yyyy", Locale.US)

/**
 * Mood as a line over its range, and [measure] as bars under it on the same days or weeks (Chart
 * README). A tap or a finger moved across it picks one, and its values are for whoever shows this.
 */
@Composable
fun MoodChart(
    points: List<ChartPoint>,
    measure: Measure,
    picked: Int?,
    /** What [picked] says, for a screen reader. */
    said: String,
    onPick: (Int?) -> Unit,
    modifier: Modifier = Modifier,
) {
    val accent = MaterialTheme.colorScheme.primary
    val surface = MaterialTheme.colorScheme.surfaceContainer
    val colors = CairnTheme.colors
    val text = rememberTextMeasurer()
    val label = MaterialTheme.typography.bodySmall.copy(color = colors.textSubtle)
    // Large text needs more room under the bars.
    val labels = with(LocalDensity.current) { label.lineHeight.toDp() } + T.Space2
    val dates = if (points.size > 1 && points.first().date.plusYears(1) < points.last().date) monthAndYear else monthAndDay

    val current by rememberUpdatedState(picked)
    val pick by rememberUpdatedState(onPick)
    fun Offset.point(width: Float, start: Float) = ((x - start) / ((width - start) / points.size)).toInt().coerceIn(points.indices)

    Canvas(
        modifier
            .fillMaxWidth()
            .height(moodHeight + faceSize + barsGap + barsHeight + labels)
            .semantics {
                contentDescription = "Mood"
                stateDescription = said
                progressBarRangeInfo = ProgressBarRangeInfo((picked ?: points.lastIndex).toFloat(), 0f..points.lastIndex.toFloat(), maxOf(points.size - 2, 0))
                setProgress { to -> pick(to.roundToInt().coerceIn(points.indices)); true }
            }
            .pointerInput(points) {
                detectTapGestures { at -> at.point(size.width.toFloat(), plotStart.toPx()).let { pick(if (it == current) null else it) } }
            }
            .pointerInput(points) {
                detectHorizontalDragGestures(onDragStart = { pick(it.point(size.width.toFloat(), plotStart.toPx())) }) { change, _ ->
                    pick(change.position.point(size.width.toFloat(), plotStart.toPx()))
                }
            },
    ) {
        val left = plotStart.toPx()
        val slot = (size.width - left) / points.size
        val top = faceSize.toPx() / 2
        val barsBottom = top + moodHeight.toPx() + faceSize.toPx() / 2 + barsGap.toPx() + barsHeight.toPx()
        fun x(n: Int) = left + slot * (n + 0.5f)
        fun y(mood: Double) = top + ((5 - mood) / 4).toFloat() * moodHeight.toPx()

        for (mood in listOf(5, 3, 1)) {
            val line = y(mood.toDouble())
            drawLine(colors.divider, Offset(left, line), Offset(size.width, line), 1.dp.toPx())
            translate(0f, line - faceSize.toPx() / 2) { face(mood, colored = true, width = faceSize.toPx()) }
        }
        if (picked != null) drawLine(colors.borderStrong, Offset(x(picked), 0f), Offset(x(picked), barsBottom), 1.dp.toPx())

        for (run in runs(points)) {
            fun line(value: (ChartPoint) -> Double) = run.map { Offset(x(it), y(value(points[it]))) }
            val high = line { it.mood!!.high }
            val low = line { it.mood!!.low }
            if (run.size == 1) {
                // With nothing either side to join it to, the day's range is a short bar.
                val half = barWidth(slot) / 2
                val range = Rect(high[0].x - half, high[0].y, high[0].x + half, low[0].y)
                drawRoundRect(accent.copy(alpha = 0.14f), range.topLeft, range.size, CornerRadius(3.dp.toPx()))
                drawCircle(accent, 2.5.dp.toPx(), line { it.mood!!.average }[0])
                continue
            }
            val band = Path().apply {
                moveTo(high[0].x, high[0].y)
                curve(high)
                lineTo(low.last().x, low.last().y)
                curve(low.asReversed())
                close()
            }
            drawPath(band, accent.copy(alpha = 0.14f))
            val average = line { it.mood!!.average }
            val path = Path().apply {
                moveTo(average[0].x, average[0].y)
                curve(average)
            }
            drawPath(path, accent, style = Stroke(2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
        }
        points.getOrNull(picked ?: -1)?.mood?.let {
            val at = Offset(x(picked!!), y(it.average))
            drawCircle(surface, 6.dp.toPx(), at)
            drawCircle(accent, 4.dp.toPx(), at)
        }

        val most = points.maxOf { it.value(measure) ?: 0.0 }
        points.forEachIndexed { n, point ->
            val value = point.value(measure)?.takeIf { it > 0 } ?: return@forEachIndexed
            val height = maxOf((value / most).toFloat() * barsHeight.toPx(), 2.dp.toPx())
            val half = barWidth(slot) / 2
            val corner = CornerRadius(minOf(3.dp.toPx(), half, height))
            val bar = RoundRect(x(n) - half, barsBottom - height, x(n) + half, barsBottom, topLeftCornerRadius = corner, topRightCornerRadius = corner)
            drawPath(Path().apply { addRoundRect(bar) }, if (n == picked) colors.textSubtle else colors.borderStrong)
        }

        for (n in points.indices step (points.size + LABELS - 1) / LABELS) {
            val date = text.measure(points[n].date.format(dates), label, maxLines = 1)
            val start = (x(n) - date.size.width / 2).coerceIn(0f, maxOf(size.width - date.size.width, 0f))
            drawText(date, topLeft = Offset(start, barsBottom + T.Space2.toPx()))
        }
    }
}

/** At most 14 dp, and a gap to the next. */
private fun DrawScope.barWidth(slot: Float) = min(14.dp.toPx(), slot * 0.7f)

/** The days in a row with a mood: one without breaks the line. */
private fun runs(points: List<ChartPoint>): List<List<Int>> {
    val out = mutableListOf<MutableList<Int>>()
    points.forEachIndexed { n, point ->
        when {
            point.mood == null -> Unit
            n > 0 && points[n - 1].mood != null -> out.last() += n
            else -> out += mutableListOf(n)
        }
    }
    return out
}

/** How steep the curve is at each point, for one that never goes above or below the points it joins (d3's curveMonotoneX). */
internal fun slopes(at: List<Offset>): List<Float> {
    val run = at.zipWithNext { a, b -> b.x - a.x }
    val rise = at.zipWithNext { a, b -> (b.y - a.y) / (b.x - a.x) }
    if (rise.isEmpty()) return at.map { 0f }
    if (rise.size == 1) return listOf(rise[0], rise[0])
    val inner = (1 until at.lastIndex).map { n ->
        val (a, b) = rise[n - 1] to rise[n]
        val mean = (a * run[n] + b * run[n - 1]) / (run[n - 1] + run[n])
        (sign(a) + sign(b)) * minOf(abs(a), abs(b), 0.5f * abs(mean))
    }
    return listOf((3 * rise.first() - inner.first()) / 2) + inner + (3 * rise.last() - inner.last()) / 2
}

/** On through [at], from its first point. */
private fun Path.curve(at: List<Offset>) {
    val slope = slopes(at)
    for (n in 1..at.lastIndex) {
        val (from, to) = at[n - 1] to at[n]
        val third = (to.x - from.x) / 3
        cubicTo(from.x + third, from.y + slope[n - 1] * third, to.x - third, to.y - slope[n] * third, to.x, to.y)
    }
}
