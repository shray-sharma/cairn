package app.cairn.android.widget

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.util.Log
import androidx.compose.ui.graphics.Color
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.unit.ColorProvider
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import app.cairn.android.Clock
import app.cairn.android.checkin.Checkins
import app.cairn.android.checkin.SyncResult
import app.cairn.android.synced
import app.cairn.android.viaTailscale
import java.time.Instant
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/** The home-screen widgets there are (SPEC 4.11). */
enum class HomeWidget(val label: String, val about: String, private val receiver: Class<out GlanceAppWidgetReceiver>) {
    TODAY("Today", "Picks, the backlog and basics.", TodayWidgetReceiver::class.java),
    AGENDA("Agenda", "Events for the next two weeks.", UpcomingWidgetReceiver::class.java),
    ;

    fun placed(context: Context) = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, receiver)).isNotEmpty()

    /** Asks the home screen to add it, which asks where. */
    fun add(context: Context) = AppWidgetManager.getInstance(context).requestPinAppWidget(ComponentName(context, receiver), null, null)
}

/** A widget's line about syncing. [quiet]: nothing is wrong. */
data class SyncNote(val text: String, val quiet: Boolean = false)

/** Redraws them after anything they show changes. */
object Widgets {
    suspend fun update(context: Context) {
        Clock.read(context)
        // A widget that fails to draw must never break a sync or an answer.
        runCatching { reload(context, TodayWidget()) }.onFailure { Log.w("Widgets", "today: $it") }
        runCatching { reload(context, UpcomingWidget()) }.onFailure { Log.w("Widgets", "agenda: $it") }
    }

    /**
     * Bumped on every update. A widget reads its data inside composition, keyed on this, because
     * Glance keeps a widget's session alive for a while after a tap and only recomposes it on
     * update: data read once in provideGlance would stay stale (Hide work did nothing).
     */
    val VERSION = longPreferencesKey("data_version")

    /** Makes every placed copy of [widget] read its data again and redraw. */
    suspend fun reload(context: Context, widget: GlanceAppWidget) {
        val ids = GlanceAppWidgetManager(context).getGlanceIds(widget.javaClass)
        for (id in ids) {
            updateAppWidgetState(context, id) { it[VERSION] = System.nanoTime() }
            widget.update(context, id)
        }
    }

    /** How long without reaching Cairn before the widgets say so. */
    const val UNREACHABLE_AFTER_MS = 60 * 60 * 1000L

    /**
     * What a widget says when the last sync that reached Cairn is over an hour old, else null. It
     * names Tailscale where that's the way to the server. Without a [serverUrl] it only syncs at
     * home, and says quietly when it last did. Never before a first sync, so a new install stays quiet.
     */
    fun unreachable(lastReachedAt: Long?, now: Long, serverUrl: String?, zone: ZoneId = ZoneId.systemDefault()): SyncNote? = when {
        lastReachedAt == null || now - lastReachedAt <= UNREACHABLE_AFTER_MS -> null
        serverUrl == null -> SyncNote(synced(lastReachedAt, Instant.ofEpochMilli(now), zone), quiet = true)
        viaTailscale(serverUrl) -> SyncNote("Can't reach Cairn. Check Tailscale.")
        else -> SyncNote("Can't reach Cairn")
    }

    /** True while any Cairn widget is on the home screen. */
    fun anyPlaced(context: Context): Boolean = HomeWidget.entries.any { it.placed(context) }

    fun color(c: Color) = ColorProvider(c)
}

/**
 * Refreshes the widgets' data from the server. One-off runs (a widget update, a tick) retry while
 * Cairn can't be reached, 1, 2, 3… min apart, so the widgets reload soon after Tailscale is back.
 * The periodic run (every 15 min while a widget is placed) covers longer gaps.
 */
class WidgetSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val result = Checkins.sync(applicationContext)
        val periodic = inputData.getBoolean(PERIODIC, false)
        return if (result == SyncResult.UNREACHABLE && !periodic && runAttemptCount < MAX_RETRIES) {
            Result.retry()
        } else {
            Result.success()
        }
    }

    companion object {
        private const val PERIODIC = "periodic"
        private const val ONE_OFF = "widget-sync"
        private const val REFRESH = "widget-refresh"

        /** With linear backoff from 1 min, 14 retries reach a 15 min gap, where the periodic run takes over. */
        private const val MAX_RETRIES = 14

        private val network = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun kick(context: Context) {
            val request = OneTimeWorkRequestBuilder<WidgetSyncWorker>()
                .setConstraints(network)
                .setBackoffCriteria(BackoffPolicy.LINEAR, 1, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(ONE_OFF, ExistingWorkPolicy.KEEP, request)
        }

        /** Starts the 15 min refresh if it isn't running. */
        fun schedule(context: Context) {
            val request = PeriodicWorkRequestBuilder<WidgetSyncWorker>(15, TimeUnit.MINUTES)
                .setConstraints(network)
                .setInputData(workDataOf(PERIODIC to true))
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(REFRESH, ExistingPeriodicWorkPolicy.KEEP, request)
        }

        /** Stops the 15 min refresh once no widget is left. */
        fun unscheduleIfUnused(context: Context) {
            if (!Widgets.anyPlaced(context)) WorkManager.getInstance(context).cancelUniqueWork(REFRESH)
        }
    }
}
