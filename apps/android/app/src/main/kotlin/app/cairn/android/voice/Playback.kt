package app.cairn.android.voice

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import androidx.compose.runtime.mutableStateMapOf
import java.io.File
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine

/** Something to listen to: a journal entry or a clip, by the id it has on the server. */
data class Recording(
    val id: String,
    val seconds: Double,
    /** It's still here, and not on the server yet. */
    val waiting: Boolean = false,
)

enum class Sound { STILL, LOADING, PLAYING }

/** How far a recording has been listened to, in seconds. */
data class Heard(val sound: Sound = Sound.STILL, val at: Double = 0.0)

/**
 * Plays recordings, one at a time (SPEC 4.13). Each keeps its place. One from the server is fetched
 * when it's first played, and stays until the app starts again.
 */
class Playback(
    private val context: Context,
    private val scope: CoroutineScope,
    /** Where a recording that's still on the phone is. */
    private val waiting: (id: String) -> File,
    /** Fetches a recording from the server into a file. */
    private val fetch: suspend (id: String, into: File) -> Unit,
    /** It couldn't be played: what went wrong, or null once it's tried again. */
    private val onProblem: (id: String, Exception?) -> Unit,
) {
    private val known = mutableStateMapOf<String, Heard>()

    /** The ones that were played or moved, by id. */
    val heard: Map<String, Heard> get() = known

    /** Ready to play [current]. */
    private var player: MediaPlayer? = null
    private var current: String? = null
    private var work: Job? = null

    private val audio = context.getSystemService(AudioManager::class.java)
    private val speech = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_MEDIA)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()

    /**
     * Music in another app waits, and goes on after. This waits for a notification's sound or a
     * call, and stops for music started since.
     */
    private val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(speech)
        .setWillPauseWhenDucked(true)
        .setOnAudioFocusChangeListener { change ->
            when (change) {
                AudioManager.AUDIOFOCUS_GAIN -> if (known[current]?.sound == Sound.PLAYING) player?.start()
                AudioManager.AUDIOFOCUS_LOSS -> pause()
                else -> player?.pause()
            }
        }
        .build()

    /** Headphones came off: the rest isn't for the room. */
    private val unplugged = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = pause()
    }

    private fun set(id: String, change: (Heard) -> Heard) {
        known[id] = change(known[id] ?: Heard())
    }

    private fun still(id: String) = (known[id] ?: Heard()).sound == Sound.STILL

    /** Plays it from where it was, or pauses it. */
    fun toggle(recording: Recording) {
        if (still(recording.id)) play(recording) else pause()
    }

    fun seek(recording: Recording, seconds: Double) {
        val at = seconds.coerceIn(0.0, recording.seconds)
        set(recording.id) { it.copy(at = at) }
        if (current == recording.id) player?.seekTo(at.ms, MediaPlayer.SEEK_CLOSEST)
    }

    fun pause() {
        val id = known.entries.firstOrNull { it.value.sound != Sound.STILL }?.key ?: return
        work?.cancel()
        if (known[id]?.sound == Sound.PLAYING) {
            player?.pause()
            quiet()
        }
        set(id) { it.copy(sound = Sound.STILL) }
    }

    private fun play(recording: Recording) {
        pause()
        val id = recording.id
        set(id) { it.copy(sound = Sound.LOADING) }
        onProblem(id, null)
        work = scope.launch {
            try {
                val ready = player.takeIf { current == id } ?: open(recording)
                val from = known[id]?.at?.ms ?: 0
                if (ready.currentPosition.toLong() != from) ready.seekTo(from, MediaPlayer.SEEK_CLOSEST)
                if (audio.requestAudioFocus(focus) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) throw IOException("Something else has the sound")
                // Only Android can send this one, so it needn't say who may.
                context.registerReceiver(unplugged, IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
                ready.start()
                set(id) { it.copy(sound = Sound.PLAYING) }
                while (true) {
                    delay(STEP_MS)
                    set(id) { it.copy(at = ready.currentPosition / 1000.0) }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                failed(id, e)
            }
        }
    }

    private suspend fun open(recording: Recording): MediaPlayer {
        release()
        val file = if (recording.waiting) waiting(recording.id) else fetched(recording.id)
        val next = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) MediaPlayer(context) else MediaPlayer()
        try {
            next.setAudioAttributes(speech)
            next.setDataSource(file.path)
            suspendCancellableCoroutine<Unit> { go ->
                next.setOnPreparedListener { go.resume(Unit) }
                next.setOnErrorListener { _, what, extra ->
                    if (go.isActive) go.resumeWithException(IOException("$what $extra"))
                    true
                }
                next.prepareAsync()
            }
        } catch (e: Exception) {
            next.release()
            throw e
        }
        next.setOnCompletionListener { ended(recording.id) }
        next.setOnErrorListener { _, what, extra ->
            failed(recording.id, IOException("$what $extra"))
            true
        }
        player = next
        current = recording.id
        return next
    }

    private suspend fun fetched(id: String): File {
        val file = File(kept(context), "$id.ogg")
        if (file.exists()) return file
        // Whole or not at all.
        val part = File.createTempFile(id, null, kept(context))
        try {
            fetch(id, part)
            part.renameTo(file)
        } finally {
            part.delete()
        }
        return file
    }

    private fun ended(id: String) {
        work?.cancel()
        quiet()
        player?.seekTo(0)
        known[id] = Heard()
    }

    private fun failed(id: String, e: Exception) {
        work?.cancel()
        quiet()
        release()
        set(id) { it.copy(sound = Sound.STILL) }
        onProblem(id, e)
    }

    /** Another app's sound can go on. */
    private fun quiet() {
        audio.abandonAudioFocusRequest(focus)
        runCatching { context.unregisterReceiver(unplugged) }
    }

    private fun release() {
        player?.release()
        player = null
        current = null
    }

    /** It was deleted. */
    fun forget(id: String) {
        if (!still(id)) pause()
        if (current == id) release()
        known.remove(id)
        File(kept(context), "$id.ogg").delete()
    }

    fun close() {
        pause()
        release()
        known.clear()
    }

    companion object {
        /** How often the place is read while it plays. */
        private const val STEP_MS = 50L

        private fun kept(context: Context) = File(context.cacheDir, "recordings").apply { mkdirs() }

        /** Deletes the recordings fetched to listen to. */
        fun clear(context: Context) {
            kept(context).deleteRecursively()
        }

        private val Double.ms get() = (this * 1000).roundToLong()
    }
}
