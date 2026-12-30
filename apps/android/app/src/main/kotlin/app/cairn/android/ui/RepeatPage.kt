package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.RepeatUnit
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskRepeat
import app.cairn.android.today.done
import app.cairn.android.today.firstRepeat
import app.cairn.android.today.monthAndDay
import app.cairn.android.today.ordinal
import app.cairn.android.today.repeatText
import app.cairn.android.today.weekdayNumber
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

private val dayNames = listOf("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")

private fun monthDayText(day: Int) = if (day == 31) "The last day" else "The ${ordinal(day)}"

private val nextDay = DateTimeFormatter.ofPattern("EEE, MMM d", Locale.US)
private val nextDayAndYear = DateTimeFormatter.ofPattern("EEE, MMM d, yyyy", Locale.US)

private fun nextText(day: LocalDate, today: LocalDate) =
    if (day == today) "Today" else day.format(if (day.year == today.year) nextDay else nextDayAndYear)

private fun ruleOf(afterDone: Boolean, every: Int, unit: RepeatUnit, weekdays: List<Int>, monthDay: Int, from: LocalDate) = TaskRepeat(
    afterDone = afterDone,
    every = every,
    unit = unit,
    weekdays = if (!afterDone && unit == RepeatUnit.WEEK) weekdays.sorted() else emptyList(),
    monthDay = monthDay.takeIf { !afterDone && unit == RepeatUnit.MONTH },
    from = from.toString().takeIf { !afterDone },
)

/** The next day of a rule that hasn't been given one by hand, as on the PC (apps/web/src/Repeat.tsx). */
private fun nextTime(rule: TaskRepeat, repeat: TaskRepeat?, date: LocalDate?, today: LocalDate): LocalDate {
    val own = date?.takeIf { it >= today }
    if (rule.afterDone) return own ?: today
    // The same days as before: from the task's own day, in the rhythm it has.
    val same = repeat != null && !repeat.afterDone && rule.unit == repeat.unit &&
        rule.weekdays == repeat.weekdays.sorted() && rule.monthDay == repeat.monthDay
    if (same) return firstRepeat(rule.copy(from = repeat.from), own ?: today)
    // New days: the first of them, from today (a planned task that didn't repeat: from its day).
    val base = if (repeat != null) today else own ?: today
    return firstRepeat(rule.copy(every = 1, from = base.toString()), base)
}

/** In the task and add sheets: how it repeats, and the way to [RepeatPage]. */
@Composable
fun RepeatRow(repeat: TaskRepeat?, day: LocalDate?, onClick: () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
    modifier = Modifier.fillMaxWidth().clickable(role = Role.Button, onClick = onClick).heightIn(min = 48.dp),
) {
    Icon(Icons.Repeat, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.Space5))
    Text("Repeat", style = MaterialTheme.typography.bodyLarge)
    Text(
        repeat?.let { repeatText(it, day) } ?: "Never",
        style = MaterialTheme.typography.bodyLarge,
        color = if (repeat == null) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
        textAlign = TextAlign.End,
        modifier = Modifier.weight(1f),
    )
    Icon(Icons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.SizeIcon))
}

/** On a row of a task that repeats; on a finished one, with the day of the next. */
@Composable
fun RepeatMark(task: Task) {
    val next = task.nextDate?.takeIf { task.done }?.let { LocalDate.parse(it).format(monthAndDay) }
    if (task.repeat == null && next == null) return
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.clearAndSetSemantics { contentDescription = if (next == null) "Repeats" else "Repeats, next $next" },
    ) {
        RepeatIcon()
        next?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}

@Composable
fun RepeatIcon(description: String? = null) =
    Icon(Icons.Repeat, contentDescription = description, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(16.dp))

/**
 * How a task repeats, in place of the sheet's contents. [repeat]: how it does now; [date]: its day.
 * [onSet] gets the rule and its next day, or nulls for Don't repeat.
 */
