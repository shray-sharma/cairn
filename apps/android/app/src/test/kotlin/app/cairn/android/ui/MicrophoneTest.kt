package app.cairn.android.ui

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.media.MediaRecorder
import android.os.Looper
import androidx.compose.runtime.CompositionLocalProvider
import app.cairn.android.Sample
import app.cairn.android.journal.JournalService
import app.cairn.android.settings.LocalExtras
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowMediaRecorder

/** A microphone that hears what a test says. */
@Implements(MediaRecorder::class)
class Microphone : ShadowMediaRecorder() {
    @Implementation
    protected fun getMaxAmplitude(): Int {
        asked++
        return peak
    }

    companion object {
        var peak = 0
        var asked = 0
    }
}

/** Recordings whose microphone gives no sound (SPEC 4.9a), from the microphone to the screen. */
@Config(shadows = [Microphone::class])
class MicrophoneTest : ScreenTest() {
    private val app get() = RuntimeEnvironment.getApplication()

    @Before
    fun allowed() {
        shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        Microphone.peak = 4_000
    }

    /** Android doesn't run services here, so what it's asked to start is run by hand. */
    private val service = Robolectric.buildService(JournalService::class.java)

    private fun runService() {
        service.withIntent(shadowOf(app).nextStartedService).startCommand(0, 0)
        settle()
    }

    @After
    fun stopped() {
        service.destroy()
    }

    private fun pass(seconds: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(seconds))
        settle()
    }

    private fun notifications() = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications
    private fun says() = notifications().single().extras.getCharSequence(Notification.EXTRA_TEXT).toString()

    /** Whether anything still listens. */
    private fun listens(): Boolean {
        val before = Microphone.asked
        pass(1)
        return Microphone.asked > before
    }

    @Test
    fun aJournalEntry() {
        service.create()
        show { CompositionLocalProvider(LocalExtras provides Sample().source.extras) { JournalScreen({}, {}) } }
        runService()
        pass(10)
        assertTrue(texts().toString(), shows("Stops by itself at 30 minutes."))
        Microphone.peak = 0
        pass(18)
        assertFalse("a pause to think", shows(NO_SOUND))
        val first = notifications().single()
        assertEquals("Recording", says())
        // With the screen off.
        leave()
        pass(3)
        assertEquals("No sound from the microphone", says())
        val silent = notifications().single()
        pass(3)
        assertTrue("only when it changes", silent === notifications().single() && silent !== first)
        comeBack()
        assertTrue(shows(NO_SOUND) && !shows("Stops by itself at 30 minutes."))
        Microphone.peak = 300
        pass(1)
        assertTrue(shows("Stops by itself at 30 minutes.") && !shows(NO_SOUND))
        assertEquals("Recording", says())
        assertTrue(listens())
        tap("Discard")
        runService()
        assertNull(JournalService.sounds.value)
        assertFalse("it ended", listens())
        assertEquals(0, notifications().size)
    }

    @Test
    fun aNote() {
        show { VoiceTools(VoiceHooks({ _, _ -> error("not used") }, {}), {}, showKeep = false, keep = false, onKeep = {}, onBusy = {}) }
        Microphone.peak = 0
        tap("Record")
        pass(3)
        assertFalse(shows(NO_SOUND))
        pass(2)
        assertTrue(texts().toString(), shows(NO_SOUND) && shows("Stop"))
        assertTrue(texts().toString(), shows("0:06"))
        Microphone.peak = 300
        pass(1)
        assertFalse(shows(NO_SOUND))
        assertTrue(listens())
        tap("Cancel")
        assertFalse("it ended", listens())
        Microphone.peak = 0
        tap("Record")
        pass(6)
        assertTrue(shows(NO_SOUND))
        tap("Cancel")
        assertTrue("it goes with the recording", !shows(NO_SOUND) && canTap("Record"))
    }
}
