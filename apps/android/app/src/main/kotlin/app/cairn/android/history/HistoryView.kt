package app.cairn.android.history

import app.cairn.android.CairnJson
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicLogRequest
import app.cairn.android.api.model.CheckinMoodInput
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.Extras
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.HistoryGame
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.data.KeptHistory
import app.cairn.android.data.QueuedOp
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.today.DaySource
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/** How many days stay on the phone. */
const val KEPT_HISTORY = 30

/** Basics can be ticked for today and the days before it, this many in all: a day can end before they are. */
const val TICKABLE_DAYS = 7L

/** How far back. */
enum class Range(val label: String, val days: Int?) {
    MONTH("30 days", KEPT_HISTORY),
    QUARTER("90 days", 90),
    ALL("All", null),
}

/** A number on a day's row, beside its icon: "3/4". [said]: in full, for a screen reader. */
data class DayFact(val measure: Measure, val short: String, val said: String)

/** What the day held, short enough to stand beside its faces: the day's page has the rest. */
val HistoryDay.facts: List<DayFact>
    get() {
        val basics = basicsDone.size + importedDone.size
        return listOfNotNull(
            DayFact(Measure.BASICS, listOfNotNull(basics, basicsThere).joinToString("/"), basicsText(basics.toDouble(), basicsThere?.toDouble())).takeIf { basics > 0 },
            DayFact(Measure.TASKS, "${tasksDone.size}", count(tasksDone.size, "task")).takeIf { tasksDone.isNotEmpty() },
            events?.count?.takeIf { it > 0 }?.let { DayFact(Measure.EVENTS, "$it", count(it, "event")) },
            screenMinutes?.let { DayFact(Measure.SCREEN, hoursText(it), "${minutesText(it)} of screen time") },
        )
    }

/** Whether it has work events, or null where they weren't told apart. */
val HistoryDay.hasWork: Boolean? get() = events?.withoutBusy?.let { events.count > it.count }

private val monthAndDay = DateTimeFormatter.ofPattern("MMM d", Locale.US)

/** "Dec 5", "Dec 3 – 5", "Nov 30 – Dec 6", with the year when it isn't this one. */
fun daysText(first: LocalDate, last: LocalDate, today: LocalDate): String {
    fun LocalDate.written(year: Boolean) = format(monthAndDay) + if (year) ", ${this.year}" else ""
    // A week over New Year reads well without it.
    if (first.year != last.year && last > first.plusDays(6)) return "${first.written(true)} – ${last.written(true)}"
    val year = last.year != today.year
    return when {
        first == last -> last.written(year)
        first.month == last.month -> "${first.written(false)} – ${last.dayOfMonth}" + if (year) ", ${last.year}" else ""
        else -> "${first.written(false)} – ${last.written(year)}"
    }
}

/** "This week", "Last week", "Dec 7 – 13" */
fun weekTitle(monday: LocalDate, today: LocalDate): String = when (monday) {
    weekOf(today) -> "This week"
    weekOf(today).minusWeeks(1) -> "Last week"
    else -> daysText(monday, monday.plusDays(6), today)
}

/** One game on one day, in the order first played. */
data class GameDay(val name: String, val sessions: List<HistoryGame>) {
    val minutes get() = sessions.sumOf { it.minutes }
}

val HistoryDay.gamesByName: List<GameDay> get() = games.groupBy { it.name }.map { (name, sessions) -> GameDay(name, sessions) }

/** What History shows. */
enum class HistoryPart(val label: String) {
    DAYS("Days"),
    PATTERNS("Patterns"),
}

/** Where the History tab stands. */
data class HistorySpot(
    val part: HistoryPart = HistoryPart.DAYS,
    /** How far back the days go. */
    val range: Range = Range.MONTH,
    /** And the patterns, which say little over a month. */
    val compared: Range = Range.QUARTER,
    val measure: Measure = Measure.SCREEN,
    /** The day whose page is open. */
    val open: LocalDate? = null,
) {
    /** The one for what's shown. */
    val shown get() = if (part == HistoryPart.PATTERNS) compared else range

    fun with(range: Range) = if (part == HistoryPart.PATTERNS) copy(compared = range) else copy(range = range)
}

