package app.cairn.android.history

import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.JournalEntry
import java.time.DayOfWeek
import java.time.LocalDate
import java.time.temporal.TemporalAdjusters

/** History's weeks run Monday to Sunday, as their averages do. The calendar's start on Sunday. */
fun weekOf(day: LocalDate): LocalDate = day.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))

val HistoryDay.date: LocalDate get() = LocalDate.parse(logicalDate)
val JournalEntry.date: LocalDate get() = LocalDate.parse(logicalDate)
val CheckinNote.date: LocalDate get() = LocalDate.parse(logicalDate)

/** A line in the list of days: a day, or days in a row with nothing recorded. */
sealed interface Line {
    data class Day(val day: HistoryDay) : Line
    data class Empty(val first: LocalDate, val last: LocalDate) : Line
}

/** A week's lines, or a long stretch with nothing recorded between two weeks. */
sealed interface Block {
    data class Week(val monday: LocalDate, val lines: List<Line>) : Block
    data class Gap(val first: LocalDate, val last: LocalDate) : Block
}

val HistoryDay.isEmpty
    get() = checkins.isEmpty() && basicsDone.isEmpty() && tasksDone.isEmpty() && screenTime == null && phoneScreenTime == null &&
        games.isEmpty() && notes.isEmpty() && imported.isEmpty() && importedDone.isEmpty() && journal.isEmpty()

/** Whether there's a whole week in it, Monday to Sunday. */
private val Line.Empty.holdsWeek get() = weekOf(first.plusDays(6)).plusDays(6) <= last

/** Newest first: each run of days with nothing recorded is one line. Today always has its own. */
private fun lines(days: List<HistoryDay>, today: LocalDate): List<Line> {
    val out = mutableListOf<Line>()
    for (day in days.asReversed()) {
        val last = out.lastOrNull()
        when {
            !day.isEmpty || day.date == today -> out += Line.Day(day)
            last is Line.Empty -> out[out.lastIndex] = last.copy(first = day.date)
            else -> out += Line.Empty(day.date, day.date)
        }
    }
    return out
}

/** Split where weeks start, newest first, so each week holds its own empty days. */
private fun Line.Empty.byWeek(): List<Line.Empty> =
    generateSequence(last) { weekOf(it).minusDays(1) }.takeWhile { it >= first }.map { Line.Empty(maxOf(weekOf(it), first), it) }.toList()

/**
 * The days by week, newest first (SPEC 4.12), from [days], oldest first. An empty stretch with a
 * whole week in it is one gap, the days at its ends included; a shorter one is a line in its week.
 * With nothing recorded before today it's only today: Cairn may be new, and the days before it say nothing.
 */
fun dayList(days: List<HistoryDay>, today: LocalDate): List<Block> {
    val isNew = days.all { it.isEmpty || it.date == today }
    val blocks = mutableListOf<Block>()
    fun add(line: Line, on: LocalDate) {
        val week = blocks.lastOrNull()
        if (week is Block.Week && week.monday == weekOf(on)) {
            blocks[blocks.lastIndex] = week.copy(lines = week.lines + line)
        } else {
            blocks += Block.Week(weekOf(on), listOf(line))
        }
    }
    for (line in lines(if (isNew) days.takeLast(1) else days, today)) {
        when (line) {
            is Line.Day -> add(line, line.day.date)
            is Line.Empty -> if (line.holdsWeek) blocks += Block.Gap(line.first, line.last) else line.byWeek().forEach { add(it, it.last) }
        }
    }
    return blocks
}
