package app.cairn.android.settings

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.ApiException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerializationException

/**
 * Something the server keeps that's changed here, as useSaved does on the desktop: a change shows at
 * once, and they're sent one after another, so the last answer has them all. One that fails goes
 * back to how it was.
 */
class Saved<T : Any>(
    private val scope: CoroutineScope,
    private val fetch: suspend () -> T,
    /** What this phone last had of it, to show while the server hasn't answered. */
    private val kept: suspend () -> T?,
    private val keep: suspend (T) -> Unit,
    /** A change was answered, with what went wrong if it wasn't saved. */
    private val onChanged: (Exception?) -> Unit,
) {
    private var base: T? by mutableStateOf(null)
    private var waiting by mutableStateOf(emptyList<(T) -> T>())

    /** With the changes that aren't answered yet. Null until it's known here. */
    val value: T? get() = base?.let { waiting.fold(it) { value, show -> show(value) } }

    /** Fetching it didn't work. */
    var failed by mutableStateOf(false)
        private set

    private val sending = Mutex()
    private var loading: Job? = null

    /** Goes up as a change is made and as it's answered: a value asked for before then is old. */
    private var edits = 0

    fun load(): Job {
        loading?.cancel()
        return scope.launch {
            if (base == null) base = kept()
            val asked = edits
            failed = try {
                val answer = fetch()
                if (asked == edits) {
                    base = answer
                    keep(answer)
                }
                false
            } catch (e: ApiException) {
                true
            } catch (e: SerializationException) {
                true
            }
        }.also { loading = it }
    }

    /** [show] is what the change does to the value. [send] sends it, and gives what the server says. */
    fun change(show: (T) -> T, send: suspend () -> (T) -> T) {
        edits++
        waiting += show
        scope.launch {
            sending.withLock {
                var problem: Exception? = null
                try {
                    val answer = send()
                    base = base?.let(answer)
                } catch (e: ApiException) {
                    problem = e
                } catch (e: SerializationException) {
                    problem = e
                }
                edits++
                waiting = waiting.drop(1)
                if (problem == null) base?.let { keep(it) }
                onChanged(problem)
            }
        }
    }

    fun forget() {
        loading?.cancel()
        base = null
        failed = false
    }
}
