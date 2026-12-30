package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.LocalPinnableContainer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.cairn.android.api.model.Task
import app.cairn.android.settings.LocalExtras
import app.cairn.android.today.CalendarPart
import app.cairn.android.today.CalendarSpot
import app.cairn.android.today.CalendarView
import app.cairn.android.today.DayItems
import app.cairn.android.today.done
import app.cairn.android.today.gridStart
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import kotlinx.coroutines.flow.drop
import app.cairn.android.ui.CairnTokens as T

class CalendarActions(
    val onGo: (CalendarSpot) -> Unit,
    val onHideWork: (Boolean) -> Unit,
    val onSettings: () -> Unit,
    val tasks: TaskActions,
)

private val fullMonth = DateTimeFormatter.ofPattern("MMMM", Locale.US)
private val monthAndYear = DateTimeFormatter.ofPattern("MMM yyyy", Locale.US)
private val weekday = DateTimeFormatter.ofPattern("EEE", Locale.US)

/** The most dots under a day. */
private const val DOTS = 4

/** The page today, or its week or month, is on: far enough from both ends to never reach one. */
private const val MIDDLE = 5000

/** "December", with the year when it isn't this one. */
private fun monthName(month: YearMonth, today: LocalDate) = month.format(if (month.year == today.year) fullMonth else monthAndYear)

/**
 * The calendar (SPEC 4.13): every calendar's events, and the tasks that have a date. A list from
 * today on, one day under a strip of seven, or a month with the chosen day's list. In those two a
 * swipe goes to another day or month, and from the title or the [Segments] to another tab.
 */
@Composable
fun CalendarScreen(
    view: CalendarView,
    status: TodayStatus,
    /** The task whose rolled-over question is showing. */
    asking: String?,
    actions: CalendarActions,
    /** What the tab bar covers. */
    bottom: Dp,
    /** The days shown couldn't be loaded. */
    failed: Boolean = false,
    /** Goes up when the tab is tapped again: what's listed is then shown from its top. */
    toTop: Int = 0,
) = Column(Modifier.fillMaxSize().statusBarsPadding()) {
    val side = Modifier.padding(horizontal = T.Space4)
    val coming = rememberLazyListState()
    Header(view, coming, actions, side)
    Segments(CalendarPart.entries.map { it to it.label }, view.part, side.padding(vertical = T.Space2)) { actions.onGo(view.spot(part = it)) }
    val away = view.on(view.listed) == null && failed
    (status.sync ?: "Can't reach Cairn".takeIf { away && !status.homeOnly })?.let { Box(side.padding(bottom = T.Space3)) { FieldLabel(it) } }
    Parts(CalendarPart.entries, view.part, { actions.onGo(view.spot(part = it)) }) { part ->
        // Two of them show during a swipe, each as it is when it's open.
        val own = remember(view, part) { if (part == view.part) view else view.copy(part = part) }
        val items = @Composable { day: DayItems? ->
            when {
                day == null -> FieldLabel(if (failed) "Not on this phone" else "Loading…")
                day.events.isEmpty() && day.tasks.isEmpty() -> FieldLabel(if (LocalExtras.current.calendar) "Nothing scheduled" else "No tasks")
                else -> Items(day, own, asking, actions.tasks)
            }
        }
        when (part) {
            CalendarPart.AGENDA -> Agenda(own, coming, bottom, toTop, items)
            CalendarPart.DAY -> Day(own, actions, bottom, toTop, items)
            CalendarPart.MONTH -> Month(own, actions, bottom, toTop, items)
        }
    }
}

