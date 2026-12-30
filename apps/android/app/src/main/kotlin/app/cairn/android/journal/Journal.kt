package app.cairn.android.journal

import android.content.Context
import app.cairn.android.ApiException
import app.cairn.android.CairnApi
import app.cairn.android.Pairing
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.JournalChanges
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.data.KeptJournal
import app.cairn.android.data.LocalStore
import java.util.concurrent.atomic.AtomicInteger

/**
 * The journal's entries, and the notes from check-ins its search finds too (SPEC 4.9e, 4.13). They're on the server, and the phone keeps a copy to
 * read without it. Changing one needs the server.
 */
object Journal {
    private val api = CairnApi()

    /** Goes up with every change made here, so a list asked for before one isn't taken for newer. */
    private val changes = AtomicInteger()

    /** Fetches every entry and note. */
    suspend fun fetch(context: Context, pairing: Pairing) {
        do {
            val before = changes.get()
            val at = System.currentTimeMillis()
            val entries = api.journal(pairing)
            val notes = try {
                api.checkinNotes(pairing)
            } catch (e: ApiException) {
                // A server from before they could be asked for has the entries all the same.
                null
            }
            var missed = false
            LocalStore.updateJournal(context) { kept ->
                missed = changes.get() != before
                if (missed) kept else KeptJournal(at, entries, notes ?: kept?.notes)
            }
        } while (missed)
    }

    /** The server has [entry] now, or has it like this. */
    suspend fun put(context: Context, entry: JournalEntry) = changed(context) { it.with(entry) }

    suspend fun correct(context: Context, pairing: Pairing, id: String, changes: JournalChanges) =
        put(context, api.correctJournal(pairing, id, changes))

    suspend fun retranscribe(context: Context, pairing: Pairing, id: String) = put(context, api.retranscribeJournal(pairing, id))

    /** Deletes an entry and its recording. One that's gone already is as good as deleted. */
    suspend fun delete(context: Context, pairing: Pairing, id: String) {
        gone { api.deleteJournal(pairing, id) }
        changed(context) { it.without(id) }
    }

    /** The server has a check-in's recording like this now, or not any more. */
    suspend fun clipIs(context: Context, id: String, now: AudioClip?) = changed(context) { it.withClip(id, now) }

    private suspend fun changed(context: Context, change: (KeptJournal) -> KeptJournal) = LocalStore.updateJournal(context) { kept ->
        changes.incrementAndGet()
        kept?.let(change)
    }
}

/** Runs [delete], for which "not there" is done too. */
suspend fun gone(delete: suspend () -> Unit) {
    try {
        delete()
    } catch (e: ApiException) {
        if (e.status != 404) throw e
    }
}
