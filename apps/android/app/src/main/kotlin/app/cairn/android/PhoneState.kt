package app.cairn.android

import android.app.NotificationManager
import android.appwidget.AppWidgetManager
import android.content.Context
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import app.cairn.android.widget.HomeWidget
import java.util.Locale

/** Whether the phone is on a Wi-Fi, and if that's the one the server is on. */
enum class OnWifi { NO, OTHER, HOME }

/**
 * Where a maker that closes apps on its own lets one keep running. The names of the settings are
 * from the web and couldn't be tried on the phones themselves.
 */
enum class BatteryTip(val text: String, private vararg val makers: String) {
    SAMSUNG("Add it to Never auto sleeping apps, under Background usage limits.", "samsung"),
    XIAOMI("Turn on Background autostart.", "xiaomi", "redmi", "poco"),
    OPPO("Turn on auto launch, under Battery usage.", "oneplus", "oppo", "realme"),
    VIVO("Turn on Autostart, under Permissions.", "vivo", "iqoo"),
    HUAWEI("Set App launch to manage manually, under Battery.", "huawei", "honor"),
    ;

    companion object {
        /** Null for a maker that leaves it to Android. */
        fun of(maker: String): BatteryTip? = entries.firstOrNull { maker.lowercase(Locale.ROOT) in it.makers }
    }
}

/** What this phone lets Cairn do, and what of it is on the home screen (SPEC §6). */
data class PhoneState(
    val notifications: Boolean = true,
    /** Unrestricted battery use: without it check-ins can be late. */
    val battery: Boolean = true,
    /** Usage access, for phone screen time (SPEC 4.6c). */
    val usage: Boolean = true,
    /** Local network access, for syncing over home Wi-Fi. Null while the server has no home address. */
    val homeWifi: Boolean? = null,
    val widgets: Set<HomeWidget> = emptySet(),
    /** The home screen takes a widget that an app offers. */
    val takesWidgets: Boolean = true,
    val batteryTip: BatteryTip? = null,
    val wifi: OnWifi = OnWifi.NO,
    /** Android may not allow usage access to an app from a web page: it was asked for, and still isn't on. */
    val usageBlocked: Boolean = false,
) {
    val setUp get() = notifications && battery

    companion object {
        val isSamsung get() = BatteryTip.of(Build.MANUFACTURER) == BatteryTip.SAMSUNG

        fun read(context: Context, server: Pairing) = PhoneState(
            notifications = context.getSystemService(NotificationManager::class.java).areNotificationsEnabled(),
            battery = context.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(context.packageName),
            usage = PhoneUsage.hasAccess(context),
            homeWifi = server.home?.let { HomeRoute.allowed(context) },
            widgets = HomeWidget.entries.filter { it.placed(context) }.toSet(),
            takesWidgets = AppWidgetManager.getInstance(context).isRequestPinAppWidgetSupported,
            batteryTip = BatteryTip.of(Build.MANUFACTURER),
            wifi = HomeRoute.onWifi(context, server.home),
        )
    }
}

/** What the person calls this phone, as the server takes it. */
fun deviceName(context: Context): String =
    Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME).orEmpty().trim().ifEmpty { Build.MODEL }
        .take(64).trimEnd(Char::isHighSurrogate).trim().ifEmpty { "Phone" }