@Composable
private fun Header(view: CalendarView, coming: LazyListState, actions: CalendarActions, modifier: Modifier) {
    val title by remember(view, coming) {
        derivedStateOf {
            when (view.part) {
                // The month at the top of the list.
                CalendarPart.AGENDA -> monthName(YearMonth.from(view.agenda.getOrElse(coming.firstVisibleItemIndex) { view.agenda.lastOrNull() }?.date ?: view.today), view.today)
                CalendarPart.DAY -> longDay(view.day, view.today)
                CalendarPart.MONTH -> monthName(YearMonth.from(view.day), view.today)
            }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = modifier.padding(top = T.Space2).fillMaxWidth().heightIn(min = 48.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
            val style = MaterialTheme.typography.headlineSmall
            Text(
                title,
                style = style,
                // The arrows and icons keep their size, so a long month in large text gives way.
                autoSize = TextAutoSize.StepBased(minFontSize = 14.sp, maxFontSize = style.fontSize),
                maxLines = 1,
                softWrap = false,
                modifier = Modifier.weight(1f, fill = false).semantics { heading() },
            )
            if (view.part == CalendarPart.MONTH) {
                val month = YearMonth.from(view.day)
                Row(horizontalArrangement = Arrangement.spacedBy(-T.Space3)) {
                    QuietIconButton(Icons.ChevronLeft, "Earlier month", { actions.onGo(view.spot(month.minusMonths(1))) })
                    QuietIconButton(Icons.ChevronRight, "Later month", { actions.onGo(view.spot(month.plusMonths(1))) })
                }
            }
        }
        HeaderIcons(actions.onSettings) {
            if (view.anyWork) {
                val hidden = view.hideWork
                IconToggle(
                    if (hidden) Icons.BriefcaseOff else Icons.Briefcase,
                    if (hidden) "Show work" else "Hide work",
                    state = if (hidden) "Hidden" else "Shown",
                    hidden,
                    actions.onHideWork,
                )
            }
        }
    }
}

/** Scrolls [list] to its top when [toTop] goes up, but not when the tab is opened again. */
@Composable
private fun ScrollUp(list: LazyListState, toTop: Int) {
    var done by remember { mutableIntStateOf(toTop) }
    LaunchedEffect(toTop) {
        if (toTop == done) return@LaunchedEffect
        done = toTop
        list.animateScrollToItem(0)
    }
}

/**
 * Pages of days, weeks or months, [at] of them from today's. [onTurn] is called when a swipe ends on
 * another one; [at] changing any other way turns the page without it.
 */
@Composable
private fun rememberTurning(at: Int, onTurn: (Int) -> Unit): PagerState {
    val pager = rememberPagerState(initialPage = MIDDLE + at) { 2 * MIDDLE }
    val now by rememberUpdatedState(at)
    val turned by rememberUpdatedState(onTurn)
    LaunchedEffect(at) { if (pager.settledPage != MIDDLE + at) pager.scrollToPage(MIDDLE + at) }
    LaunchedEffect(pager) {
        snapshotFlow { pager.settledPage - MIDDLE }.drop(1).collect { if (it != now) turned(it) }
    }
    return pager
}

/** [pages], side by side with the screen's edges between them. */
@Composable
private fun Pages(pager: PagerState, modifier: Modifier = Modifier, page: @Composable (Int) -> Unit) = HorizontalPager(
    pager,
    contentPadding = PaddingValues(horizontal = T.Space4),
    pageSpacing = T.Space8,
    modifier = modifier.fillMaxWidth(),
) { page(it - MIDDLE) }

/** One day under a strip of seven. Swiping it goes to the next one, and the strip follows. */
@Composable
private fun Day(view: CalendarView, actions: CalendarActions, bottom: Dp, toTop: Int, items: @Composable (DayItems?) -> Unit) {
    fun week(at: Int) = view.today.plusWeeks(at.toLong())
    Pages(rememberTurning(view.week) { actions.onGo(view.spot(day = week(it))) }) { page ->
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            for (n in 0L..6L) {
                val day = week(page).plusDays(n)
                StripDay(day, view, Modifier.weight(1f)) { actions.onGo(view.spot(day = day)) }
            }
        }
    }
    val days = rememberTurning(ChronoUnit.DAYS.between(view.today, view.day).toInt()) { actions.onGo(view.spot(day = view.today.plusDays(it.toLong()))) }
    Pages(days, Modifier.fillMaxSize()) { page ->
        val day = view.today.plusDays(page.toLong())
        // Each day starts from its top, also when it's swiped back to.
        val list = remember(day == view.day) { LazyListState() }
        ScrollUp(list, toTop)
        LazyColumn(state = list, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = T.Space4, bottom = bottom)) {
            item { items(view.on(day)) }
        }
    }
}

