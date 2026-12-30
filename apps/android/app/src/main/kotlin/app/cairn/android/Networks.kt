package app.cairn.android

import android.content.Context
import android.net.ConnectivityManager
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import java.net.Inet4Address
import javax.net.SocketFactory
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow

/** The Wi-Fi the phone is on, or a cable. With a VPN on, it's the one under it. */
class Wifi(
    /** Another one each time the phone connects. */
    val id: Long,
    /** The phone's own address there, with how many of its bits are the network's. */
    val address: String? = null,
    val prefix: Int = 0,
    val gateway: String? = null,
    /** Cairn's own connections go through a VPN. */
    val vpn: Boolean = false,
    /** Connects over this Wi-Fi also with a VPN on, where the VPN allows that. */
    val sockets: SocketFactory? = null,
) {
    /** What's the same whenever the phone is on this network, or on one that looks like it. */
    val place: String? get() = if (address == null || gateway == null) null else "$gateway ${(address.asNumber() and mask(prefix)).asAddress()}/$prefix"
}

/** What the phone is connected to. Tests have their own. */
interface Networks {
    fun wifi(): Wifi?

    /** Whether there's any network at all. */
    fun any(): Boolean

    /** Says when the phone gets a network, or changes to another one. Not the one it has already. */
    fun changes(): Flow<Unit>
}

class PhoneNetworks(context: Context) : Networks {
    private val manager = context.getSystemService(ConnectivityManager::class.java)

    /** Not the active network: with a VPN on, that's the VPN and not the Wi-Fi under it. */
    @Suppress("DEPRECATION")
    private fun all() = manager.allNetworks.mapNotNull { network -> manager.getNetworkCapabilities(network)?.let { network to it } }
        .filter { (_, has) -> !has.hasTransport(NetworkCapabilities.TRANSPORT_VPN) }

    override fun wifi(): Wifi? {
        val network = all().firstOrNull { (_, has) ->
            has.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || has.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        }?.first ?: return null
        val link: LinkProperties? = manager.getLinkProperties(network)
        val own = link?.linkAddresses?.firstOrNull { it.address is Inet4Address }
        return Wifi(
            network.networkHandle,
            own?.address?.hostAddress,
            own?.prefixLength ?: 0,
            link?.routes?.firstOrNull { it.isDefaultRoute && it.gateway is Inet4Address }?.gateway?.hostAddress,
            vpn = manager.getNetworkCapabilities(manager.activeNetwork)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true,
            network.socketFactory,
        )
    }

    override fun any() = all().any { (_, has) -> has.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) }

    override fun changes(): Flow<Unit> = callbackFlow {
        var last = manager.activeNetwork?.let { on -> manager.getNetworkCapabilities(on)?.let { way(on, it) } }
        // Android says what a network can do right after it's there, and when that changes.
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onCapabilitiesChanged(network: Network, has: NetworkCapabilities) {
                val now = way(network, has)
                if (now != null && now != last) trySend(Unit)
                last = now
            }

            override fun onLost(network: Network) {
                last = null
            }
        }
        manager.registerDefaultNetworkCallback(callback)
        awaitClose { manager.unregisterNetworkCallback(callback) }
    }

    /** A network, and what it goes over. A VPN stays when the Wi-Fi under it goes, and is none by itself. */
    private fun way(network: Network, has: NetworkCapabilities): Pair<Network, List<Int>>? {
        val over = UNDER_VPN.filter(has::hasTransport)
        return if (over.isEmpty() && has.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) null else network to over
    }

    private companion object {
        val UNDER_VPN = listOf(
            NetworkCapabilities.TRANSPORT_WIFI,
            NetworkCapabilities.TRANSPORT_CELLULAR,
            NetworkCapabilities.TRANSPORT_ETHERNET,
            NetworkCapabilities.TRANSPORT_BLUETOOTH,
        )
    }
}

internal fun mask(prefix: Int): Long = (0xFFFFFFFFL shl (32 - prefix)) and 0xFFFFFFFFL

internal fun String.asNumber(): Long = split('.').fold(0L) { sum, part -> sum * 256 + part.toLong() }

internal fun Long.asAddress(): String = (3 downTo 0).joinToString(".") { "${(this shr (8 * it)) and 255}" }
