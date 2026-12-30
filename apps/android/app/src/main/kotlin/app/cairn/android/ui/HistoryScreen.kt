package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.cairn.android.api.model.HistoryCheckin
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.history.Block
import app.cairn.android.history.ChartPoint
import app.cairn.android.history.DayFact
import app.cairn.android.history.HistoryPart
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.HistoryView
import app.cairn.android.history.Line
import app.cairn.android.history.MAX_DAILY
import app.cairn.android.history.Measure
import app.cairn.android.history.Range
import app.cairn.android.history.chartPoints
import app.cairn.android.history.date
import app.cairn.android.history.facts
import app.cairn.android.history.dayList
import app.cairn.android.history.daysText
import app.cairn.android.history.isEmpty
import app.cairn.android.history.moodText
import app.cairn.android.history.moods
import app.cairn.android.history.weekPoints
import app.cairn.android.history.weekTitle
import java.time.LocalDate
import kotlinx.coroutines.launch
import app.cairn.android.ui.CairnTokens as T

class HistoryActions(
    val onGo: (HistorySpot) -> Unit,
    val onShowWork: (Boolean) -> Unit,
    /** A check-in's mood, corrected. */
    val onMood: (HistoryDay, HistoryCheckin, Int) -> Unit,
    val onBasic: (HistoryDay, String, Boolean) -> Unit,
    val onSettings: () -> Unit,
    val journal: JournalActions,
)

/** What fills the tab: a part of it, or a page opened from one. */
private sealed interface Page {
    data object Parts : Page
    data class Day(val date: LocalDate) : Page
    data class Entry(val id: String) : Page
}

/**
 * History (SPEC 4.13): the days with mood over time above them and a page for each, and what goes
 * with mood.
 */
@Composable
fun HistoryScreen(
    view: HistoryView,
    journal: JournalState,
    status: TodayStatus,
    actions: HistoryActions,
    /** What the tab bar covers. */
    bottom: Dp,
    /** Fetching what's shown didn't work. */
    failed: Boolean = false,
) {
    val spot = view.spot
    // Kept here, so Back from a page finds everything where it was.
    val days = key(spot.range) { rememberLazyListState() }
    val patterns = key(spot.compared) { rememberScrollState() }
    fun open(day: LocalDate?) = actions.onGo(spot.copy(open = day))

    BackHandler(enabled = spot.open != null && LocalInFront.current) { open(null) }
    val page = when {
        journal.correction != null -> Page.Entry(journal.correction.entry.id)
        spot.open != null -> Page.Day(spot.open)
        else -> Page.Parts
    }
    PauseWhenLeft(page to spot.part, actions.journal.onLeave)
    AnimatedContent(page, transitionSpec = swap, modifier = Modifier.fillMaxSize().onWhileListening(journal), label = "page") { shown ->
        val day = (shown as? Page.Day)?.let { view.day(it.date) }
        when {
            shown is Page.Entry -> journal.correction?.let { CorrectionPage(it, view.today, journal, actions.journal, bottom) }
            day != null -> DayPage(day, view, journal, status.sync, actions, bottom, onBack = { open(null) })
            else -> Column(Modifier.fillMaxSize().statusBarsPadding()) {
                val side = Modifier.padding(horizontal = T.Space4)
                TabHeader("History", actions.onSettings, side)
                Controls(spot, actions, side)
                status.sync?.let { Box(side.padding(bottom = T.Space3)) { FieldLabel(it) } }
                val missing = @Composable { Box(side.padding(top = T.Space2)) { FieldLabel(if (failed) "Not on this phone" else "Loading…") } }
                Parts(HistoryPart.entries, spot.part, { actions.onGo(spot.copy(part = it)) }) { part ->
                    when (part) {
                        HistoryPart.DAYS -> view.days.let {
                            when {
                                it == null -> missing()
                                it.all { day -> day.isEmpty } -> Box(side.padding(top = T.Space2)) { FieldLabel("Nothing recorded yet") }
                                else -> Days(view, it, days, actions, bottom, ::open)
                            }
                        }
                        HistoryPart.PATTERNS -> view.compared.let { if (it == null) missing() else Patterns(view, it, patterns, bottom) }
                    }
                }
            }
        }
    }
}

