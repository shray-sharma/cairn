package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import app.cairn.android.today.gridStart
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

private val monthTitle = DateTimeFormatter.ofPattern("MMMM yyyy", Locale.US)
private val monthName = DateTimeFormatter.ofPattern("MMM", Locale.US)
private val fullDay = DateTimeFormatter.ofPattern("EEEE, MMMM d", Locale.US)
private val weekdays = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")

/** "Thursday, December 17, today", for a screen reader. */
fun spokenDay(day: LocalDate, today: Boolean) = day.format(fullDay) + if (today) ", today" else ""

/** Over a month's columns. */
@Composable
fun WeekdayNames(modifier: Modifier = Modifier) = Row(modifier.fillMaxWidth().clearAndSetSemantics {}) {
    for (name in weekdays) WeekdayName(name, MaterialTheme.colorScheme.onSurfaceVariant, Modifier.weight(1f))
}

/** Seven share a line, so the phone's largest text gives way a little. */
@Composable
fun WeekdayName(name: String, color: Color, modifier: Modifier = Modifier) {
    val density = LocalDensity.current
    CompositionLocalProvider(LocalDensity provides Density(density.density, density.fontScale.coerceAtMost(1.5f))) {
        Text(name, style = MaterialTheme.typography.bodySmall, color = color, maxLines = 1, textAlign = TextAlign.Center, modifier = modifier)
    }
}

/** How far ahead a day can be picked: a hundred years of months. */
private const val MONTHS = 1200

/**
 * A month to pick a day from, [from] or later. A tap picks it. Other months are a swipe or an arrow
 * away, and the month's name opens a year of them.
 */
@Composable
fun DayPicker(
    picked: LocalDate?,
    today: LocalDate,
    from: LocalDate = today,
    /** Which of the days from [from] on can be picked. */
    allowed: (LocalDate) -> Boolean = { true },
    onPick: (LocalDate) -> Unit,
) {
    val first = YearMonth.from(from)
    val months = first.until(YearMonth.from(today), ChronoUnit.MONTHS).toInt().coerceAtLeast(0) + MONTHS
    val pager = rememberPagerState(initialPage = first.until(YearMonth.from(maxOf(picked ?: today, from)), ChronoUnit.MONTHS).toInt()) { months }
    val month = first.plusMonths(pager.currentPage.toLong())
    /** The year whose months are shown in place of the days. */
    var year by rememberSaveable { mutableStateOf<Int?>(null) }
    BackHandler(enabled = year != null) { year = null }

    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        PickerTitle(year?.toString() ?: month.format(monthTitle), open = year != null, Modifier.weight(1f)) { year = if (year == null) month.year else null }
        Row(Modifier.offset(x = T.Space3)) {
            when (val shown = year) {
                null -> {
                    QuietIconButton(Icons.ChevronLeft, "Earlier month", { pager.requestScrollToPage(pager.currentPage - 1) }, enabled = pager.currentPage > 0)
                    QuietIconButton(Icons.ChevronRight, "Later month", { pager.requestScrollToPage(pager.currentPage + 1) }, enabled = pager.currentPage < months - 1)
                }
                else -> {
                    QuietIconButton(Icons.ChevronLeft, "Earlier year", { year = shown - 1 }, enabled = shown > first.year)
                    QuietIconButton(Icons.ChevronRight, "Later year", { year = shown + 1 }, enabled = shown < first.plusMonths(months - 1L).year)
                }
            }
        }
    }

    // As tall as the days they replace, so the arrows stay under the finger.
    val names = with(LocalDensity.current) { MaterialTheme.typography.bodySmall.lineHeight.toDp() } + T.Space1
    year?.let { shown ->
        Months(shown, picked = month, YearMonth.from(today), first, Modifier.height(names + T.SizeTouch * 6)) {
            pager.requestScrollToPage(first.until(it, ChronoUnit.MONTHS).toInt())
            year = null
        }
        return
    }
    WeekdayNames(Modifier.height(names))
    HorizontalPager(pager, pageSpacing = T.Space5) { page ->
        val shown = first.plusMonths(page.toLong())
        val start = gridStart(shown)
        // Always six weeks, for the same reason.
        Column {
            for (week in 0L..5L) {
                Row(Modifier.fillMaxWidth()) {
                    for (weekday in 0L..6L) {
                        val day = start.plusDays(week * 7 + weekday)
                        DayCell(day, day == picked, day == today, YearMonth.from(day) == shown, day >= from && allowed(day), Modifier.weight(1f)) { onPick(day) }
                    }
                }
            }
        }
    }
}

/** The month's name, which opens the year's months and closes them again. */
@Composable
private fun PickerTitle(text: String, open: Boolean, modifier: Modifier, onClick: () -> Unit) = Box(modifier) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(T.Space1),
        modifier = Modifier
            .clip(MaterialTheme.shapes.small)
            .clickable(onClickLabel = if (open) "Show days" else "Pick a month", role = Role.Button, onClick = onClick)
            .heightIn(min = 48.dp)
            .semantics { heading() },
    ) {
        Text(text, style = MaterialTheme.typography.titleLarge)
        Icon(
            Icons.ChevronDown,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp).rotate(if (open) 180f else 0f),
        )
    }
}

/** A year's months in four rows of three, from [first] on. */
@Composable
private fun Months(year: Int, picked: YearMonth, now: YearMonth, first: YearMonth, modifier: Modifier, onPick: (YearMonth) -> Unit) = Column(modifier) {
    for (row in 0..3) {
        Row(Modifier.fillMaxWidth().weight(1f)) {
            for (column in 1..3) {
                val month = YearMonth.of(year, row * 3 + column)
                Box(
                    contentAlignment = Alignment.Center,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .selectable(selected = month == picked, enabled = month >= first, role = Role.Button) { onPick(month) }
                        .clearAndSetSemantics { contentDescription = month.format(monthTitle) },
                ) {
                    PickerMark(month.format(monthName), month == picked, month == now, month >= first, Modifier.size(width = 72.dp, height = 38.dp))
                }
            }
        }
    }
}

@Composable
private fun DayCell(day: LocalDate, picked: Boolean, today: Boolean, inMonth: Boolean, enabled: Boolean, modifier: Modifier, onPick: () -> Unit) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .height(T.SizeTouch)
            .selectable(selected = picked, enabled = enabled, role = Role.Button, onClick = onPick)
            .clearAndSetSemantics { contentDescription = spokenDay(day, today) },
    ) {
        PickerMark(day.dayOfMonth.toString(), picked, today, enabled && inMonth, Modifier.size(38.dp))
    }
}

/** A day or month to pick: filled when it's [picked], with a ring around [now]'s. */
@Composable
private fun PickerMark(text: String, picked: Boolean, now: Boolean, strong: Boolean, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .clip(CircleShape)
            .background(if (picked) colors.primary else Color.Transparent)
            .border(1.5.dp, if (now) CairnTheme.colors.accentBorder else Color.Transparent, CircleShape),
    ) {
        Text(
            text,
            style = MaterialTheme.typography.bodyLarge.copy(
                fontFeatureSettings = "tnum",
                fontWeight = if (picked || now) FontWeight.W600 else FontWeight.W400,
            ),
            color = when {
                picked -> colors.onPrimary
                strong -> colors.onSurface
                else -> CairnTheme.colors.textSubtle
            },
        )
    }
}
