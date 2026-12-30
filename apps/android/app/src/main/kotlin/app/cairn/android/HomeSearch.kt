package app.cairn.android

import java.io.IOException
import java.net.InetSocketAddress
import java.net.Socket
import javax.net.SocketFactory
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext

/** The last search for the PC: on which connection to a Wi-Fi, and when. */
data class Searched(val on: String, val at: Long) {
    /** Once per connection to the Wi-Fi, and once an hour. */
    fun allowsAnother(on: String, now: Long) = on != this.on && now - at !in 0 until APART_MS

    companion object {
        const val APART_MS = 3600_000L
    }
}

/** Looks for the PC on the Wi-Fi it was on before, after the router gave it another address (SPEC 4.14). */
object HomeSearch {
    private const val MOST = 254
    private const val AT_ONCE = 32
    private const val CONNECT_MS = 400
    private const val ANSWER_MS = 2000

    /** The addresses to ask, the ones next to the phone's own first. None where it isn't a home's. */
    fun around(own: String, prefix: Int): List<String> {
        if (!isPrivateAddress(own) || prefix !in 8..30) return emptyList()
        val at = own.asNumber()
        val first = (at and mask(prefix)) + 1
        val last = (at or mask(prefix).inv() and 0xFFFFFFFFL) - 1
        return generateSequence(1L) { it + 1 }
            .takeWhile { at - it >= first || at + it <= last }
            .flatMap { listOf(at - it, at + it) }
            .filter { it in first..last }
            .take(MOST).map { it.asAddress() }.toList()
    }

    /** The first of [addresses] that [isIt]. */
    suspend fun first(addresses: List<String>, isIt: suspend (String) -> Boolean): String? = coroutineScope {
        val turns = Semaphore(AT_ONCE)
        val found = CompletableDeferred<String?>()
        val asking = launch {
            for (address in addresses) launch { turns.withPermit { if (isIt(address)) found.complete(address) } }
        }
        launch {
            asking.join()
            found.complete(null)
        }
        found.await().also { coroutineContext.cancelChildren() }
    }

    /** Whether what listens there has this certificate. It's asked nothing else. */
    suspend fun has(certificate: PinnedCertificate, address: String, port: Int, sockets: List<SocketFactory>): Boolean = withContext(Dispatchers.IO) {
        sockets.any { from ->
            try {
                from.createSocket().use { socket ->
                    socket.connect(InetSocketAddress(address, port), CONNECT_MS)
                    socket.soTimeout = ANSWER_MS
                    certificate.handshake(socket, address, port)
                }
                true
            } catch (_: IOException) {
                false
            }
        }
    }

    private fun PinnedCertificate.handshake(over: Socket, address: String, port: Int) =
        (tls.socketFactory.createSocket(over, address, port, true) as javax.net.ssl.SSLSocket).use { it.startHandshake() }
}
