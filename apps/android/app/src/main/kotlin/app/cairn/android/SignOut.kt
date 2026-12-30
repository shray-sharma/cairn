package app.cairn.android

import android.content.Context
import app.cairn.android.checkin.Alarms
import app.cairn.android.checkin.Notifications
import app.cairn.android.data.LocalStore
import app.cairn.android.journal.JournalQueue
import app.cairn.android.voice.Playback
import app.cairn.android.widget.Widgets

/** What goes from this phone once it isn't paired any more (SPEC 4.13). */
object SignOut {
    /**
     * The server said that the device it was [used] as was removed. What came from the server goes
     * at once. What it doesn't have yet stays, and is sent once the phone is paired again.
     */
    suspend fun removed(context: Context, used: Pairing) {
        val store = PairingStore(context)
        store.remove(used.deviceId)
        // An older request, answered after the phone was paired again.
        if (!store.isPaired()) clear(context, unsent = false)
    }

    /** Unpaired here: everything goes. */
    suspend fun unpair(context: Context) {
        PairingStore(context).clear()
        JournalQueue.clear(context)
        clear(context, unsent = true)
    }

    private suspend fun clear(context: Context, unsent: Boolean) {
        LocalStore.clear(context, unsent)
        Playback.clear(context)
        Alarms.set(context, null)
        Notifications.clear(context)
        Widgets.update(context)
    }
}
