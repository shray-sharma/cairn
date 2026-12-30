package app.cairn.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// Same cases as apps/web/src/server-url.test.ts.
class ServerUrlTest {
    @Test
    fun normalizes() {
        assertEquals("https://pc.tail123.ts.net", normalizeServerUrl("pc.tail123.ts.net"))
        assertEquals("https://pc.tail123.ts.net", normalizeServerUrl("  https://pc.tail123.ts.net/  "))
        assertEquals("https://pc.tail123.ts.net", normalizeServerUrl("https://pc.tail123.ts.net/healthz"))
        assertEquals("http://127.0.0.1:4181", normalizeServerUrl("http://127.0.0.1:4181"))
    }

    @Test
    fun toTypeOnAnotherDevice() {
        for ((url, typed) in mapOf(
            "https://pc.tail123.ts.net" to "pc.tail123.ts.net",
            "https://192.168.1.20:4182" to "192.168.1.20:4182",
            "http://192.168.1.20:4181" to "http://192.168.1.20:4181",
        )) {
            assertEquals(typed, addressToType(url))
            assertEquals("it leads back to the same server", url, normalizeServerUrl(typed))
        }
    }

    @Test
    fun throughTailscale() {
        assertTrue(viaTailscale("https://pc.tail123.ts.net"))
        assertFalse(viaTailscale("https://192.168.1.20:4182") || viaTailscale("https://ts.net.example.com"))
    }

    @Test
    fun rejects() {
        for (input in listOf("", "   ", "ftp://pc.ts.net", "https://")) {
            assertNull(input, normalizeServerUrl(input))
        }
    }
}
