package app.cairn.android.journal

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.IBinder
import app.cairn.android.MainActivity
import app.cairn.android.R
import app.cairn.android.voice.MAX_JOURNAL_SECONDS
import app.cairn.android.voice.Moment
import app.cairn.android.voice.Recorder
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

/**
 * Records a journal entry (SPEC 4.9e) in a foreground service, so it carries on with the screen
 * off or another app in front. The notification shows the time and Stop. On Stop the recording
 * goes to [JournalQueue], which uploads it when the server is reachable.
 */
class JournalService : Service() {
    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> start()
            ACTION_STOP -> finish(save = true)
            ACTION_CANCEL -> finish(save = false)
        }
        return START_NOT_STICKY
    }

    private fun start() {
        if (recorder != null) return
        val r = Recorder(this, MAX_JOURNAL_SECONDS)
        try {
            r.start(onMoment = { heard(it, r.startedAt) }, onCap = { finish(save = true) })
        } catch (e: Exception) {
            failed.value = true
            stopSelf()
            return
        }
        recorder = r
        startForeground(NOTIFICATION_ID, notification(r.startedAt, silent = false), ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        failed.value = false
        startedAt.value = r.startedAt
    }

    private fun heard(now: Moment, began: Long) {
        val before = moment.value?.silent ?: false
        moment.value = now
        if (now.silent != before) getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(began, now.silent))
    }

    private fun finish(save: Boolean) {
        val r = recorder
        recorder = null
        startedAt.value = null
        if (r != null) {
            val began = r.startedAt
            val seconds = (System.currentTimeMillis() - began) / 1000.0
            if (save) {
                r.stop()?.let { JournalQueue.add(this, it, began, seconds) }
            } else {
                r.cancel()
            }
        }
        moment.value = null
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        // Killed while recording: keep what there is.
        if (recorder != null) finish(save = true)
        super.onDestroy()
    }

    private fun notification(began: Long, silent: Boolean): Notification {
        val open = PendingIntent.getActivity(
            this,
            0,
            Intent(this, MainActivity::class.java)
                .putExtra(MainActivity.EXTRA_JOURNAL, true)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val stop = PendingIntent.getService(
            this,
            1,
            Intent(this, JournalService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Journal")
            .setContentText(if (silent) "No sound from the microphone" else "Recording")
            .setWhen(began)
            .setShowWhen(true)
            .setUsesChronometer(true)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    companion object {
        const val CHANNEL = "journal"
        private const val NOTIFICATION_ID = 4096
        private const val ACTION_START = "app.cairn.android.journal.START"
        private const val ACTION_STOP = "app.cairn.android.journal.STOP"
        private const val ACTION_CANCEL = "app.cairn.android.journal.CANCEL"

        /** The recorder while recording; one at a time. */
        @Volatile private var recorder: Recorder? = null

        private val startedAt = MutableStateFlow<Long?>(null)
        private val moment = MutableStateFlow<Moment?>(null)
        private val failed = MutableStateFlow(false)

        /** When the recording in progress started, or null. */
        val recordingSince: StateFlow<Long?> = startedAt.asStateFlow()

        /** The microphone couldn't be used for the last start. */
        val startFailed: StateFlow<Boolean> = failed.asStateFlow()

        /** How the recording in progress sounds, a new one for each moment. */
        val sounds: StateFlow<Moment?> = moment.asStateFlow()

        fun createChannel(context: Context) {
            val channel = NotificationChannel(CHANNEL, "Journal", NotificationManager.IMPORTANCE_LOW).apply {
                setSound(null, null)
                enableVibration(false)
            }
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }

        /** Only from the app in front: Android allows a microphone service to start only then. */
        fun start(context: Context) = send(context, ACTION_START)

        fun stop(context: Context) = send(context, ACTION_STOP)

        fun cancel(context: Context) = send(context, ACTION_CANCEL)

        private fun send(context: Context, action: String) {
            val intent = Intent(context, JournalService::class.java).setAction(action)
            if (action == ACTION_START) context.startForegroundService(intent) else context.startService(intent)
        }
    }
}
