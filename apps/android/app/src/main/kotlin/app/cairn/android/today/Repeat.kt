package app.cairn.android.today

import app.cairn.android.api.model.RepeatUnit
import app.cairn.android.api.model.TaskRepeat
import java.security.MessageDigest
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.YearMonth
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.time.temporal.TemporalAdjusters
import java.util.Locale

// When a repeating task is next due (SPEC 4.2b): a twin of packages/shared/src/repeat.ts, which the
// phone needs offline. Both run the cases in packages/shared/repeat-cases.json.

/** 0 is Sunday. */
val LocalDate.weekdayNumber: Int get() = dayOfWeek.value % 7

/** A day of a month, or the month's last day when it has no such day. */
private fun inMonth(month: YearMonth, day: Int): LocalDate = month.atDay(minOf(day, month.lengthOfMonth()))

/** Weeks start on Sunday. */
private fun weekOf(day: LocalDate) = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.SUNDAY))

/**
 * The first day on or after [onOrAfter] that a rule with certain days falls on, never before its
 * `from`. One that counts from when it's done has no days of its own: any day will do.
 */
fun firstRepeat(repeat: TaskRepeat, onOrAfter: LocalDate): LocalDate {
    val from = repeat.from?.let(LocalDate::parse)
    if (repeat.afterDone || from == null) return onOrAfter
    val start = maxOf(onOrAfter, from)
    val every = repeat.every.toLong()

    if (repeat.unit == RepeatUnit.MONTH) {
        val past = ChronoUnit.MONTHS.between(YearMonth.from(from), YearMonth.from(start)) % every
        var month = YearMonth.from(start).plusMonths(if (past == 0L) 0 else every - past)
        while (true) {
            val date = inMonth(month, repeat.monthDay ?: 1)
            if (date >= start) return date
            month = month.plusMonths(every)
        }
    }

    val firstWeek = weekOf(from)
    var day = start
    val end = start.plusWeeks(every + 1)
    while (day < end) {
        if (ChronoUnit.WEEKS.between(firstWeek, weekOf(day)) % every == 0L && day.weekdayNumber in repeat.weekdays) return day
        day = day.plusDays(1)
    }
    error("A weekly rule with no weekdays")
}

/** The next day after [after]: for a task ticked or skipped then. */
fun nextRepeat(repeat: TaskRepeat, after: LocalDate): LocalDate {
    if (!repeat.afterDone) return firstRepeat(repeat, after.plusDays(1))
    val every = repeat.every.toLong()
    return when (repeat.unit) {
        RepeatUnit.MONTH -> inMonth(YearMonth.from(after).plusMonths(every), after.dayOfMonth)
        RepeatUnit.WEEK -> after.plusWeeks(every)
        RepeatUnit.DAY -> after.plusDays(every)
    }
}

/**
 * The id of the task that follows a finished repeating one, as the server makes it: the first 32
 * characters of the lowercase hex SHA-256 of `<id>:next`.
 */
fun nextTaskId(id: String): String = MessageDigest.getInstance("SHA-256").digest("$id:next".toByteArray()).take(16).joinToString("") { "%02x".format(it) }

/** "1st", "2nd", "11th" */
fun ordinal(n: Int): String {
    val suffix = if (n % 100 in 11..13) "th" else listOf("th", "st", "nd", "rd").getOrElse(n % 10) { "th" }
    return "$n$suffix"
}

/** "Mar 1" */
val monthAndDay: DateTimeFormatter = DateTimeFormatter.ofPattern("MMM d", Locale.US)

private val weekdayNames = listOf("Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat")

/** A repeat rule in words, the same as the PC's. [day]: the task's, for a yearly rule's month. */
fun repeatText(repeat: TaskRepeat, day: LocalDate?): String {
    val every = repeat.every
    val unit = repeat.unit.value
    if (repeat.afterDone) return "$every $unit${if (every == 1) "" else "s"} after it's done"
    val each = if (every == 1) "Every $unit" else "Every $every ${unit}s"
    if (repeat.unit == RepeatUnit.MONTH) {
        val monthDay = repeat.monthDay ?: 31
        val of = day ?: repeat.from?.let(LocalDate::parse)
        if (every == 12 && of != null) return "Every year on ${inMonth(YearMonth.from(of), monthDay).format(monthAndDay)}"
        return "$each on the ${if (monthDay == 31) "last day" else ordinal(monthDay)}"
    }
    val days = repeat.weekdays.sorted()
    val names = days.joinToString(", ") { weekdayNames[it] }
    return when {
        every > 1 -> "$each on $names"
        days.size == 7 -> "Every day"
        days == listOf(1, 2, 3, 4, 5) -> "Every weekday"
        else -> "Every $names"
    }
}
