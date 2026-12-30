package app.cairn.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.SystemClock
import android.provider.Settings
import java.io.IOException
import java.security.MessageDigest
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import javax.net.SocketFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager
import kotlin.coroutines.resume
import kotlinx.coroutines.cancelChildren
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/**
 * Where the server answers on the home network, without Tailscale (SPEC §6): its addresses, and
 * the SHA-256 of its certificate. Learned from the server on each sync. [place] is the network where
 * it last answered (see [Wifi.place]), null until it has.
 */
data class HomeNetwork(val urls: Set<String>, val certificate: String, val place: String? = null)

/**
 * Accepts one certificate and no other. The server signs its own, so there's no authority to
 * check it with; the paired server said which one to expect. Its name and dates don't matter.
 */
@SuppressLint("CustomX509TrustManager")
class PinnedCertificate(private val sha256: String) : X509TrustManager {
    override fun checkServerTrusted(chain: Array<X509Certificate>?, authType: String?) {
        val shown = chain?.firstOrNull() ?: throw CertificateException("No certificate")
        val hash = MessageDigest.getInstance("SHA-256").digest(shown.encoded).joinToString("") { "%02x".format(it) }
        if (hash != sha256) throw CertificateException("Not the paired server's certificate")
    }

    override fun checkClientTrusted(chain: Array<X509Certificate>?, authType: String?) =
        throw CertificateException("Servers only")

    override fun getAcceptedIssuers(): Array<X509Certificate> = emptyArray()

    /** For connections to a server with it. */
    val tls: SSLContext by lazy { SSLContext.getInstance("TLS").apply { init(null, arrayOf(this@PinnedCertificate), null) } }
}

/** The way to the server at home: its address, and [over] the Wi-Fi's own sockets where the usual ones may be a VPN's. */
data class HomeWay(val url: String, val over: Wifi? = null)

/** The last look for the server at home: on which Wi-Fi, and the address that answered, if any. */
data class HomeLook(val wifi: Long, val home: HomeNetwork, val url: String?, val at: Long, val over: Wifi? = null) {
    /** False once it's time to look again: another Wi-Fi, other addresses, or a miss a while ago. */
    fun holds(wifi: Long, home: HomeNetwork, now: Long): Boolean =
        wifi == this.wifi && home == this.home && (url != null || now - at < RETRY_MS)

    companion object {
        /** Long enough for one sync to look once; short enough to notice the PC waking up. */
        const val RETRY_MS = 20_000L
    }
}

/** Finds the server on the home network. [CairnApi] uses its paired address when this has none. */
object HomeRoute {
    private const val CONNECT_S = 2L
    /** For something else at that address, on another Wi-Fi, that connects and then says nothing. */
    private const val ANSWER_S = 3L
    /** Android 17 asks before an app may use the local network. */
    private const val ASKS_FROM_SDK = 37

    private lateinit var app: Context
    private val lock = Mutex()
    private val clients = ConcurrentHashMap<Triple<String, OkHttpClient, Long?>, OkHttpClient>()

    @Volatile
    private var look: HomeLook? = null

    /** The person asked for a look: it's for any Wi-Fi, and it searches. */
    @Volatile
    private var asked = false

    /** What the phone is connected to, and how the usual connections are made. Tests have their own. */
    internal var networks: (Context) -> Networks = ::PhoneNetworks
    internal var sockets: SocketFactory = SocketFactory.getDefault()

    /** Whether requests are going over the home network now. */
    val inUse: Boolean get() = answering != null

    /** The address that answers there. */
    val answering: String? get() = look?.url

    fun start(context: Context) {
        app = context.applicationContext
        look = null
        asked = false
        clients.clear()
    }

    fun allowed(context: Context): Boolean =
        Build.VERSION.SDK_INT < ASKS_FROM_SDK ||
            context.checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED

    private fun wifi(context: Context): Wifi? = if (allowed(context)) networks(context).wifi() else null

    /** On a Wi-Fi, but Cairn's connections go through a VPN, which may not let them reach it. */
    fun vpnInTheWay(context: Context): Boolean = wifi(context)?.vpn == true

    /** Home is the Wi-Fi where the server last answered, or one that looks like it. */
    fun onWifi(context: Context, home: HomeNetwork?): OnWifi {
        val wifi = wifi(context) ?: return OnWifi.NO
        return if (home != null && wifi.isAt(home)) OnWifi.HOME else OnWifi.OTHER
    }

    private fun Wifi.isAt(home: HomeNetwork) = home.place == null || place == home.place

    /** The phone knows that it can't reach the server, without asking it. */
    fun outOfReach(context: Context, server: Pairing): Boolean = when {
        server.homeOnly -> onWifi(context, server.home) != OnWifi.HOME
        else -> !networks(context).any()
    }

    /** Forgets that the server wasn't found on this Wi-Fi: the phone had only just come onto it. */
    fun lookAgain() {
        if (look?.url == null) look = null
    }

    /** The person wants another look now. */
    fun ask() {
        asked = true
    }