/** The parts, and how far back they go. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Controls(spot: HistorySpot, actions: HistoryActions, modifier: Modifier) = FlowRow(
    horizontalArrangement = Arrangement.spacedBy(T.Space3, Alignment.End),
    itemVerticalAlignment = Alignment.CenterVertically,
    modifier = modifier.fillMaxWidth().padding(vertical = T.Space2),
) {
    Segments(HistoryPart.entries.map { it to it.label }, spot.part, Modifier.weight(1f)) { actions.onGo(spot.copy(part = it)) }
    // On a line of its own where the text is large.
    Dropdown("Range", Range.entries.map { it to it.label }, spot.shown, { actions.onGo(spot.with(it)) })
}

/** The chart, then the days by week, newest first. */
@Composable
private fun Days(view: HistoryView, days: List<HistoryDay>, list: LazyListState, actions: HistoryActions, bottom: Dp, onOpen: (LocalDate) -> Unit) {
    val today = view.today
    val blocks = remember(days, today) { dayList(days, today) }
    val scope = rememberCoroutineScope()

    /** Scrolls to a week, or to the gap it's part of. The chart comes before them. */
    fun show(week: LocalDate) {
        val at = blocks.indexOfFirst { if (it is Block.Week) it.monday <= week else (it as Block.Gap).first <= week.plusDays(6) }
        scope.launch { list.animateScrollToItem(at + 1) }
    }
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = T.Space4, end = T.Space4, top = T.Space2, bottom = bottom),
        verticalArrangement = Arrangement.spacedBy(T.Space5),
    ) {
        // Nothing to draw before the first mood.
        if (days.any { it.moods.isNotEmpty() }) item("chart") { ChartCard(days, view, { actions.onGo(view.spot.copy(measure = it)) }) { day, weekly -> if (weekly) show(day) else onOpen(day) } }
        items(blocks, key = { if (it is Block.Week) it.monday.toString() else "gap-${(it as Block.Gap).last}" }) { block ->
            when (block) {
                is Block.Week -> Week(block, today, onOpen)
                is Block.Gap -> Gap(daysText(block.first, block.last, today))
            }
        }
    }
}

@Composable
private fun ChartCard(days: List<HistoryDay>, view: HistoryView, onMeasure: (Measure) -> Unit, onOpen: (LocalDate, weekly: Boolean) -> Unit) = Panel(Modifier.padding(bottom = T.Space1)) {
    val weekly = days.size > MAX_DAILY
    val points = remember(days) { chartPoints(days).let { if (weekly) weekPoints(it) else it } }
    val measures = view.measures(points)
    val measure = view.spot.measure.takeIf { it in measures } ?: measures.first()
    var picked by rememberSaveable(view.spot.range) { mutableStateOf<LocalDate?>(null) }
    val at = points.indexOfFirst { it.date == picked }.takeIf { it >= 0 }
    fun name(point: ChartPoint) = if (weekly) daysText(point.date, point.date.plusDays(6), view.today) else longDay(point.date, view.today)
    val line = at?.let { points[it] }
    Column(Modifier.padding(start = T.Space4, end = T.Space4, top = T.Space3, bottom = T.Space3)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f)) { Overline(if (weekly) "Mood · weekly average" else "Mood") }
            Dropdown("Shown under mood", measures.map { it to it.label }, measure, onMeasure)
        }
        MoodChart(
            points,
            measure,
            at,
            said = line?.let { listOfNotNull(name(it), it.moodText(weekly), it.said(measure, weekly)).joinToString(", ") } ?: view.spot.range.label,
            onPick = { n -> picked = n?.let { points[it].date } },
            modifier = Modifier.padding(top = T.Space2),
        )
    }
    // What was last picked stays on it while it closes.
    var shown by remember { mutableStateOf(line) }
    if (line != null && line != shown) shown = line
    AnimatedVisibility(
        line != null,
        enter = expandVertically(tween(T.DurationSlow, easing = T.EaseOut)) + fadeIn(tween(T.DurationBase, easing = T.EaseOut)),
        exit = shrinkVertically(tween(T.DurationSlow, easing = T.EaseOut)) + fadeOut(tween(T.DurationFast, easing = T.EaseIn)),
    ) {
        shown?.let { point ->
            Column {
                RowDivider()
                OpenRow({ onOpen(point.date, weekly) }) {
                    Row(horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
                        Text(name(point), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).alignByBaseline())
                        point.said(measure, weekly)?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = CairnTheme.colors.textSoft, modifier = Modifier.alignByBaseline()) }
                    }
                    FieldLabel(point.moodText(weekly))
                }
            }
        }
    }
}

