package app.cairn.android.ui

import android.app.Notification
import android.app.NotificationManager
import android.os.Build
import android.view.ContextThemeWrapper
import android.widget.FrameLayout
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import app.cairn.android.Sample
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.Notifications
import java.time.Instant
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf

/** Notifications as Android draws them. A phone's own style differs a little. */
class NotificationTest : ScreenTest() {
    private val app = RuntimeEnvironment.getApplication()

    /** Closed and open, in a light shade and in a dark one. */
    @Test
    fun checkin() {
        Notifications.createChannels(app)
        Notifications.showCheckin(app, Sample(Instant.EPOCH).slot(Slot.AFTERNOON, -5))
        val posted = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.single()
        val (light, dark) = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            android.R.color.system_surface_container_high_light to android.R.color.system_surface_container_high_dark
        } else {
            android.R.color.system_neutral1_50 to android.R.color.system_neutral1_900
        }
        val drawn = listOf("notnight" to light, "night" to dark).flatMap { (mode, shade) ->
            RuntimeEnvironment.setQualifiers("+$mode")
            val context = ContextThemeWrapper(app, android.R.style.Theme_DeviceDefault_DayNight)
            val builder = Notification.Builder.recoverBuilder(context, posted)
            listOf(builder.createContentView(), builder.createBigContentView()).map { Color(context.getColor(shade)) to it.apply(context, FrameLayout(context)) }
        }
        show {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(16.dp)) {
                for ((shade, view) in drawn) AndroidView({ view }, Modifier.fillMaxWidth().background(shade))
            }
        }
        picture("notification-checkin", androids = true)
    }
}
