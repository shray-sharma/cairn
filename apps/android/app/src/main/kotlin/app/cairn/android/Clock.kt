package app.cairn.android

import android.content.Context
import android.text.format.DateFormat
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Times of day as Android's own setting has them: "4:05 PM", or "16:05" (SPEC 4.13). */
object Clock {
    private val half = DateTimeFormatter.ofPattern("h:mm a", Locale.US)
    private val full = DateTimeFormatter.ofPattern("HH:mm", Locale.US)

    /** What's on the screen follows it. */
    var is24Hour by mutableStateOf(false)
        private set

    val format: DateTimeFormatter get() = if (is24Hour) full else half

    /** Reads the setting, which can change while Cairn isn't open. */
    fun read(context: Context) {
        is24Hour = DateFormat.is24HourFormat(context)
    }

    /** A moment, in the phone's time zone. */
    fun time(iso: String): String = format.format(Instant.parse(iso).atZone(ZoneId.systemDefault()))
}
