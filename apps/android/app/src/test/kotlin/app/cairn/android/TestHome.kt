package app.cairn.android

import java.io.ByteArrayInputStream
import java.io.File
import java.net.ConnectException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketAddress
import java.security.KeyStore
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.SocketFactory
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLServerSocket
import kotlinx.coroutines.flow.MutableSharedFlow

/** A PC's certificate with its key, made by the JDK's keytool when it's first needed, so none is kept in the repo. */
class TestCertificate private constructor() {
    private val store: KeyStore = KeyStore.getInstance("PKCS12").apply { load(ByteArrayInputStream(make()), PASSWORD.toCharArray()) }
    private val hash = MessageDigest.getInstance("SHA-256").digest(store.getCertificate(ALIAS).encoded)

    val hex = hash.joinToString("") { "%02x".format(it) }
    val base64Url: String = Base64.getUrlEncoder().withoutPadding().encodeToString(hash)

    fun listen(): SSLServerSocket {
        val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, PASSWORD.toCharArray()) }
        val tls = SSLContext.getInstance("TLS").apply { init(keys.keyManagers, null, null) }
        return (tls.serverSocketFactory.createServerSocket(0) as SSLServerSocket).apply { enabledProtocols = arrayOf("TLSv1.3") }
    }

    companion object {
        private const val ALIAS = "cairn"
        private const val PASSWORD = "for-tests"
        val PC by lazy { TestCertificate() }
        val STRANGER by lazy { TestCertificate() }

        private fun make(): ByteArray {
            val file = File.createTempFile("cairn", ".p12").apply { delete() }
            val made = ProcessBuilder(
                File(System.getProperty("java.home"), "bin/keytool").path, "-genkeypair", "-alias", ALIAS, "-keyalg", "EC", "-groupname", "secp256r1",
                "-dname", "CN=Cairn", "-validity", "3650", "-storetype", "PKCS12", "-storepass", PASSWORD, "-keystore", file.path,
            ).redirectErrorStream(true).start()
            val said = made.inputStream.bufferedReader().readText()
            check(made.waitFor() == 0) { said }
            return file.readBytes().also { file.delete() }
        }
    }
}

/** A home network: what listens at which address. Everything that's tried there is written down. */
class TestWifi(vararg listening: Pair<String, TestServer>) : SocketFactory() {
    val listening = listening.toMap().toMutableMap()
    val tried = CopyOnWriteArrayList<String>()

    override fun createSocket(): Socket = object : Socket() {
        override fun connect(to: SocketAddress, timeout: Int) {
            val address = (to as InetSocketAddress).address.hostAddress!!
            tried += address
            val server = this@TestWifi.listening[address] ?: throw ConnectException("Nothing at $address")
            super.connect(InetSocketAddress("127.0.0.1", server.port), timeout)
        }
    }

    override fun createSocket(host: String?, port: Int): Socket = error("not used")
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket = error("not used")
    override fun createSocket(host: InetAddress?, port: Int): Socket = error("not used")
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket = error("not used")
}

/** What the phone is connected to. */
class TestNetworks(var wifi: Wifi? = null, var mobile: Boolean = false) : Networks {
    override fun wifi() = wifi
    override fun any() = wifi != null || mobile

    private val new = MutableSharedFlow<Unit>(extraBufferCapacity = 1)
    override fun changes() = new

    /** The phone gets a network. */
    fun come() = check(new.tryEmit(Unit))
}

fun homeWifi(id: Long = 1, vpn: Boolean = false, sockets: SocketFactory? = null) = Wifi(id, "192.168.1.50", 24, "192.168.1.1", vpn, sockets)
fun otherWifi(id: Long = 9) = Wifi(id, "10.20.0.7", 16, "10.20.0.1")
