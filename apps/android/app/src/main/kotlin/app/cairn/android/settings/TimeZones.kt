package app.cairn.android.settings

import android.icu.text.TimeZoneFormat
import android.icu.text.TimeZoneNames
import android.icu.util.TimeZone
import android.icu.util.ULocale
import java.text.Collator
import java.time.Duration
import java.time.Instant
import java.util.Locale

/** A time zone to choose, by its city, with the name its clocks go by ("Central Time"). */
data class Zone(val id: String, val city: String, val name: String)

object TimeZones {
    private val names by lazy { TimeZoneNames.getInstance(ULocale.US) }

    /** Some zones have an older name for the same place: Asia/Calcutta and Asia/Kolkata. */
    private fun canonical(id: String) = TimeZone.getCanonicalID(id) ?: id

    fun same(a: String, b: String) = canonical(a) == canonical(b)

    /** "Chicago" for America/Chicago, "Knox, Indiana" for America/Indiana/Knox. */
    fun city(id: String): String = when (val zone = canonical(id)) {
        // Android 12 has its old name.
        "Europe/Kiev" -> "Kyiv"
        else -> names.getExemplarLocationName(zone) ?: id.substringAfterLast('/').replace('_', ' ')
    }

    /** Every time zone, by city. It takes a moment to put together. */
    fun all(now: Instant): List<Zone> {
        val format = TimeZoneFormat.getInstance(ULocale.US)
        val order = compareBy<Zone, String>(Collator.getInstance(Locale.US)) { it.city }
        return TimeZone.getAvailableIDs(TimeZone.SystemTimeZoneType.CANONICAL_LOCATION, null, null)
            .map { Zone(it, city(it), format.format(TimeZoneFormat.Style.GENERIC_LONG, TimeZone.getTimeZone(it), now.toEpochMilli())) }
            .sortedWith(order)
    }

    /** Whether clocks in two zones show the same time, now and through the coming year. */
    fun sameClock(a: String, b: String, now: Instant): Boolean {
        val (one, other) = listOf(a, b).map { TimeZone.getTimeZone(it) }
        // Weekly: summer time can start on different days, never less than a week apart.
        return (0L..52L).map { now.plus(Duration.ofDays(it * 7)).toEpochMilli() }.all { one.getOffset(it) == other.getOffset(it) }
    }

    /**
     * The zones with every word typed in them, as the desktop finds them: first the ones whose city
     * starts with it, then those whose name is just that ("Central Time" before "Central European
     * Time"), or starts with it.
     */
    fun find(zones: List<Zone>, text: String): List<Zone> {
        val typed = text.trim().lowercase()
        if (typed.isEmpty()) return zones
        val words = typed.split(Regex("\\s+"))
        return zones.filter { zone -> "${zone.city} ${zone.name} ${zone.id}".lowercase().let { all -> words.all { it in all } } }.sortedBy {
            val name = it.name.lowercase()
            when {
                it.city.lowercase().startsWith(typed) -> 0
                name == typed -> 1
                name.startsWith(typed) -> 2
                else -> 3
            }
        }
    }
}