/** "5h 12m", "6h 17m a day" for a week, "4 basics · Finch". */
private fun ChartPoint.said(measure: Measure, weekly: Boolean): String? = text(measure)?.let { value ->
    listOfNotNull(if (weekly) "$value a day" else value, basicsFrom.takeIf { measure == Measure.BASICS && basics > 0 }).joinToString(" · ")
}

@Composable
private fun Week(week: Block.Week, today: LocalDate, onOpen: (LocalDate) -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
    Box(Modifier.semantics { heading() }) { Overline(weekTitle(week.monday, today)) }
    Panel {
        week.lines.forEachIndexed { n, line ->
            if (n > 0) RowDivider()
            when (line) {
                is Line.Day -> DayRow(line.day, today) { onOpen(line.day.date) }
                is Line.Empty -> Box(Modifier.heightIn(min = T.SizeTouch).padding(horizontal = T.Space4), contentAlignment = Alignment.CenterStart) {
                    FieldLabel("${daysText(line.first, line.last, today)} · Nothing recorded")
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun DayRow(day: HistoryDay, today: LocalDate, onOpen: () -> Unit) = OpenRow(onOpen) {
    Row(horizontalArrangement = Arrangement.spacedBy(T.Space3), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(if (day.date == today) "Today" else day.date.format(headerDate), style = MaterialTheme.typography.titleMedium)
            val facts = day.facts
            if (facts.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(top = 2.dp)) { facts.forEach { Fact(it) } }
            }
        }
        Moods(day.moods)
    }
}

@Composable
private fun Fact(fact: DayFact) = Row(
    horizontalArrangement = Arrangement.spacedBy(3.dp),
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.clearAndSetSemantics { contentDescription = fact.said },
) {
    // As large as the number beside it, whatever the text size.
    val size = with(LocalDensity.current) { 14.sp.toDp() }
    Icon(fact.measure.icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(size))
    FieldLabel(fact.short)
}

/** A clock for the time, as it's the PC's and the phone's together. */
private val Measure.icon get() = when (this) {
    Measure.SCREEN -> Icons.Clock
    Measure.BASICS -> Icons.CheckSquare
    Measure.TASKS -> Icons.ListChecks
    Measure.EVENTS -> Icons.Calendar
}

/** The most faces on a day's row: with four, a day's numbers still fit on one line. */
private const val FACES = 4

@Composable
private fun Moods(moods: List<Int>) = Row(horizontalArrangement = Arrangement.spacedBy(T.Space1), verticalAlignment = Alignment.CenterVertically) {
    val shown = if (moods.size > FACES) moods.take(FACES - 1) else moods
    for (mood in shown) MoodFace(mood, 20.dp)
    if (shown.size < moods.size) FieldLabel("+${moods.size - shown.size}")
}

/** Weeks with nothing recorded, between two that have something. */
@Composable
private fun Gap(days: String) = Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.height(IntrinsicSize.Min).heightIn(min = T.SizeTouch).padding(start = T.Space4)) {
    Box(Modifier.width(2.dp).fillMaxHeight().background(CairnTheme.colors.borderStrong))
    Box(Modifier.padding(start = T.Space4, top = T.Space3, bottom = T.Space3)) { FieldLabel("$days · Nothing recorded") }
}
