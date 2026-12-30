package app.cairn.android.history

import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.ImportSource
import app.cairn.android.api.model.PhoneScreenTimeDay
import app.cairn.android.api.model.ScreenTimeDay
import app.cairn.android.ui.MoodWords
import java.time.LocalDate
import kotlin.math.roundToInt

/** What's under the mood in the chart. */
enum class Measure(val label: String) {
    SCREEN("Screen time"),
    BASICS("Basics"),
    TASKS("Tasks done"),
    EVENTS("Events"),
}

/** The average of a day's moods, with the lowest and highest: of a week, its days'. */
data class Moods(val average: Double, val low: Double, val high: Double)

/** One day of the chart, or one week, where every number is the average of its days. */
data class ChartPoint(
    /** The day, or the week's Monday. */
    val date: LocalDate,
    /** Null without a check-in. */
    val mood: Moods? = null,
    val answers: Int = 0,
    /** The app the moods were imported from ("Daylio"). Null for Cairn's own. */
    val moodFrom: String? = null,
    /** Minutes on the PC and the phone together. Null where neither recorded any. */
    val screen: Double? = null,
    val basics: Double = 0.0,
    /** How many there were that day, imported goals included. Null before there were any. */
    val basicsTotal: Double? = null,
    /** The app the day's imported goals came from ("Finch"): they count as basics. */
    val basicsFrom: String? = null,
    val tasks: Double = 0.0,
    /** Null where the calendar wasn't recorded. */
    val events: Double? = null,
) {
    fun value(measure: Measure) = when (measure) {
        Measure.SCREEN -> screen
        Measure.BASICS -> basics
        Measure.TASKS -> tasks
        Measure.EVENTS -> events
    }

    /** The measure in words, or null where nothing was recorded for it. */
    fun text(measure: Measure): String? = when (measure) {
        Measure.SCREEN -> screen?.let { minutesText(it.roundToInt()) }
        Measure.BASICS -> basicsText(basics, basicsTotal).takeUnless { basicsTotal == null && basics == 0.0 }
        Measure.TASKS -> count(tasks, "task")
        Measure.EVENTS -> events?.let { count(it, "event") }
    }
}

/** More days than this and the chart is by week: a point for each day is mostly noise by then. */
const val MAX_DAILY = 45

val ImportSource.label get() = when (this) {
    ImportSource.DAYLIO -> "Daylio"
    ImportSource.FINCH -> "Finch"
}

/** Every mood of a day: its check-ins', then the imported ones. */
val HistoryDay.moods: List<Int> get() = checkins.mapNotNull { it.mood } + imported.mapNotNull { it.mood }

/** Imported goals that were done count both as done and as there. Null on days before Cairn had basics. */
val HistoryDay.basicsThere: Int? get() = if (basicsTotal == 0) null else basicsTotal + importedDone.size

/** The word for a mood or energy, 1 to 5. An average takes the nearest. */
fun List<String>.word(level: Double) = this[level.roundToInt().coerceIn(1, size) - 1]

/** "2h 05m", "40m" */
fun minutesText(minutes: Int): String = if (minutes < 60) "${maxOf(minutes, 0)}m" else "${minutes / 60}h ${"%02d".format(minutes % 60)}m"

/** To the nearest hour, "13h", or "45m" under one. */
fun hoursText(minutes: Int): String = if (minutes < 60) minutesText(minutes) else "${(minutes + 30) / 60}h"

/** With a dot between. Where a line breaks, it's after one of them. */
fun List<String>.dotted() = joinToString("\u00A0· ") { it.replace(' ', '\u00A0') }

/** 2, or 2.5 for an average. */
private fun number(n: Double) = if (n % 1 == 0.0) n.toInt().toString() else n.toString()

/** "1 task", "2 tasks", "2.5 tasks" */
fun count(n: Double, one: String) = "${number(n)} $one${if (n == 1.0) "" else "s"}"
fun count(n: Int, one: String) = count(n.toDouble(), one)

