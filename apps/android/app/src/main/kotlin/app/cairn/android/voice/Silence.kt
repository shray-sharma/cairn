package app.cairn.android.voice

/** Quieter than this isn't sound (a peak, of 32,767). A microphone that Android silences gives 0, and a real one gives more in a quiet room. */
private const val SOUND = 30

/** Nothing yet, since it started. */
private const val NONE_YET_MS = 5_000L

/** Nothing any more: people stop to think. */
private const val PAUSE_MS = 20_000L

/** Measured later than this after the last time, the rest isn't known. */
private const val GAP_MS = 2_000L

/**
 * Notices when a recording has no sound in it (SPEC 4.9a): microphone access is switched off, or a
 * call or another app has the microphone. The same rules as silence.ts in apps/web. Times are in
 * milliseconds, on a clock that only goes forward.
 */
class Silence(now: Long) {
    /** There was sound, or there may have been. */
    private var heard = false
    private var quietSince = now
    private var measuredAt = now

    /** The [peak] since the last time. */
    fun measure(peak: Int, now: Long) {
        if (peak >= SOUND || now - measuredAt > GAP_MS) {
            heard = true
            quietSince = now
        }
        measuredAt = now
    }

    /** Long enough without sound to say so. */
    val long get() = measuredAt - quietSince >= if (heard) PAUSE_MS else NONE_YET_MS
}
