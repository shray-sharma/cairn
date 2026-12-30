package app.cairn.android

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Process
import app.cairn.android.api.model.LogicalDay
import app.cairn.android.api.model.PhoneScreenTimeDay
import java.time.Instant

/**
 * Phone screen time (SPEC 4.6c): time apps spent in the foreground, from Android's usage stats,
 * summed per logical day into games / YouTube / Twitch / browser / social / video / other.
 * Only the totals leave the phone.
 */
object PhoneUsage {
    /** The one-time Usage access permission, granted in system settings. */
    fun hasAccess(context: Context): Boolean {
        val ops = context.getSystemService(AppOpsManager::class.java)
        val mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /**
     * One foreground change: [resumed] true when the app came to the front, false when it left.
     * A null [pkg] is the screen going off.
     */
    data class Event(val pkg: String?, val resumed: Boolean, val at: Long)

    /**
     * Seconds per category between [from] and [to]. An app already in front at [from] (left
     * without coming forward in the window) counts from [from]; one still in front counts to
     * [to]. When the screen goes off, everything stops. [categoryOf] returns null for what
     * isn't counted (the home screen, the system UI).
     */
    fun sum(events: List<Event>, from: Long, to: Long, categoryOf: (String) -> String?): Map<String, Long> {
        val millis = mutableMapOf<String, Long>()
        val since = mutableMapOf<String, Long>()
        val seen = mutableSetOf<String>()
        fun add(pkg: String, start: Long, end: Long) {
            val category = categoryOf(pkg) ?: return
            val ms = minOf(end, to) - maxOf(start, from)
            if (ms > 0) millis[category] = (millis[category] ?: 0L) + ms
        }
        for (e in events) {
            if (e.at > to) break
            if (e.pkg == null) {
                for ((pkg, start) in since) add(pkg, start, e.at)
                since.clear()
                continue
            }
            if (e.resumed) {
                since.putIfAbsent(e.pkg, e.at)
            } else {
                val start = since.remove(e.pkg) ?: if (e.pkg !in seen) from else null
                if (start != null) add(e.pkg, start, e.at)
            }
            seen += e.pkg
        }
        for ((pkg, start) in since) add(pkg, start, to)
        return millis.mapValues { it.value / 1000 }
    }

    /** The phone's totals for [day], up to [now]; null without Usage access or before the day. */
    fun day(context: Context, day: LogicalDay, now: Long): PhoneScreenTimeDay? {
        if (!hasAccess(context)) return null
        val from = Instant.parse(day.startsAt).toEpochMilli()
        val to = minOf(Instant.parse(day.endsAt).toEpochMilli(), now)
        if (to <= from) return null
        val stats = context.getSystemService(UsageStatsManager::class.java)
        // Start a little early, to see an app that was already in front at the boundary.
        val raw = stats.queryEvents(from - LOOKBACK_MS, to)
        val events = mutableListOf<Event>()
        val e = UsageEvents.Event()
        while (raw.hasNextEvent()) {
            raw.getNextEvent(e)
            when (e.eventType) {
                UsageEvents.Event.ACTIVITY_RESUMED -> events += Event(e.packageName, true, e.timeStamp)
                UsageEvents.Event.ACTIVITY_PAUSED -> events += Event(e.packageName, false, e.timeStamp)
                UsageEvents.Event.SCREEN_NON_INTERACTIVE -> events += Event(null, false, e.timeStamp)
            }
        }
        val categories = Categories(context)
        val seconds = sum(events, from, to, categories::of)
        fun of(category: String) = (seconds[category] ?: 0L).toInt()
        return PhoneScreenTimeDay(
            games = of("games"),
            youtube = of("youtube"),
            twitch = of("twitch"),
            browser = of("browser"),
            social = of("social"),
            video = of("video"),
            other = of("other"),
        )
    }

    private const val LOOKBACK_MS = 6 * 3600_000L

    /** An app's category, from the category it declares, else a short list of known apps. */
    private class Categories(context: Context) {
        private val pm = context.packageManager
        private val skipped = setOfNotNull(
            "com.android.systemui",
            pm.resolveActivity(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), PackageManager.MATCH_DEFAULT_ONLY)
                ?.activityInfo?.packageName,
        )
        private val cache = mutableMapOf<String, String?>()

        fun of(pkg: String): String? = cache.getOrPut(pkg) {
            if (pkg in skipped) return@getOrPut null
            KNOWN[pkg] ?: runCatching { pm.getApplicationInfo(pkg, 0) }.getOrNull()?.let(::declared) ?: "other"
        }

        private fun declared(info: ApplicationInfo): String? = when (info.category) {
            ApplicationInfo.CATEGORY_GAME -> "games"
            ApplicationInfo.CATEGORY_VIDEO -> "video"
            ApplicationInfo.CATEGORY_SOCIAL -> "social"
            else -> null
        }
    }

    /**
     * Apps with a category of their own (YouTube, Twitch, Browser), and ones that often don't
     * declare theirs. Checked before the declared category.
     */
    private val KNOWN = mapOf(
        "com.google.android.youtube" to "youtube",
        "app.revanced.android.youtube" to "youtube",
        "tv.twitch.android.app" to "twitch",
        "org.mozilla.firefox" to "browser",
        "org.mozilla.firefox_beta" to "browser",
        "org.mozilla.fenix" to "browser",
        "com.android.chrome" to "browser",
        "com.brave.browser" to "browser",
        "com.microsoft.emmx" to "browser",
        "com.sec.android.app.sbrowser" to "browser",
        "com.reddit.frontpage" to "social",
        "com.instagram.android" to "social",
        "com.zhiliaoapp.musically" to "social",
        "com.twitter.android" to "social",
        "com.facebook.katana" to "social",
        "com.discord" to "social",
        "com.netflix.mediaclient" to "video",
    )
}