/** The days known here, one after another and oldest first, up to the last one fetched. */
data class PastDays(
    val days: List<HistoryDay> = emptyList(),
    /** They go back to the first day there is. */
    val all: Boolean = false,
    /** When the newest were fetched (epoch ms). */
    val at: Long? = null,
    /** Fetching them again didn't work. */
    val failed: Boolean = false,
) {
    /** With the days in [fresh] in place of the ones here. [whole]: they're everything there is. */
    fun with(fresh: KeptHistory, whole: Boolean = false): PastDays {
        val first = fresh.days.firstOrNull()?.logicalDate
        val older = days.takeWhile { first != null && it.logicalDate < first }
        // With days missing in between, the older ones would pass for the days just before.
        val follows = older.lastOrNull()?.date?.plusDays(1)?.toString() == first
        return PastDays(if (follows) older + fresh.days else fresh.days, whole || (follows && all), fresh.at)
    }

    /** Null when some of them aren't here. */
    fun last(range: Range): List<HistoryDay>? = when {
        all -> if (range.days == null) days else days.takeLast(range.days)
        range.days != null && days.size >= range.days -> days.takeLast(range.days)
        else -> null
    }
}

/** Whether every word of [search] is somewhere in [said]. */
fun finds(search: String, said: List<String>): Boolean {
    val all = said.joinToString("\n").lowercase()
    return search.lowercase().split(Regex("\\s+")).all { it in all }
}

/** What the journal lists: an entry, or what was typed or said at a check-in. */
sealed interface Found {
    val id: String
    val at: Instant

    data class Entry(val entry: JournalEntry) : Found {
        override val id get() = entry.id
        override val at: Instant = Instant.parse(entry.recordedAt)
    }

    data class Note(val note: CheckinNote) : Found {
        override val id get() = note.id
        override val at: Instant = Instant.parse(note.at)
    }
}

/** The History tab, and the journal's entries for its own (SPEC 4.12, 4.13). */
data class HistoryView(
    val today: LocalDate,
    val spot: HistorySpot,
    /** Work events are counted and listed. */
    val showWork: Boolean,
    /** The basics there are now. */
    val basics: List<Basic>,
    /** Every entry, newest first. Null until they're on the phone. */
    val journal: List<JournalEntry>?,
    /** The notes from check-ins, null until they're here. */
    val notes: List<CheckinNote>?,
    private val past: PastDays,
    private val schedule: ScheduleResponse,
    private val extras: Extras,
) {
    private val entries by lazy { journal?.asReversed()?.groupBy { it.logicalDate } }

    /** With the entries as they are here: one may have changed since the days were fetched. */
    private fun HistoryDay.withJournal() = entries?.let { copy(journal = it[logicalDate].orEmpty()) } ?: this

    /** What can be under the mood in the chart: only what there can be, or is, something of. */
    fun measures(points: List<ChartPoint>): List<Measure> = Measure.entries.filter {
        when (it) {
            Measure.SCREEN -> points.any { point -> point.screen != null }
            Measure.EVENTS -> extras.calendar
            else -> true
        }
    }

    /** The chosen range, oldest first. Null when it isn't on the phone. */
    val days: List<HistoryDay>? by lazy { past.last(spot.range)?.map { (if (showWork) it else it.withoutWork()).withJournal() } }

    /** The days to find patterns in, as they were recorded. Null when they aren't on the phone. */
    val compared: List<HistoryDay>? get() = past.last(spot.compared)

    /** A day as it was recorded, work events included. */
    fun day(date: LocalDate): HistoryDay? = date.toString().let { on -> past.days.firstOrNull { it.logicalDate == on }?.withJournal() }

    /** The day an entry that's still on the phone belongs to. */
    fun dayOf(entry: WaitingEntry): LocalDate = LocalDate.parse(CheckinEngine.logicalDate(schedule, Instant.parse(entry.recordedAt)))

    /** What has every word of [search] in what it says, newest first. Without one that's every entry, and no check-in's note. */
    fun found(search: String): List<Found>? {
        val entries = journal?.filter { finds(search, it.keyPoints.orEmpty() + it.text) }?.map(Found::Entry) ?: return null
        val said = if (search.isBlank()) emptyList() else notes.orEmpty().filter { finds(search, listOf(it.text)) }.map(Found::Note)
        return (entries + said).sortedByDescending { it.at }
    }

    fun tickable(day: HistoryDay) = day.date > today.minusDays(TICKABLE_DAYS)

    /** The basics to tick on [day]: the ones there are now, and any since removed that were done. */
    fun basics(day: HistoryDay): List<Basic> =
        basics + day.basicIdsDone.zip(day.basicsDone).filter { (id) -> basics.none { it.id == id } }.map { (id, label) -> Basic(label, active = false, sort = 0, id = id) }

    companion object {
        fun of(past: PastDays, journal: List<JournalEntry>?, source: DaySource, spot: HistorySpot, today: LocalDate, notes: List<CheckinNote>? = null) = HistoryView(
            today = today,
            spot = spot,
            showWork = source.state.showPastWork,
            basics = source.schedule.basics,
            journal = journal,
            notes = notes,
            past = past.copy(days = withChanges(past.days, source.state.pastOps, source.schedule.basics).map { it.with(source.extras) }),
            schedule = source.schedule,
            extras = source.extras,
        )
    }
}

