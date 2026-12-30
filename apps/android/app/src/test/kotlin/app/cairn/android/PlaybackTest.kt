package app.cairn.android

import android.app.Application
import android.content.Intent
import android.media.AudioManager
import android.os.Looper
import app.cairn.android.voice.Heard
import app.cairn.android.voice.Playback
import app.cairn.android.voice.Recording
import app.cairn.android.voice.Sound
import java.io.File
import java.io.IOException
import java.time.Duration
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMediaPlayer

/** Playing recordings with a player that makes no sound. Each is a minute long. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [31, 37], application = Application::class)
class PlaybackTest {
    private val app get() = RuntimeEnvironment.getApplication()
    private val scope = CoroutineScope(Dispatchers.Main.immediate + Job())
    private val asked = mutableListOf<String>()
    private val problems = mutableListOf<String?>()
    private var offline = false

    private val playback by lazy {
        Playback(
            app,
            scope,
            waiting = { File(app.filesDir, "$it.ogg") },
            fetch = { id, into ->
                asked += id
                if (offline) throw IOException("offline")
                into.writeText(id)
            },
            onProblem = { _, e -> problems += e?.message },
        )
    }
    private val audio get() = shadowOf(app.getSystemService(AudioManager::class.java))
    private val one = Recording("one", 60.0)
    private val two = Recording("two", 60.0)

    @Before
    fun aMinuteEach() = ShadowMediaPlayer.setMediaInfoProvider { ShadowMediaPlayer.MediaInfo(60_000, 5) }

    @After
    fun close() {
        playback.close()
        scope.cancel()
    }

    private fun wait(seconds: Double) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis((seconds * 1000).toLong()))

    private fun sound(recording: Recording) = playback.heard[recording.id]?.sound

    /** To the second: it's read a few times a second. */
    private fun at(recording: Recording) = playback.heard[recording.id]?.at?.plus(0.1)?.toInt()

    @Test
    fun playsFromWhereItWas() {
        playback.toggle(one)
        assertEquals("until it's ready", Sound.LOADING, sound(one))
        wait(3.1)
        assertEquals(Sound.PLAYING to 3, sound(one) to at(one))
        playback.toggle(one)
        wait(5.0)
        assertEquals(Sound.STILL to 3, sound(one) to at(one))
        playback.toggle(one)
        wait(2.0)
        assertEquals("fetched once", Sound.PLAYING to 5, sound(one) to at(one))
        playback.seek(one, 58.0)
        assertEquals(58, at(one))
        wait(1.0)
        assertEquals(Sound.PLAYING to 59, sound(one) to at(one))
        wait(3.0)
        assertEquals("from the start again after the end", Heard(), playback.heard["one"])
        assertEquals(listOf("one"), asked)
    }

    @Test
    fun oneAtATime() {
        playback.toggle(one)
        wait(3.5)
        playback.seek(two, 30.0)
        playback.toggle(two)
        wait(2.0)
        assertEquals("each keeps its place", listOf(Sound.STILL to 3, Sound.PLAYING to 32), listOf(one, two).map { sound(it) to at(it) })
        playback.toggle(one)
        playback.toggle(two)
        playback.toggle(one)
        wait(1.0)
        assertEquals("the last one tapped", listOf(Sound.PLAYING to 4, Sound.STILL to 32), listOf(one, two).map { sound(it) to at(it) })
        assertEquals("and each is fetched once", listOf("one", "two"), asked)
    }

    @Test
    fun otherSoundsAndHeadphones() {
        fun focus(change: Int) = audio.lastAudioFocusRequest.listener.onAudioFocusChange(change)
        playback.toggle(one)
        wait(1.5)
        focus(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK)
        wait(3.0)
        assertEquals("waits for a notification's sound", 1, at(one))
        focus(AudioManager.AUDIOFOCUS_GAIN)
        wait(2.0)
        assertEquals("and goes on", Sound.PLAYING to 3, sound(one) to at(one))
        focus(AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        playback.toggle(one)
        focus(AudioManager.AUDIOFOCUS_GAIN)
        wait(2.0)
        assertEquals("unless it was paused meanwhile", Sound.STILL to 3, sound(one) to at(one))
        playback.toggle(one)
        wait(1.0)
        focus(AudioManager.AUDIOFOCUS_LOSS)
        wait(1.0)
        assertEquals("other music was started", Sound.STILL, sound(one))
        playback.toggle(one)
        wait(1.0)
        app.sendBroadcast(Intent(AudioManager.ACTION_AUDIO_BECOMING_NOISY))
        wait(1.0)
        assertEquals("the headphones came off", Sound.STILL, sound(one))
        assertTrue("the music can go on", audio.lastAbandonedAudioFocusRequest != null)

        audio.setNextFocusRequestResponse(AudioManager.AUDIOFOCUS_REQUEST_FAILED)
        playback.toggle(one)
        wait(1.0)
        assertEquals("during a call", Sound.STILL to "Something else has the sound", sound(one) to problems.last())
    }

    @Test
    fun oneThatCantBeFetched() {
        offline = true
        playback.toggle(one)
        wait(1.0)
        assertEquals(Sound.STILL to listOf(null, "offline"), sound(one) to problems)
        offline = false
        playback.toggle(one)
        wait(1.0)
        assertEquals("trying again clears it", Sound.PLAYING to null, sound(one) to problems.last())
        assertEquals("nothing half fetched is left", listOf("one.ogg"), File(app.cacheDir, "recordings").list()?.toList())
    }

    @Test
    fun oneThatsDeleted() {
        File(app.filesDir, "here.ogg").writeText("sound")
        val here = Recording("here", 60.0, waiting = true)
        playback.toggle(here)
        wait(1.0)
        assertEquals("it needn't be fetched", Sound.PLAYING to emptyList<String>(), sound(here) to asked)
        playback.forget("one")
        wait(1.0)
        assertEquals("another one's deleted", Sound.PLAYING, sound(here))
        playback.forget("here")
        assertNull(playback.heard["here"])

        playback.toggle(one)
        wait(1.0)
        playback.forget("one")
        wait(1.0)
        assertNull(playback.heard["one"])
        assertFalse(File(app.cacheDir, "recordings/one.ogg").exists())
        playback.toggle(two)
        wait(1.0)
        Playback.clear(app)
        assertFalse("nothing stays after the app starts again", File(app.cacheDir, "recordings").exists())
    }
}