/** Every day from today on that has something. */
@Composable
private fun Agenda(view: CalendarView, list: LazyListState, bottom: Dp, toTop: Int, items: @Composable (DayItems?) -> Unit) {
    ScrollUp(list, toTop)
    // As wide as its longest word in large text too, so every day's items start at the same place.
    val today = rememberTextMeasurer().measure("Today", MaterialTheme.typography.bodySmall).size.width
    val dates = maxOf(40.dp, with(LocalDensity.current) { today.toDp() })
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = T.Space4, end = T.Space4, bottom = bottom),
        verticalArrangement = Arrangement.spacedBy(T.Space4),
    ) {
        if (view.agenda.isEmpty()) item("away") { items(null) }
        itemsIndexed(view.agenda, key = { _, day -> day.date.toEpochDay() }) { n, day ->
            Column(verticalArrangement = Arrangement.spacedBy(T.Space3)) {
                val month = YearMonth.from(day.date)
                if (n > 0 && month != YearMonth.from(view.agenda[n - 1].date)) {
                    Box(Modifier.semantics { heading() }) { Overline(monthName(month, view.today)) }
                }
                AgendaDay(day, view.today, dates) { items(day) }
            }
        }
        view.end?.let { item("end") { FieldLabel("Up to ${it.format(headerDate)}.") } }
    }
}

@Composable
private fun AgendaDay(day: DayItems, today: LocalDate, dates: Dp, items: @Composable () -> Unit) = Row(horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
    Column(
        Modifier
            .width(dates)
            .padding(top = T.Space2)
            .clearAndSetSemantics {
                heading()
                contentDescription = spokenDay(day.date, day.date == today)
            },
    ) {
        Text(
            day.date.dayOfMonth.toString(),
            style = MaterialTheme.typography.titleLarge.copy(fontSize = 20.sp, fontFeatureSettings = "tnum"),
        )
        Text(
            if (day.date == today) "Today" else day.date.format(weekday),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
    Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) { items() }
}

/** A day's events, then its tasks. The agenda has them closer together, to tell the days apart. */
@Composable
private fun Items(day: DayItems, view: CalendarView, asking: String?, actions: TaskActions) = Column(
    verticalArrangement = Arrangement.spacedBy(if (view.part == CalendarPart.AGENDA) 6.dp else T.Space2),
) {
    for (row in day.events) EventItem(row, actions.onOpenEvent)
    for (task in day.tasks) {
        if (task.id == asking && !task.done) RolledItem(task, actions.onRolled) else DatedTask(task, view.today, actions)
    }
}

@Composable
private fun DatedTask(task: Task, today: LocalDate, actions: TaskActions) {
    val waits = task.repeat != null && !task.done && task.scheduledDate.let { it != null && it > today.toString() }
    val place = if (task.pickDate == today.toString()) Place.PICK else if (waits) Place.REPEATING else Place.BACKLOG
    Box(Modifier.clip(MaterialTheme.shapes.medium).background(MaterialTheme.colorScheme.surfaceContainer)) {
        TaskLine(task, onTick = { actions.onTick(task, place, it) }, onOpen = { actions.onOpen(task, place) })
    }
}

/** A month, and the chosen day under it. A swipe anywhere on them turns the month. */
@Composable
private fun Month(view: CalendarView, actions: CalendarActions, bottom: Dp, toTop: Int, items: @Composable (DayItems?) -> Unit) {
    val now = YearMonth.from(view.today)
    val pager = rememberTurning(ChronoUnit.MONTHS.between(now, YearMonth.from(view.day)).toInt()) {
        actions.onGo(view.spot(now.plusMonths(it.toLong())))
    }
    val list = rememberLazyListState()
    ScrollUp(list, toTop)
    LazyColumn(state = list, modifier = Modifier.fillMaxSize().turns(pager), contentPadding = PaddingValues(bottom = bottom)) {
        item("month") {
            // Also scrolled out of view: a swipe on the list under it turns it all the same.
            val here = LocalPinnableContainer.current
            DisposableEffect(here) {
                val pinned = here?.pin()
                onDispose { pinned?.release() }
            }
            WeekdayNames(Modifier.padding(horizontal = T.Space4).padding(bottom = T.Space1))
            Pages(pager) { page ->
                val month = now.plusMonths(page.toLong())
                val first = gridStart(month)
                // Always six weeks, so the list under them stays put from month to month.
                Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    for (week in 0L..5L) {
                        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                            for (n in 0L..6L) {
                                val day = first.plusDays(week * 7 + n)
                                MonthDay(day, view, YearMonth.from(day) == month, Modifier.weight(1f)) { actions.onGo(view.spot(day = day)) }
                            }
                        }
                    }
                }
            }
        }
        item("day") {
            Column(
                verticalArrangement = Arrangement.spacedBy(T.Space2),
                modifier = Modifier.fillMaxWidth().padding(start = T.Space4, end = T.Space4, top = T.Space4),
            ) {
                Box(Modifier.semantics { heading() }) { Overline(view.day.format(headerDate)) }
                items(view.on(view.day))
            }
        }
    }
}

