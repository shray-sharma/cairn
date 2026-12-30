package app.cairn.android

import java.time.Duration
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale

// How it stands with the server, for a phone that only syncs at home (SPEC 4.14): being away is normal.

private val QUIET_FOR: Duration = Duration.ofHours(1)

/** "Synced 8:40 AM", "Synced yesterday", then "Synced Dec 20". */
fun synced(at: Long, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String {
    val then = Instant.ofEpochMilli(at).atZone(zone)
    return "Synced " + when (ChronoUnit.DAYS.between(then.toLocalDate(), now.atZone(zone).toLocalDate())) {
        0L -> then.format(Clock.format)
        1L -> "yesterday"
        else -> then.format(DateTimeFormatter.ofPattern("MMM d", Locale.US))
    }
}

/** Nothing to say about the last hour, or before the first sync. */
fun quietLine(at: Long?, now: Instant, zone: ZoneId = ZoneId.systemDefault()): String? =
    at?.takeIf { it < now.toEpochMilli() - QUIET_FOR.toMillis() }?.let { synced(it, now, zone) }

/** The server can't be reached, or couldn't be and is being checked again. */
val Home.away: Boolean get() = connection == Connection.Unreachable || (connection == Connection.Checking && missed)

/** There's a way to look for it. A phone that only syncs at home needs a Wi-Fi, whichever: it may be a new router. */
val Home.canTryAgain: Boolean get() = !pairing.homeOnly || phone.wifi != OnWifi.NO

/** How it stands, for Settings. */
val Home.status: String
    get() = when (connection) {
        Connection.Checking -> "Checking…"
        is Connection.Ok -> "Connected"
        Connection.Unreachable -> if (pairing.homeOnly && phone.wifi != OnWifi.HOME) "Away from home Wi-Fi" else "Not connected"
    }