    /**
     * The way to the server on this Wi-Fi, or null if it isn't on it. A phone that only has the home
     * network asks nothing on another Wi-Fi, unless the person wants it to.
     */
    suspend fun find(server: Pairing, via: OkHttpClient): HomeWay? = lock.withLock {
        val home = server.home ?: return null
        val wifi = wifi(app)
        val wanted = asked
        asked = false
        val now = SystemClock.elapsedRealtime()
        val last = look?.takeIf { wifi != null && !wanted && it.holds(wifi.id, home, now) }
        // One that answered makes this its Wi-Fi, though [server] may not know that yet.
        if (wifi == null || (server.homeOnly && !wanted && last?.url == null && !wifi.isAt(home))) {
            look = null
            return null
        }
        if (last != null) return last.url?.let { HomeWay(it, last.over) }
        val way = firstToAnswer(home, home.urls, wifi, via) ?: search(home, wifi, wanted && server.homeOnly, via)
        look = HomeLook(wifi.id, home, way?.url, SystemClock.elapsedRealtime(), way?.over)
        if (way != null) remember(home, way, wifi)
        return way
    }

    /** The way to a PC that this phone isn't connected to yet, and that network's place. */
    suspend fun reach(home: HomeNetwork, via: OkHttpClient): Pair<HomeWay, String?>? {
        val wifi = wifi(app) ?: return null
        return firstToAnswer(home, home.urls, wifi, via)?.let { it to wifi.place }
    }

    private suspend fun remember(home: HomeNetwork, way: HomeWay, wifi: Wifi) {
        if (way.url in home.urls && (wifi.place == null || wifi.place == home.place)) return
        PairingStore(app).answeredAt(home.certificate, way.url, wifi.place)
    }

    /** The router gave the PC another address: asks the ones around the phone's own, on the same Wi-Fi only. */
    private suspend fun search(home: HomeNetwork, wifi: Wifi, wanted: Boolean, via: OkHttpClient): HomeWay? {
        if (!wanted && (home.place == null || wifi.place != home.place)) return null
        val port = home.urls.firstOrNull()?.toHttpUrl()?.port ?: return null
        val addresses = HomeSearch.around(wifi.address ?: return null, wifi.prefix)
        if (addresses.isEmpty()) return null
        val store = PairingStore(app)
        // The network's number starts again with the phone.
        val on = "${Settings.Global.getInt(app.contentResolver, Settings.Global.BOOT_COUNT, 0)} ${wifi.id}"
        val now = System.currentTimeMillis()
        if (!wanted && store.searched()?.allowsAnother(on, now) == false) return null
        store.saveSearched(Searched(on, now))
        val certificate = PinnedCertificate(home.certificate)
        val from = listOfNotNull(sockets, wifi.sockets.takeIf { wifi.vpn })
        val address = HomeSearch.first(addresses) { HomeSearch.has(certificate, it, port, from) } ?: return null
        return firstToAnswer(home, setOf("https://$address:$port"), wifi, via)
    }

    /** A request to [url] failed: use the paired address until the next look. */
    fun lost(url: String) {
        val last = look ?: return
        if (last.url == url) look = last.copy(url = null, at = SystemClock.elapsedRealtime())
    }

    /** [via], trusting only the home server's certificate and quick to give up connecting. */
    @SuppressLint("BadHostnameVerifier")
    fun client(certificate: String, way: HomeWay, via: OkHttpClient): OkHttpClient = clients.getOrPut(Triple(certificate, via, way.over?.id)) {
        val trust = PinnedCertificate(certificate)
        via.newBuilder()
            .connectTimeout(CONNECT_S, TimeUnit.SECONDS)
            .socketFactory(way.over?.sockets ?: sockets)
            .sslSocketFactory(trust.tls.socketFactory, trust)
            // The certificate itself is checked, which says more than the name on it.
            .hostnameVerifier { _, _ -> true }
            .build()
    }

    /**
     * Asks every address at once, so one that no longer exists doesn't hold up the others. With a VPN
     * on also around it, which Android refuses unless the VPN allows it.
     */
    private suspend fun firstToAnswer(home: HomeNetwork, urls: Set<String>, wifi: Wifi, via: OkHttpClient): HomeWay? = coroutineScope {
        val answers = Channel<HomeWay?>(Channel.UNLIMITED)
        val ways = urls.flatMap { listOfNotNull(HomeWay(it), HomeWay(it, wifi).takeIf { wifi.vpn && wifi.sockets != null }) }
        for (way in ways) launch { answers.send(way.takeIf { answers(client(home.certificate, it, via), it.url) }) }
        var found: HomeWay? = null
        for (i in ways.indices) {
            found = answers.receive() ?: continue
            break
        }
        coroutineContext.cancelChildren()
        found
    }

    private suspend fun answers(client: OkHttpClient, url: String): Boolean = suspendCancellableCoroutine { waiting ->
        val call = client.newCall(Request.Builder().url("$url/healthz").build())
        call.timeout().timeout(ANSWER_S, TimeUnit.SECONDS)
        waiting.invokeOnCancellation { call.cancel() }
        call.enqueue(
            object : Callback {
                override fun onFailure(call: Call, e: IOException) = waiting.resume(false)

                override fun onResponse(call: Call, response: Response) =
                    response.use { waiting.resume(it.isSuccessful) }
            },
        )
    }
}
