package app.cairn.android.checkin

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.data.LocalStore
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

private val receiverScope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

/** Runs [block] off the main thread while keeping the broadcast alive (up to ~25 s). */
private fun BroadcastReceiver.work(block: suspend () -> Unit) {
    val pending = goAsync()
    receiverScope.launch {
        try {
            withTimeoutOrNull(25_000) { block() }
        } finally {
            pending.finish()
        }
    }
}

/** The single exact alarm: claim what's due first (fast), then sync. */
class AlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = work {
        Checkins.runDue(context)
        Checkins.sync(context)
    }
}

/** Reboot, clock or time-zone change, app update: alarms are gone or wrong, so set them again. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = work {
        Checkins.runDue(context)
        Checkins.sync(context)
    }
}

/** Taps on notification faces and Yes / No. */
class AnswerReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = work {
        val slot = Slot.decode(intent.getStringExtra(EXTRA_SLOT)) ?: return@work
        val date = intent.getStringExtra(EXTRA_DATE) ?: return@work
        when (intent.getStringExtra(EXTRA_KIND)) {
            MOOD -> {
                Checkins.answer(context, slot, date, AnswerFields(mood = intent.getIntExtra(EXTRA_MOOD, 0)))
                Notifications.cancel(context, slot.value, date)
            }
            LATE_YES -> {
                Checkins.answer(context, slot, date, AnswerFields(lateNight = LateNightAnswer.INTENTIONAL))
                val scheduled = LocalStore.schedule(context)?.slots?.firstOrNull {
                    it.slot == slot && it.logicalDate == date
                }
                val fallback = Instant.now().toString()
                Notifications.showLateNightFollowUp(
                    context,
                    scheduled ?: ScheduleSlot(slot, date, fallback, Instant.now().plusSeconds(1800).toString()),
                )
            }
            LATE_NO -> {
                Checkins.answer(context, slot, date, AnswerFields(lateNight = LateNightAnswer.AUTOPILOT))
                Notifications.cancel(context, slot.value, date)
            }
        }
    }

    companion object {
        const val EXTRA_KIND = "kind"
        const val EXTRA_SLOT = "slot"
        const val EXTRA_DATE = "date"
        const val EXTRA_MOOD = "mood"
        const val MOOD = "mood"
        const val LATE_YES = "late_yes"
        const val LATE_NO = "late_no"
    }
}

/** Sends the offline queue once there's a network, retrying with backoff. */
class QueueWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = when (Checkins.flushQueue(applicationContext)) {
        Checkins.FlushResult.RETRY -> Result.retry()
        else -> Result.success()
    }

    companion object {
        fun kick(context: Context) {
            val request = OneTimeWorkRequestBuilder<QueueWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                // Not doubling: a phone that only syncs at home would wait hours once it's back there.
                .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("flush-queue", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}