/** "5 of 8 basics", or "4 basics" where the day's total isn't known. */
fun basicsText(done: Double, total: Double?): String = if (total == null) count(done, "basic") else "${number(done)} of ${count(total, "basic")}"

val ScreenTimeDay.seconds get() = games + youtube + reddit + other
val PhoneScreenTimeDay.seconds get() = listOf(games, youtube, twitch, browser, social, video, other).sumOf { it ?: 0 }

/** Minutes on the PC and the phone together, or null where neither recorded any. */
val HistoryDay.screenMinutes: Int?
    get() = if (screenTime == null && phoneScreenTime == null) null else (((screenTime?.seconds ?: 0) + (phoneScreenTime?.seconds ?: 0)) / 60.0).roundToInt()

private fun List<ImportSource>.names() = distinct().joinToString(", ") { it.label }.ifEmpty { null }

fun chartPoints(days: List<HistoryDay>): List<ChartPoint> = days.map { d ->
    val moods = d.moods
    ChartPoint(
        date = d.date,
        mood = if (moods.isEmpty()) null else Moods(moods.average(), moods.min().toDouble(), moods.max().toDouble()),
        answers = moods.size,
        moodFrom = d.imported.filter { it.mood != null }.map { it.source }.names(),
        screen = d.screenMinutes?.toDouble(),
        basics = (d.basicsDone.size + d.importedDone.size).toDouble(),
        basicsTotal = d.basicsThere?.toDouble(),
        basicsFrom = d.importedDone.map { it.source }.names(),
        tasks = d.tasksDone.size.toDouble(),
        events = d.events?.count?.toDouble(),
    )
}

private fun List<Double>.averageOrNull() = if (isEmpty()) null else average()
private fun Double.toTenths() = (this * 10).roundToInt() / 10.0

/** Each app once, from the days' own lists. */
private fun List<String?>.apps() = flatMap { it?.split(", ").orEmpty() }.distinct().joinToString(", ").ifEmpty { null }

/**
 * Days as weeks: averages over the days there's something for, so a week that isn't over, or was
 * only partly recorded, still compares with the others.
 */
fun weekPoints(days: List<ChartPoint>): List<ChartPoint> = days.groupBy { weekOf(it.date) }.map { (monday, week) ->
    val moods = week.mapNotNull { it.mood?.average }
    ChartPoint(
        date = monday,
        mood = if (moods.isEmpty()) null else Moods(moods.average(), moods.min(), moods.max()),
        answers = week.sumOf { it.answers },
        moodFrom = week.map { it.moodFrom }.apps(),
        screen = week.mapNotNull { it.screen }.averageOrNull()?.roundToInt()?.toDouble(),
        // Days before there were basics have none to average, unless something was imported.
        basics = week.filter { it.basicsTotal != null || it.basics > 0 }.map { it.basics }.averageOrNull()?.toTenths() ?: 0.0,
        basicsTotal = week.mapNotNull { it.basicsTotal }.averageOrNull()?.toTenths(),
        basicsFrom = week.map { it.basicsFrom }.apps(),
        tasks = week.map { it.tasks }.average().toTenths(),
        events = week.mapNotNull { it.events }.averageOrNull()?.toTenths(),
    )
}

/**
 * "Good · Bad to Great · 3 check-ins": the average's nearest word, the range if it varied, and the
 * app it came from. A week's range is its days' averages, and says so.
 */
fun ChartPoint.moodText(weekly: Boolean = false): String {
    val mood = mood ?: return "No check-ins"
    val low = MoodWords.word(mood.low)
    val high = MoodWords.word(mood.high)
    return listOfNotNull(
        MoodWords.word(mood.average),
        "${if (weekly) "days from " else ""}$low to $high".takeIf { low != high },
        "$answers check-ins".takeIf { answers > 1 },
        moodFrom,
    ).dotted()
}
