package app.cairn.android

import java.security.cert.CertificateException
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class HomeNetworkTest {
    private val home = HomeNetwork(setOf("https://192.168.1.20:4182"), HASH)

    private fun certificate(pem: String) =
        CertificateFactory.getInstance("X.509").generateCertificate(pem.byteInputStream()) as X509Certificate

    @Test
    fun acceptsOnlyThePairedServersCertificate() {
        val pinned = PinnedCertificate(HASH)
        pinned.checkServerTrusted(arrayOf(certificate(SERVER)), "ECDHE_ECDSA")
        assertThrows(CertificateException::class.java) {
            pinned.checkServerTrusted(arrayOf(certificate(STRANGER)), "ECDHE_ECDSA")
        }
        // The one that counts is the one the connection is made with, which comes first.
        assertThrows(CertificateException::class.java) {
            pinned.checkServerTrusted(arrayOf(certificate(STRANGER), certificate(SERVER)), "ECDHE_ECDSA")
        }
        assertThrows(CertificateException::class.java) { pinned.checkServerTrusted(emptyArray(), "ECDHE_ECDSA") }
        assertThrows(CertificateException::class.java) { pinned.checkServerTrusted(null, null) }
    }

    @Test
    fun keepsAnAddressThatAnsweredUntilSomethingChanges() {
        val found = HomeLook(wifi = 1, home = home, url = "https://192.168.1.20:4182", at = 0)
        assertTrue(found.holds(1, home, 3_600_000))
        assertFalse("another Wi-Fi", found.holds(2, home, 1))
        assertFalse("new addresses", found.holds(1, home.copy(urls = setOf("https://192.168.1.21:4182")), 1))
    }

    @Test
    fun looksAgainAWhileAfterAMiss() {
        val missed = HomeLook(wifi = 1, home = home, url = null, at = 1_000)
        assertTrue(missed.holds(1, home, 1_000 + HomeLook.RETRY_MS - 1))
        assertFalse(missed.holds(1, home, 1_000 + HomeLook.RETRY_MS))
        assertFalse("another Wi-Fi", missed.holds(2, home, 1_001))
    }

    /** Two certificates made by apps/server/src/certificate.ts. Their keys were thrown away. */
    private companion object {
        const val HASH = "bb34da17949b4e13cf362d9a097f3834a57f8746d56eaae6ed9d8347cd8fef4d"
        val SERVER = """
            -----BEGIN CERTIFICATE-----
            MIIBHzCBxqADAgECAhALxra3U2mSSdiI0WbXpM5UMAoGCCqGSM49BAMCMBAxDjAM
            BgNVBAMMBUNhaXJuMCIYDzIwMjYxMjIwMjIzMTQ1WhgPMjA1NjEyMjEyMjMxNDVa
            MBAxDjAMBgNVBAMMBUNhaXJuMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEWv41
            ++bGfgv0wDTQt08b7M0420qJ7ccxbULB8OTgB3XNjVBqAUntejgBRqfM+nnm7GUx
            SnYTBVghGWaxJhzsnzAKBggqhkjOPQQDAgNIADBFAiEAxLe5lc7cnXpIcYeqkET6
            Rt1ThCg5Uk83LdvzRBIC+pYCIF9iXc4dMU/X+v1uOj3EFOBZIYRDJx9I1ckJCVjI
            aGXE
            -----END CERTIFICATE-----
        """.trimIndent()
        val STRANGER = """
            -----BEGIN CERTIFICATE-----
            MIIBHjCBxqADAgECAhAhfBphX/TfvPLW/O9Cr1pBMAoGCCqGSM49BAMCMBAxDjAM
            BgNVBAMMBUNhaXJuMCIYDzIwMjYxMjIwMjIzMTQ1WhgPMjA1NjEyMjEyMjMxNDVa
            MBAxDjAMBgNVBAMMBUNhaXJuMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAERxgy
            k7nRyAFk7aUNZurOeQ4Qmay3Gm3NcrOsfoHTIp7VcLknwVGmFVWpuM7ZRj0Q/O6J
            H5cHYdkkWkTSqXerLTAKBggqhkjOPQQDAgNHADBEAiB1TEQZLZXHEP6IRcul1fR0
            /49ryuBOMucv4/8rUL6wjQIgEAlMMMOCd56t+d30v459/UdeyUECDNq9+eHwjdK5
            0xo=
            -----END CERTIFICATE-----
        """.trimIndent()
    }
}
