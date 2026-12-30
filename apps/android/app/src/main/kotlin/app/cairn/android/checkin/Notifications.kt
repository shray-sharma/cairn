package app.cairn.android.checkin

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews
import androidx.compose.ui.graphics.toArgb
import app.cairn.android.Clock
import app.cairn.android.MainActivity
import app.cairn.android.R
import app.cairn.android.api.model.Alert
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.data.slotKey
import app.cairn.android.ui.CairnTokens
import java.time.Instant

/**
 * Check-in and alert notifications, per docs/design-system (Notification component, platforms.md).
 * Silent by default; the owner can turn sound on per channel in Android settings.
 */
object Notifications {
    private const val CHECKINS = "checkins"
    private const val LATE_NIGHT = "late_night"
    private const val SYSTEM = "system"

    /** Every alert's number. Their ids tell them apart. */
    private const val ALERT = 9_000
    private val accent = CairnTokens.Accent.toArgb()

    private val faceIds = intArrayOf(R.id.face1, R.id.face2, R.id.face3, R.id.face4, R.id.face5)

    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.deleteNotificationChannel("alerts") // replaced by "system"
        val channels = listOf(
            Triple(CHECKINS, "Check-ins", NotificationManager.IMPORTANCE_DEFAULT),
            Triple(LATE_NIGHT, "Late night", NotificationManager.IMPORTANCE_DEFAULT),
            Triple(SYSTEM, "System", NotificationManager.IMPORTANCE_LOW),
        )
        for ((id, name, importance) in channels) {
            val channel = NotificationChannel(id, name, importance).apply {
                setSound(null, null)
                enableVibration(false)
            }
            manager.createNotificationChannel(channel)
        }
    }

    fun idFor(slot: String, logicalDate: String) = slotKey(slot, logicalDate).hashCode()

    /** [past]: a mood check-in answered after its window asks about then. */
    fun question(slot: Slot, past: Boolean = false): String = when (slot) {
        Slot.MORNING -> if (past) "How was the morning?" else "How's the morning?"
        Slot.AFTERNOON -> if (past) "How was the afternoon?" else "How's the afternoon?"
        Slot.EVENING -> if (past) "How was the evening?" else "How's the evening?"
        Slot.LATE_NIGHT -> "Do you actually want to be up?"
    }

    /** A check-in: 5 faces for mood check-ins, Yes / No for the late-night one, with its time over the question. */
    fun showCheckin(context: Context, slot: ScheduleSlot) {
        val builder = base(context, slot.slot.value, slot.logicalDate)
            .setWhen(Instant.parse(slot.at).toEpochMilli())
            .setTimeoutAfter(timeLeft(slot))
            .setContentTitle(question(slot.slot))
        if (slot.slot == Slot.LATE_NIGHT) {
            builder
                .setSubText(Clock.time(slot.at))
                .setShowWhen(false)
                .addAction(action(context, "Yes", answerIntent(context, slot, AnswerReceiver.LATE_YES, 0)))
                .addAction(action(context, "No", answerIntent(context, slot, AnswerReceiver.LATE_NO, 0)))
        } else {
            builder.setShowWhen(true)
            faces(context, builder, slot, question(slot.slot))
        }
        notify(context, idFor(slot.slot.value, slot.logicalDate), builder.build())
    }

    /** After Yes at 2am: an optional mood tap here; "What are you up to?" tags in the app (tap the body). */
    fun showLateNightFollowUp(context: Context, slot: ScheduleSlot) {
        val builder = base(context, slot.slot.value, slot.logicalDate)
            .setTimeoutAfter(timeLeft(slot))
            .setContentTitle("How are you feeling?")
            .setOnlyAlertOnce(true)
        faces(context, builder, slot, "How are you feeling?")
        notify(context, idFor(slot.slot.value, slot.logicalDate), builder.build())
    }

    fun cancel(context: Context, slot: String, logicalDate: String) {
        context.getSystemService(NotificationManager::class.java).cancel(idFor(slot, logicalDate))
    }

    /** Takes down all of them. The one of a recording stays while it records. */
    fun clear(context: Context) = context.getSystemService(NotificationManager::class.java).cancelAll()

    fun showAlert(context: Context, alert: Alert) {
        val open = openApp(context, null, null)
        val builder = Notification.Builder(context, SYSTEM)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(accent)
            .setContentTitle(alert.message)
            .setContentIntent(open)
            .addAction(action(context, "Open", open))
            .setAutoCancel(true)
        notify(context, ALERT, builder.build(), tag = alert.id)
    }

    /** A change to an event made here (the queue's [kind]) that the server turned down once it was sent. */
    fun showRefused(context: Context, kind: String, title: String, code: String) {
        val what = when (kind) {
            "event-edit" -> "Not changed"
            "event-delete" -> "Not deleted"
            else -> "Not added"
        }
        val why = when (code) {
            "time_changed" -> "Its time was changed elsewhere"
            "not_connected" -> "Calendar isn't connected"
            else -> null
        }
        val builder = Notification.Builder(context, SYSTEM)
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(accent)
            .setContentTitle("$what: $title")
            .setContentText(why)
            .setContentIntent(openApp(context, null, null))
            .setAutoCancel(true)
        notify(context, 9_500 + (title.hashCode() and 0xff), builder.build())
    }

    private fun base(context: Context, slot: String, logicalDate: String) =
        Notification.Builder(context, channelFor(slot))
            .setSmallIcon(R.drawable.ic_notification)
            .setColor(accent)
            .setCategory(Notification.CATEGORY_REMINDER)
            .setContentIntent(openApp(context, slot, logicalDate))
            .setAutoCancel(true)

    private fun channelFor(slot: String) = if (slot == Slot.LATE_NIGHT.value) LATE_NIGHT else CHECKINS

    private fun faces(context: Context, builder: Notification.Builder, slot: ScheduleSlot, title: String) {
        val small = RemoteViews(context.packageName, R.layout.notification_faces)
        val big = RemoteViews(context.packageName, R.layout.notification_faces_big)
        big.setTextViewText(R.id.title, title)
        faceIds.forEachIndexed { i, id ->
            val intent = answerIntent(context, slot, AnswerReceiver.MOOD, i + 1)
            small.setOnClickPendingIntent(id, intent)
            big.setOnClickPendingIntent(id, intent)
        }
        builder
            .setStyle(Notification.DecoratedCustomViewStyle())
            .setCustomContentView(small)
            .setCustomBigContentView(big)
    }

    private fun timeLeft(slot: ScheduleSlot) =
        (CheckinEngine.expiryOf(slot) - System.currentTimeMillis()).coerceAtLeast(60_000)

    private fun action(context: Context, label: String, intent: PendingIntent) =
        Notification.Action.Builder(null, label, intent).build()

    private fun answerIntent(context: Context, slot: ScheduleSlot, kind: String, mood: Int): PendingIntent {
        val intent = Intent(context, AnswerReceiver::class.java)
            .putExtra(AnswerReceiver.EXTRA_KIND, kind)
            .putExtra(AnswerReceiver.EXTRA_SLOT, slot.slot.value)
            .putExtra(AnswerReceiver.EXTRA_DATE, slot.logicalDate)
            .putExtra(AnswerReceiver.EXTRA_MOOD, mood)
        val code = idFor(slot.slot.value, slot.logicalDate) * 31 + kind.hashCode() * 7 + mood
        return PendingIntent.getBroadcast(
            context,
            code,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    fun openApp(context: Context, slot: String?, logicalDate: String?): PendingIntent {
        val intent = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_SLOT, slot)
            .putExtra(MainActivity.EXTRA_DATE, logicalDate)
        val code = if (slot == null) 0 else idFor(slot, logicalDate ?: "")
        return PendingIntent.getActivity(
            context,
            code,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun notify(context: Context, id: Int, notification: Notification, tag: String? = null) {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (manager.areNotificationsEnabled()) manager.notify(tag, id, notification)
    }
}
