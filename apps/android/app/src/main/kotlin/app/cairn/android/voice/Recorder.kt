package app.cairn.android.voice

import android.content.Context
import android.media.MediaRecorder
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.io.File

/** Longest clip (SPEC 4.9a); the same as MAX_VOICE_SECONDS in packages/shared. */
const val MAX_VOICE_SECONDS = 180

/** Longest journal entry (SPEC 4.9e); the same as MAX_JOURNAL_SECONDS in packages/shared. */
const val MAX_JOURNAL_SECONDS = 30 * 60

/** How often a recording is measured. */
private const val MEASURE_MS = 100L

/** The last moment of a recording. Not a data class: one as loud as the last is a new one too. */
class Moment(
    /** 0..1; speech fills most of it. */
    val level: Float,
    /** There's been no sound for so long that something is wrong with the microphone. */
    val silent: Boolean,
)

/**
 * Records one clip at a time as Opus in Ogg, which the server's ffmpeg reads. Stops by itself at
 * [maxSeconds] and calls `onCap`; the caller then calls [stop] as for a tap on Stop.
 */
class Recorder(private val context: Context, private val maxSeconds: Int = MAX_VOICE_SECONDS) {
    private var recorder: MediaRecorder? = null
    private var file: File? = null
    private val main = Handler(Looper.getMainLooper())

    /** When the current recording started (ms since the epoch). */
    var startedAt = 0L
        private set

    /** The same on the clock that only goes forward. */
    private var began = 0L

    val recording: Boolean get() = recorder != null

    /** Call it on the main thread. [onMoment] gets each moment there too, also with the screen off, until it's stopped. */
    fun start(onMoment: (Moment) -> Unit, onCap: () -> Unit) {
        if (recorder != null) return
        val out = File.createTempFile("clip", ".ogg", context.cacheDir)
        val r = MediaRecorder(context)
        try {
            r.setAudioSource(MediaRecorder.AudioSource.MIC)
            r.setOutputFormat(MediaRecorder.OutputFormat.OGG)
            r.setAudioEncoder(MediaRecorder.AudioEncoder.OPUS)
            r.setAudioChannels(1)
            r.setAudioSamplingRate(48_000)
            r.setAudioEncodingBitRate(32_000)
            r.setMaxDuration(maxSeconds * 1000)
            r.setOnInfoListener { _, what, _ ->
                if (what == MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED) onCap()
            }
            r.setOutputFile(out)
            r.prepare()
            r.start()
        } catch (e: Exception) {
            r.release()
            out.delete()
            throw e
        }
        recorder = r
        file = out
        startedAt = System.currentTimeMillis()
        began = SystemClock.elapsedRealtime()
        measure(r, onMoment)
    }

    /** The only one that asks for the peak, which starts again each time it's asked for. */
    private fun measure(r: MediaRecorder, onMoment: (Moment) -> Unit) {
        val silence = Silence(began)
        main.postDelayed(
            object : Runnable {
                override fun run() {
                    // If Android can't say, that isn't silence, and the recording goes on.
                    val peak = runCatching { r.maxAmplitude }.getOrNull()
                    if (peak != null) silence.measure(peak, SystemClock.elapsedRealtime())
                    main.postDelayed(this, MEASURE_MS)
                    onMoment(Moment(((peak ?: 0) / 12_000f).coerceIn(0f, 1f), silence.long))
                }
            },
            MEASURE_MS,
        )
    }

    fun seconds(): Int = if (recorder == null) 0 else ((SystemClock.elapsedRealtime() - began) / 1000).toInt()

    /** The clip, or null if nothing was recorded (stopped at once). */
    fun stop(): File? {
        val r = recorder ?: return null
        val out = file
        recorder = null
        file = null
        main.removeCallbacksAndMessages(null)
        val ok = runCatching { r.stop() }.isSuccess
        r.release()
        if (!ok) out?.delete()
        return if (ok) out else null
    }

    fun cancel() {
        stop()?.delete()
    }
}
