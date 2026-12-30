package app.cairn.android.history

import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.WorthIt
import java.time.LocalDate

/** Days a factor needs each way, with it and without, before it's compared. */
const val MIN_DAYS = 10

/** In seconds. */
const val GAMES_LONG = 2 * 3600
const val SCREEN_LONG = 8 * 3600

/**
 * Something a day did or didn't have, held against mood (SPEC 4.12). [has] answers for a day, given
 * the one before it in the list, or gives null where the day doesn't count for it.
 */
class Factor(val label: String, val has: (day: HistoryDay, before: HistoryDay?) -> Boolean?)

/** Average mood on the days with a factor and the days without it. Only days with a mood count. */
data class FactorMood(val label: String, val withDays: Int, val withoutDays: Int, val with: Double?, val without: Double?) {
    val enough get() = withDays >= MIN_DAYS && withoutDays >= MIN_DAYS

    /** How much higher mood was with it. */
    val difference get() = (with ?: 0.0) - (without ?: 0.0)
}

/**
 * Only days it was there count, so days before it was added aren't "not done". Neither is a day
 * with no basics ticked at all: more likely nothing was ticked than nothing done.
 */
fun basicFactor(id: String, label: String) = Factor(label) { day, _ ->
    if (id !in day.basicIds || day.basicIdsDone.isEmpty()) null else id in day.basicIdsDone
}

/** On the PC and the phone together. Days neither recorded don't count. */
private fun screenFactor(label: String, atLeast: Int, seconds: (HistoryDay) -> Int) = Factor(label) { day, _ ->
    if (day.screenTime == null && day.phoneScreenTime == null) null else seconds(day) >= atLeast
}

val DAY_FACTORS = listOf(
    screenFactor("${GAMES_LONG / 3600}h+ of games", GAMES_LONG) { (it.screenTime?.games ?: 0) + (it.phoneScreenTime?.games ?: 0) },
    screenFactor("${SCREEN_LONG / 3600}h+ of screen time", SCREEN_LONG) { (it.screenTime?.seconds ?: 0) + (it.phoneScreenTime?.seconds ?: 0) },
    // An answered 2 AM check-in belongs to the day before. That day needs check-ins of Cairn's own,
    // so imported days and gaps don't read as early nights.
    Factor("After a late night") { day, before ->
        if (before == null || before.date.plusDays(1) != day.date || before.checkins.isEmpty()) {
            null
        } else {
            before.checkins.any { it.slot == Slot.LATE_NIGHT && it.respondedAt != null }
        }
    },
    // Days from before they were told apart don't count.
    Factor("Work events") { day, _ -> day.events?.let { all -> all.withoutBusy?.let { all.count > it.count } } },
)

/** Every basic with its name: the ones there are now, and any since removed that were ticked in [days]. */
fun basicFactors(days: List<HistoryDay>, basics: List<Basic>): List<Factor> =
    (days.flatMap { it.basicIdsDone.zip(it.basicsDone) }.toMap() + basics.associate { it.id to it.label }).map { (id, label) -> basicFactor(id, label) }

/**
 * Each factor's mood with and without it. Today is left out: it isn't over. The ones with enough days
 * come first, by how much higher mood was with them, then the rest by name.
 */
fun moodByFactor(days: List<HistoryDay>, factors: List<Factor>, today: LocalDate): List<FactorMood> =
    factors.mapNotNull { factor ->
        val with = mutableListOf<Double>()
        val without = mutableListOf<Double>()
        days.forEachIndexed { i, day ->
            if (day.date == today || day.moods.isEmpty()) return@forEachIndexed
            val has = factor.has(day, days.getOrNull(i - 1)) ?: return@forEachIndexed
            (if (has) with else without) += day.moods.average()
        }
        if (with.isEmpty() && without.isEmpty()) return@mapNotNull null
        FactorMood(factor.label, with.size, without.size, with.takeIf { it.isNotEmpty() }?.average(), without.takeIf { it.isNotEmpty() }?.average())
    }.sortedWith(compareBy<FactorMood> { !it.enough }.thenByDescending { if (it.enough) it.difference else 0.0 }.thenBy { it.label })

/** [worth]: the answers to "Worth it?", which long sessions of some games end with. */
data class GameTotal(val name: String, val minutes: Int, val sessions: Int, val worth: Map<WorthIt, Int>)

/** Every game played in [days], most time first. */
fun gameTotals(days: List<HistoryDay>): List<GameTotal> =
    days.flatMap { it.games }.groupBy { it.name }.map { (name, sessions) ->
        GameTotal(name, sessions.sumOf { it.minutes }, sessions.size, sessions.mapNotNull { it.worthIt }.groupingBy { it }.eachCount())
    }.sortedWith(compareByDescending<GameTotal> { it.minutes }.thenBy { it.name })

/** "5 yes · 1 no": only the answers given. Null without any. */
fun worthText(worth: Map<WorthIt, Int>): String? =
    WorthIt.entries.mapNotNull { answer -> worth[answer]?.let { "$it ${answer.value}" } }.joinToString(" · ").ifEmpty { null }
