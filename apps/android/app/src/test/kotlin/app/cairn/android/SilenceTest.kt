package app.cairn.android

import app.cairn.android.voice.Silence
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A recording without sound. The same cases as silence.test.ts in apps/web, in milliseconds. */
class SilenceTest {
    /** Measured ten times a second, after [from] up to [to]. */
    private fun Silence.during(from: Long, to: Long, peak: Int) {
        for (at in from + 100..to step 100) measure(peak, at)
    }

    @Test
    fun nothingYet() {
        val silence = Silence(100_000)
        silence.during(100_000, 104_900, 0)
        assertFalse(silence.long)
        silence.measure(29, 105_000)
        assertTrue(silence.long)
        silence.measure(30, 105_100)
        assertFalse("as soon as there's sound, however little", silence.long)
    }

    @Test
    fun nothingAnyMore() {
        val silence = Silence(0)
        silence.during(0, 60_000, 4_000)
        silence.during(60_000, 79_900, 5)
        assertFalse("a pause to think", silence.long)
        silence.measure(5, 80_000)
        assertTrue(silence.long)
        silence.measure(4_000, 80_100)
        assertFalse(silence.long)
    }

    @Test
    fun aTimeThatWasntMeasured() {
        val silence = Silence(0)
        silence.during(0, 2_000, 0)
        silence.measure(0, 4_000)
        silence.measure(0, 5_000)
        assertTrue("two seconds is no gap", silence.long)
        silence.measure(0, 62_000)
        assertFalse("there may have been sound", silence.long)
        silence.during(62_000, 81_900, 0)
        assertFalse(silence.long)
        silence.measure(0, 82_000)
        assertTrue(silence.long)
    }
}