/**
 * Without the events of a calendar shared as free or busy only, which is work. Days from before
 * the events themselves were kept have only a count, and keep it.
 */
fun HistoryDay.withoutWork() = copy(
    events = events?.let { all -> all.withoutBusy?.let { all.copy(count = it.count, minutes = it.minutes) } ?: all },
    eventList = eventList?.filterNot { it.work },
)

/** Without what the server doesn't have set up, whatever was recorded while it did. */
private fun HistoryDay.with(extras: Extras) = copy(
    events = events.takeIf { extras.calendar },
    eventList = eventList.takeIf { extras.calendar },
)

/** [days] with a clip as [change] makes it, or without it. */
fun withClip(days: List<HistoryDay>, id: String, change: AudioClip?): List<HistoryDay> = days.map { day ->
    if (day.checkins.none { checkin -> checkin.clips.any { it.id == id } }) return@map day
    day.copy(checkins = day.checkins.map { checkin -> checkin.copy(clips = checkin.clips.mapNotNull { if (it.id == id) change else it }) })
}

/** [days] with the moods corrected and the basics ticked here since they were fetched. */
fun withChanges(days: List<HistoryDay>, changes: List<QueuedOp>, basics: List<Basic>): List<HistoryDay> = changes.fold(days) { all, op ->
    when (op.kind) {
        "mood" -> {
            val mood = CairnJson.decodeFromString(CheckinMoodInput.serializer(), op.body).mood
            all.map { day ->
                if (day.checkins.none { it.id == op.checkinId }) day else day.copy(checkins = day.checkins.map { if (it.id == op.checkinId) it.copy(mood = mood) else it })
            }
        }
        "basic" -> {
            val log = CairnJson.decodeFromString(BasicLogRequest.serializer(), op.body)
            all.map { if (it.logicalDate == log.logicalDate) it.ticked(op.basicId.orEmpty(), log.done, basics) else it }
        }
        else -> all
    }
}

private fun HistoryDay.ticked(id: String, done: Boolean, basics: List<Basic>): HistoryDay {
    val others = basicIdsDone.zip(basicsDone).filter { it.first != id }
    val label = basics.firstOrNull { it.id == id }?.label
    val ticked = if (done && label != null) others + (id to label) else others
    val order = basics.withIndex().associate { (n, basic) -> basic.id to n }
    val sorted = ticked.sortedBy { order[it.first] ?: Int.MAX_VALUE }
    // One that wasn't there yet that day is, once it's ticked, as on the server.
    val there = if (done) (basicIds + id).distinct() else basicIds
    return copy(basicIdsDone = sorted.map { it.first }, basicsDone = sorted.map { it.second }, basicIds = there, basicsTotal = there.size)
}
