package app.cairn.android.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.Placeholder
import androidx.compose.ui.text.PlaceholderVerticalAlign
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.history.DAY_FACTORS
import app.cairn.android.history.FactorMood
import app.cairn.android.history.GameTotal
import app.cairn.android.history.HistoryView
import app.cairn.android.history.MIN_DAYS
import app.cairn.android.history.basicFactors
import app.cairn.android.history.count
import app.cairn.android.history.dotted
import app.cairn.android.history.gameTotals
import app.cairn.android.history.minutesText
import app.cairn.android.history.moodByFactor
import app.cairn.android.history.word
import app.cairn.android.history.worthText
import app.cairn.android.ui.CairnTokens as T

/** What goes with mood, and the time spent in each game, over the chosen days (SPEC 4.12, 4.13). */
@Composable
fun Patterns(view: HistoryView, days: List<HistoryDay>, scroll: ScrollState, bottom: Dp) = Column(
    verticalArrangement = Arrangement.spacedBy(T.Space4),
    modifier = Modifier.fillMaxSize().verticalScroll(scroll).padding(start = T.Space4, end = T.Space4, top = T.Space2, bottom = bottom),
) {
    val factors = remember(days, view.basics, view.today) { moodByFactor(days, basicFactors(days, view.basics) + DAY_FACTORS, view.today) }
    val games = remember(days) { gameTotals(days) }
    val (enough, few) = factors.partition { it.enough }
    if (factors.isNotEmpty()) {
        Card("What goes with mood", { if (enough.isNotEmpty()) Key() }) {
            for (factor in enough) Factor(factor)
            if (few.isNotEmpty()) FieldLabel("Not enough days yet ($MIN_DAYS each way): ${few.joinToString(", ") { it.label }}")
        }
    }
    if (games.isNotEmpty()) Card("Games") { for (game in games) Game(game) }
    if (factors.isEmpty() && games.isEmpty()) FieldLabel("Not enough days yet")
}

@Composable
private fun Card(title: String, key: @Composable () -> Unit = {}, rows: @Composable ColumnScope.() -> Unit) = Panel {
    Column(verticalArrangement = Arrangement.spacedBy(T.Space4), modifier = Modifier.padding(T.Space4)) {
        Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(Modifier.semantics { heading() }) { Overline(title) }
            key()
        }
        Column(verticalArrangement = Arrangement.spacedBy(T.Space5), content = rows)
    }
}

/** A mark's width. */
private val mark = 10.dp

/** What the two marks are, right under the card's name. */
@Composable
private fun Key() {
    val color = CairnTheme.colors.textSoft
    val size = with(LocalDensity.current) { Placeholder((mark + T.Space1).toSp(), mark.toSp(), PlaceholderVerticalAlign.TextCenter) }
    fun drawn(shape: Modifier) = InlineTextContent(size) { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Box(shape.size(mark)) } }
    Text(
        buildAnnotatedString {
            // Each mark stays with its word.
            append("Average mood on days ")
            appendInlineContent("with")
            append("\u00A0with ")
            appendInlineContent("without")
            append("\u00A0without")
        },
        inlineContent = mapOf("with" to drawn(Modifier.background(color, CircleShape)), "without" to drawn(Modifier.border(2.dp, color, CircleShape))),
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.clearAndSetSemantics { contentDescription = "Average mood on days with and without" },
    )
}

/** Its two averages between the faces at the ends of the scale. */
@Composable
private fun Factor(factor: FactorMood) {
    val with = factor.with ?: 3.0
    val without = factor.without ?: 3.0
    val days = "${factor.withDays} with · ${factor.withoutDays} without"
    val moods = "${MoodWords.word(with)} with, ${MoodWords.word(without)} without"
    Column(verticalArrangement = Arrangement.spacedBy(T.Space1), modifier = Modifier.clearAndSetSemantics { contentDescription = "${factor.label}: $moods. $days" }) {
        Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
            Text(factor.label, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).alignByBaseline())
            Text(days, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.alignByBaseline())
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MoodFace(1, T.SizeIcon, gray = true)
            Scale(with, without, Modifier.weight(1f))
            MoodFace(5, T.SizeIcon, gray = true)
        }
    }
}

/** ● with it and ○ without it, joined. */
@Composable
private fun Scale(with: Double, without: Double, modifier: Modifier) {
    val color = CairnTheme.colors.textSoft
    val line = MaterialTheme.colorScheme.outlineVariant
    val card = MaterialTheme.colorScheme.surfaceContainer
    Canvas(modifier.fillMaxWidth().height(T.SizeIcon)) {
        fun at(mood: Double) = Offset((size.width * (mood - 1) / 4).toFloat(), center.y)
        val radius = mark.toPx() / 2
        val thick = 2.dp.toPx()
        drawLine(line, Offset(0f, center.y), Offset(size.width, center.y), 1.dp.toPx())
        drawLine(color, at(without), at(with), thick)
        drawCircle(card, radius, at(without))
        drawCircle(color, radius - thick / 2, at(without), style = Stroke(thick))
        drawCircle(color, radius, at(with))
    }
}

@Composable
private fun Game(game: GameTotal) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
    modifier = Modifier.semantics(mergeDescendants = true) {},
) {
    Column(Modifier.weight(1f)) {
        Text(game.name, style = MaterialTheme.typography.titleMedium)
        FieldLabel(listOfNotNull(count(game.sessions, "session"), worthText(game.worth)?.let { "Worth it: $it" }).dotted())
    }
    Text(minutesText(game.minutes), style = MaterialTheme.typography.titleMedium)
}