@Composable
fun RepeatPage(repeat: TaskRepeat?, date: LocalDate?, today: LocalDate, onSet: (TaskRepeat?, LocalDate?) -> Unit, onBack: () -> Unit) {
    val start = date?.takeIf { it > today } ?: today
    var afterDone by rememberSaveable { mutableStateOf(repeat?.afterDone ?: false) }
    var every by rememberSaveable { mutableStateOf(repeat?.every ?: 1) }
    var unit by rememberSaveable { mutableStateOf(repeat?.unit ?: RepeatUnit.WEEK) }
    var weekdays by rememberSaveable { mutableStateOf(ArrayList(repeat?.weekdays?.takeIf { it.isNotEmpty() } ?: listOf(start.weekdayNumber))) }
    var monthDay by rememberSaveable { mutableStateOf(repeat?.monthDay ?: start.dayOfMonth) }
    /** A next day picked in the calendar; a change of days drops it. */
    var chosen by rememberSaveable { mutableStateOf<String?>(null) }
    var choosingDay by rememberSaveable { mutableStateOf(false) }
    var choosingMonthDay by rememberSaveable { mutableStateOf(false) }

    fun rule(from: LocalDate) = ruleOf(afterDone, every, unit, weekdays, monthDay, from)
    val next = chosen?.let(LocalDate::parse) ?: nextTime(rule(today), repeat, date, today)

    if (choosingDay) {
        BackHandler { choosingDay = false }
        DayPicker(next, today, allowed = { day -> afterDone || firstRepeat(rule(day).copy(every = 1), day) == day }) {
            chosen = it.toString()
            choosingDay = false
        }
        return
    }
    if (choosingMonthDay) {
        BackHandler { choosingMonthDay = false }
        SheetTitle("On", "Cancel") { choosingMonthDay = false }
        Column(Modifier.selectableGroup()) {
            for (day in 1..31) {
                PickRow(monthDayText(day), day == monthDay) {
                    if (day != monthDay) chosen = null
                    monthDay = day
                    choosingMonthDay = false
                }
            }
        }
        return
    }
    BackHandler(onBack = onBack)

    SheetTitle("Repeat", "Cancel", onBack)
    Column(verticalArrangement = Arrangement.spacedBy(T.Space3), modifier = Modifier.padding(top = T.Space2)) {
        Segments(listOf(false to "On certain days", true to "After it's done"), afterDone) { after ->
            if (after == afterDone) return@Segments
            afterDone = after
            chosen = null
            if (!after) {
                every = every.coerceAtMost(12)
                if (unit == RepeatUnit.DAY) unit = RepeatUnit.WEEK
            }
        }
        Labeled(if (afterDone) "Again after" else "Every") {
            val units = if (afterDone) listOf(RepeatUnit.DAY, RepeatUnit.WEEK, RepeatUnit.MONTH) else listOf(RepeatUnit.WEEK, RepeatUnit.MONTH)
            val named = units.map { it to it.value.replaceFirstChar(Char::uppercase) + if (every == 1) "" else "s" }
            val pick = { to: RepeatUnit ->
                if (to != unit) chosen = null
                unit = to
            }
            val stepper: @Composable () -> Unit = { Stepper(every, if (afterDone) 99 else 12) { every = it } }
            // Large text needs the line to itself.
            if (LocalDensity.current.fontScale > 1.2f) {
                stepper()
                Segments(named, unit, onPick = pick)
            } else {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
                    stepper()
                    Segments(named, unit, if (afterDone) Modifier.weight(1f) else Modifier.width(132.dp), onPick = pick)
                }
            }
        }
        if (!afterDone) {
            Labeled("On") {
                if (unit == RepeatUnit.WEEK) {
                    Weekdays(weekdays) { day ->
                        // At least one stays chosen.
                        if (day !in weekdays || weekdays.size > 1) {
                            weekdays = ArrayList(if (day in weekdays) weekdays - day else weekdays + day)
                            chosen = null
                        }
                    }
                } else {
                    PickField("On", monthDayText(monthDay), { choosingMonthDay = true }, Modifier.widthIn(min = 160.dp))
                }
            }
        }
        ValueRow("Next time", nextText(next, today)) { choosingDay = true }
    }
    val set = { onSet(rule(next), next) }
    Box(Modifier.padding(top = T.Space2)) {
        if (repeat == null) {
            PrimaryButton("Set", set, Modifier.fillMaxWidth())
        } else {
            BoxWithConstraints {
                val half = (maxWidth - T.Space2) / 2
                Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
                    // Wider where the text is large.
                    SecondaryButton("Don't repeat", { onSet(null, null) }, Modifier.widthIn(min = half))
                    PrimaryButton("Set", set, Modifier.weight(1f))
                }
            }
        }
    }
}

/** − n + */
@Composable
private fun Stepper(value: Int, max: Int, onChange: (Int) -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.clip(MaterialTheme.shapes.small).border(1.dp, MaterialTheme.colorScheme.outline, MaterialTheme.shapes.small),
) {
    Step(Icons.Minus, "Less", value > 1) { onChange(value - 1) }
    Text(
        "$value",
        style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.W600, fontFeatureSettings = "tnum"),
        textAlign = TextAlign.Center,
        modifier = Modifier.widthIn(min = T.Space6).semantics { contentDescription = "Number" },
    )
    Step(Icons.Plus, "More", value < max) { onChange(value + 1) }
}

@Composable
private fun Step(icon: ImageVector, label: String, enabled: Boolean, onClick: () -> Unit) = Box(
    contentAlignment = Alignment.Center,
    modifier = Modifier.size(48.dp).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
) {
    Icon(
        icon,
        contentDescription = label,
        tint = if (enabled) MaterialTheme.colorScheme.onSurface else CairnTheme.colors.textSubtle,
        modifier = Modifier.size(T.SizeIcon),
    )
}

/** Seven round toggles, Sunday first. */
@Composable
private fun Weekdays(on: List<Int>, onToggle: (Int) -> Unit) = Row(Modifier.fillMaxWidth()) {
    dayNames.forEachIndexed { day, name ->
        val chosen = day in on
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .weight(1f)
                .height(48.dp)
                .toggleable(value = chosen, role = Role.Checkbox) { onToggle(day) }
                .semantics {
                    contentDescription = name
                    stateDescription = if (chosen) "On" else "Off"
                },
        ) {
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .size(44.dp)
                    .clip(CircleShape)
                    .background(if (chosen) MaterialTheme.colorScheme.primary else Color.Transparent)
                    .border(1.dp, if (chosen) Color.Transparent else CairnTheme.colors.borderStrong, CircleShape),
            ) {
                Text(
                    name.take(1),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (chosen) MaterialTheme.colorScheme.onPrimary else CairnTheme.colors.textSoft,
                    modifier = Modifier.clearAndSetSemantics {},
                )
            }
        }
    }
}
