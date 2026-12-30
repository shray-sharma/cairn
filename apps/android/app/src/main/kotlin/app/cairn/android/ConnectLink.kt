package app.cairn.android

import java.net.URLDecoder
import java.util.Base64

/** What the PC's page hands to the app to connect it (apps/server/src/phone-page.ts). */
data class ConnectLink(
    /** The PC's address on the home network. */
    val url: String,
    val code: String,
    /** The SHA-256 of its certificate, in hex. */
    val certificate: String,
    /** What the PC is called. */
    val name: String,
) {
    companion object {
        private const val START = "cairn://connect?"
        private const val LONGEST = 2000
        private const val LONGEST_NAME = 63
        private val address = Regex("""https://([0-9.]{7,15}):([1-9][0-9]{0,4})""")
        /** The code's alphabet, as in packages/shared: nothing that's easy to misread. */
        private val pairingCode = Regex("[2-9A-HJKMNP-TV-Z]{8}")
        private val hash = Regex("[A-Za-z0-9_-]{43}")

        /** Null unless every part is right: any app and any website can send one. */
        fun parse(text: String): ConnectLink? {
            if (text.length > LONGEST || !text.startsWith(START)) return null
            val parts = text.removePrefix(START).split('&').map { it.substringBefore('=') to it.substringAfter('=', "") }
            fun part(name: String) = parts.singleOrNull { it.first == name }?.second?.let(::decoded)
            val (ip, port) = address.matchEntire(part("u") ?: return null)?.destructured ?: return null
            if (!isPrivateAddress(ip) || port.toInt() > 65535) return null
            val code = part("c")?.takeIf(pairingCode::matches) ?: return null
            val certificate = part("h")?.takeIf(hash::matches)?.let { Base64.getUrlDecoder().decode(it) } ?: return null
            val name = part("n")?.let(::oneLine)?.ifEmpty { null } ?: return null
            return ConnectLink("https://$ip:$port", code, certificate.joinToString("") { "%02x".format(it) }, name)
        }

        /** A plus is a plus here, not a space. */
        private fun decoded(part: String): String? =
            runCatching { URLDecoder.decode(part.replace("+", "%2B"), Charsets.UTF_8.name()) }.getOrNull()

        /** Without what could change how the text around it reads: control characters, and ones that turn its direction. */
        private fun oneLine(name: String) = name
            .filterNot { it.isISOControl() || it.category in invisible }
            .trim().take(LONGEST_NAME).trimEnd(Char::isHighSurrogate).trim()

        private val invisible = setOf(CharCategory.FORMAT, CharCategory.LINE_SEPARATOR, CharCategory.PARAGRAPH_SEPARATOR)
    }
}

/** An IPv4 address that home networks hand out. */
fun isPrivateAddress(address: String): Boolean {
    val parts = address.split('.').map { part -> part.toIntOrNull()?.takeIf { it in 0..255 && part == "$it" } ?: return false }
    if (parts.size != 4) return false
    val (a, b) = parts
    return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
}
