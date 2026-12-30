package app.cairn.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ConnectLinkTest {
    private val hash = "A".repeat(42) + "E"

    private fun link(u: String = "https%3A%2F%2F192.168.1.20%3A4182", c: String = "K7QM4XRT", h: String = hash, n: String = "PC") =
        ConnectLink.parse("cairn://connect?u=$u&c=$c&h=$h&n=$n")

    @Test
    fun whatThePcSends() {
        assertEquals(ConnectLink("https://192.168.1.20:4182", "K7QM4XRT", "00".repeat(31) + "01", "PC"), link())
        assertEquals("not encoded", "https://10.0.0.5:8443", link(u = "https://10.0.0.5:8443")?.url)
        assertEquals("https://172.31.0.1:65535", link(u = "https://172.31.0.1:65535")?.url)
    }

    @Test
    fun onlyAnAddressAtHome() {
        val bad = listOf(
            "", "http://192.168.1.20:4182", "https://192.168.1.20", "https://192.168.1.20:4182/", "https://192.168.1.20:4182/api", "https://192.168.1.20:4182?a",
            "https://user@192.168.1.20:4182", "https://192.168.1.20:4182@example.com:1", "https://example.com:4182", "https://8.8.8.8:4182", "https://127.0.0.1:4182",
            "https://169.254.1.1:4182", "https://172.32.0.1:4182", "https://172.15.0.1:4182", "https://192.169.1.1:4182", "https://100.64.0.1:4182",
            "https://192.168.1.256:4182", "https://192.168.01.2:4182", "https://192.168.1:4182", "https://192.168.1.20.1:4182", "https://3232235796:4182",
            "https://[fd00::1]:4182", "https://192.168.1.20:0", "https://192.168.1.20:65536", "https://192.168.1.20:04182", "https://192.168.1.20:4182\n", " https://192.168.1.20:4182",
        )
        for (u in bad) assertNull(u, link(u = java.net.URLEncoder.encode(u, "UTF-8")))
    }

    @Test
    fun onlyACodeAndACertificate() {
        for (c in listOf("", "K7QM-4XRT", "K7QM4XR", "K7QM4XRT2", "k7qm4xrt", "K7QM4XR0", "K7QM4XR1", "K7QM4XRI", "K7QM4XRO", "K7QM4XRU", "K7QM4XR%20")) assertNull(c, link(c = c))
        for (h in listOf("", "A".repeat(42), "A".repeat(44), "A".repeat(42) + "=", "A".repeat(42) + "%2B", "00".repeat(32))) assertNull(h, link(h = h))
    }

    @Test
    fun nothingElseIsALink() {
        for (text in listOf("", "cairn://connect", "cairn://connect?", "cairn://other?u=1", "https://example.com", "cairn://connect?u=%zz&c=K7QM4XRT&h=$hash&n=PC")) assertNull(text, ConnectLink.parse(text))
        val good = "cairn://connect?u=https://192.168.1.20:4182&c=K7QM4XRT&h=$hash&n=PC"
        assertNull("which one?", ConnectLink.parse("$good&u=https://192.168.1.66:4182"))
        assertNull("too long", ConnectLink.parse(good + "x".repeat(3000)))
        assertNull("no name", ConnectLink.parse(good.substringBeforeLast('&')))
    }

    @Test
    fun theNameIsOneLineOfText() {
        assertEquals("Desk & PC+", link(n = "Desk%20%26%20PC+")?.name)
        assertEquals("Desk PC", link(n = "%0A%20Desk%00%07%20PC%0D%0A")?.name)
        assertEquals("no turning the text around", "PCexe", link(n = "PC%E2%80%AEexe%E2%80%A8")?.name)
        assertEquals("Büro", link(n = "B%C3%BCro")?.name)
        assertEquals("a".repeat(63), link(n = "a".repeat(80))?.name)
        assertEquals("not half a character", "a".repeat(62), link(n = "a".repeat(62) + "%F0%9F%8F%94")?.name)
        assertNull(link(n = ""))
        assertNull(link(n = "%0A%00"))
    }

    @Test
    fun homeAddresses() {
        for (yes in listOf("10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1")) assertTrue(yes, isPrivateAddress(yes))
        for (no in listOf("", "9.0.0.1", "11.0.0.1", "172.32.0.1", "192.167.0.1", "1.2.3", "10.0.0.0.1", "10.0.0.-1", "10.0.0.a", "010.0.0.1")) assertFalse(no, isPrivateAddress(no))
    }
}