/** A day to tap, in the strip or the month. */
@Composable
private fun DayButton(day: LocalDate, view: CalendarView, modifier: Modifier, onClick: () -> Unit, content: @Composable (chosen: Boolean) -> Unit) {
    val chosen = day == view.day
    val shape = MaterialTheme.shapes.medium
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = modifier
            .clip(shape)
            .background(if (chosen) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
            .border(1.dp, if (chosen) CairnTheme.colors.accentBorder else Color.Transparent, shape)
            .selectable(selected = chosen, role = Role.Button, onClick = onClick)
            .clearAndSetSemantics {
                contentDescription = listOfNotNull(spokenDay(day, day == view.today), view.on(day)?.spoken()).joinToString(", ")
            },
    ) { content(chosen) }
}

/** "2 events, 1 task", or null for none. */
private fun DayItems.spoken(): String? {
    fun count(n: Int, one: String) = "$n $one${if (n == 1) "" else "s"}".takeIf { n > 0 }
    return listOfNotNull(count(events.size, "event"), count(open, "task")).joinToString(", ").ifEmpty { null }
}

private val DayItems.open get() = tasks.count { !it.done }

@Composable
private fun StripDay(day: LocalDate, view: CalendarView, modifier: Modifier, onClick: () -> Unit) = DayButton(day, view, modifier, onClick) { chosen ->
    val strong = CairnTheme.colors.accentStrong
    Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(3.dp),
        modifier = Modifier.padding(vertical = 6.dp),
    ) {
        WeekdayName(day.format(weekday), if (chosen) strong else MaterialTheme.colorScheme.onSurfaceVariant)
        Text(
            day.dayOfMonth.toString(),
            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.W600, fontFeatureSettings = "tnum"),
            color = if (chosen || day == view.today) strong else MaterialTheme.colorScheme.onSurface,
        )
        Dots(view.on(day))
    }
}

@Composable
private fun MonthDay(day: LocalDate, view: CalendarView, inMonth: Boolean, modifier: Modifier, onClick: () -> Unit) =
    DayButton(day, view, modifier.heightIn(min = 56.dp), onClick) { chosen ->
        val today = day == view.today
        val number = 14.sp
        // Large text makes the circle larger too.
        val circle = 26.dp * (with(LocalDensity.current) { number.toDp() } / 14.dp)
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(T.Space1),
            modifier = Modifier.padding(vertical = 6.dp),
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier.size(circle).background(if (today) MaterialTheme.colorScheme.primary else Color.Transparent, CircleShape),
            ) {
                Text(
                    day.dayOfMonth.toString(),
                    style = MaterialTheme.typography.bodyLarge.copy(
                        fontSize = number,
                        fontWeight = if (today) FontWeight.W600 else FontWeight.W500,
                        fontFeatureSettings = "tnum",
                    ),
                    color = when {
                        today -> MaterialTheme.colorScheme.onPrimary
                        chosen -> CairnTheme.colors.accentStrong
                        !inMonth -> CairnTheme.colors.textSubtle
                        else -> MaterialTheme.colorScheme.onSurface
                    },
                    maxLines = 1,
                    softWrap = false,
                )
            }
            Dots(view.on(day).takeIf { inMonth })
        }
    }

/** A dot for each event and a ring for each open task, as many as fit. */
@Composable
private fun Dots(day: DayItems?) = Row(
    horizontalArrangement = Arrangement.spacedBy(3.dp),
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.height(6.dp),
) {
    val open = day?.open ?: 0
    // A day full of events still shows that there's a task.
    val events = minOf(day?.events?.size ?: 0, if (open > 0) DOTS - 1 else DOTS)
    repeat(events) { Box(Modifier.size(5.dp).background(MaterialTheme.colorScheme.onSecondaryContainer, CircleShape)) }
    repeat(minOf(open, DOTS - events)) { Box(Modifier.size(5.dp).border(1.5.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape)) }
}
