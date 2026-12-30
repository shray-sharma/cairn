package app.cairn.android.history

import android.content.Context
import app.cairn.android.CairnApi
import app.cairn.android.Pairing
import app.cairn.android.data.KeptHistory
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp

/** Fetches History's days, and keeps track of what was changed on them here since. */
object Past {
    private val api = CairnApi()

    /** The last [count] days as the server has them, or all of them. The newest stay on the phone. */
    suspend fun fetch(context: Context, pairing: Pairing, count: Int?): KeptHistory {
        // What was sent by now is in the answer. Read in the order a change moves, so none is missed.
        val changed = LocalStore.state(context).pastOps.map { it.id }
        val sent = changed - LocalStore.queue(context).map { it.id }.toSet()
        val at = System.currentTimeMillis()
        val got = KeptHistory(at, api.history(pairing, count).days)
        LocalStore.saveHistory(context, got.copy(days = got.days.takeLast(KEPT_HISTORY)))
        val first = got.days.firstOrNull()?.logicalDate ?: return got
        // A change on a day that wasn't fetched still shows from here, on top of an older copy of it.
        LocalStore.updateState(context) { s -> s.copy(pastOps = s.pastOps.filterNot { it.id in sent && it.date.orEmpty() >= first }) }
        return got
    }

    /** [ops] with [op], in place of an earlier change to the same thing. */
    fun changed(ops: List<QueuedOp>, op: QueuedOp) =
        ops.filterNot { it.kind == op.kind && it.date == op.date && it.checkinId == op.checkinId && it.basicId == op.basicId } + op

    /** The server won't take [op], so it no longer shows here either. */
    suspend fun refused(context: Context, op: QueuedOp) {
        if (LocalStore.state(context).pastOps.any { it.id == op.id }) {
            LocalStore.updateState(context) { s -> s.copy(pastOps = s.pastOps.filterNot { it.id == op.id }) }
        }
    }
}
