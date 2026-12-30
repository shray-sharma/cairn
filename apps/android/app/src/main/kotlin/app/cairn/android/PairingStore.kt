package app.cairn.android

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.longPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.core.stringSetPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.first

/**
 * This device's pairing with the server. [serverUrl] is null for a phone that was connected with the
 * PC's link, unless Tailscale was set up on the PC ([PairingStore.learnTailscale]). It only has [home],
 * which is null until the server says it's on a home network.
 */
data class Pairing(val serverUrl: String?, val deviceId: String, val token: String, val home: HomeNetwork? = null) {
    /** Away from home there's no way to the server, and that's as it should be. */
    val homeOnly get() = serverUrl == null

    /** Where the server is, to show. */
    val address get() = serverUrl ?: home?.urls?.firstOrNull().orEmpty()
}

private val Context.pairingDataStore by preferencesDataStore(name = "pairing")

/** Keeps the pairing in DataStore, with the token encrypted by [TokenCipher]. */
class PairingStore(private val context: Context) {
    private val serverUrlKey = stringPreferencesKey("server_url")
    private val deviceIdKey = stringPreferencesKey("device_id")
    private val tokenKey = stringPreferencesKey("token_encrypted")
    private val homeUrlsKey = stringSetPreferencesKey("home_urls")
    private val homeCertificateKey = stringPreferencesKey("home_certificate")
    private val homePlaceKey = stringPreferencesKey("home_place")
    private val searchedOnKey = stringPreferencesKey("searched_on")
    private val searchedAtKey = longPreferencesKey("searched_at")
    private val removedKey = booleanPreferencesKey("removed")
    /** The server's address wasn't typed here: the server said it, and can take it back. */
    private val learnedKey = booleanPreferencesKey("server_url_learned")
    private val homeKeys = listOf(homeUrlsKey, homeCertificateKey, homePlaceKey, searchedOnKey, searchedAtKey)

    private suspend fun read() = context.pairingDataStore.data.first()

    /** Null if not paired, or if the token can no longer be decrypted (e.g. the key was lost). */
    suspend fun load(): Pairing? {
        val prefs = read()
        val serverUrl = prefs[serverUrlKey]
        val deviceId = prefs[deviceIdKey] ?: return null
        val token = prefs[tokenKey]?.let { runCatching { TokenCipher.decrypt(it) }.getOrNull() } ?: return null
        val home = prefs[homeCertificateKey]?.let { HomeNetwork(prefs[homeUrlsKey].orEmpty(), it, prefs[homePlaceKey]) }
        if (serverUrl == null && home == null) return null
        return Pairing(serverUrl, deviceId, token, home)
    }

    suspend fun isPaired(): Boolean = read()[deviceIdKey] != null

    /** The server's address. A phone that was removed still has it, to be paired again. */
    suspend fun serverUrl(): String? = read()[serverUrlKey]

    /** It was paired before, and wasn't unpaired here. */
    suspend fun wasPaired(): Boolean = read().let { it[serverUrlKey] != null || it[removedKey] == true }

    suspend fun save(pairing: Pairing) {
        val encrypted = TokenCipher.encrypt(pairing.token)
        context.pairingDataStore.edit {
            for (key in homeKeys + serverUrlKey + learnedKey + removedKey) it.remove(key)
            pairing.serverUrl?.let { url -> it[serverUrlKey] = url }
            it[deviceIdKey] = pairing.deviceId
            it[tokenKey] = encrypted
            pairing.home?.let { home ->
                it[homeUrlsKey] = home.urls
                it[homeCertificateKey] = home.certificate
                home.place?.let { place -> it[homePlaceKey] = place }
            }
        }
    }

    /** Where the server is on the home network, or null if it isn't on one. */
    suspend fun saveHome(home: HomeNetwork?) {
        context.pairingDataStore.edit {
            if (home == null) {
                for (key in homeKeys) it.remove(key)
            } else {
                it[homeUrlsKey] = home.urls
                it[homeCertificateKey] = home.certificate
            }
        }
    }

    /**
     * The server's address in Tailscale as it says itself, or null without one. It's for a phone that
     * was connected at home, which then syncs elsewhere too. An address that was typed stays.
     */
    suspend fun learnTailscale(url: String?) {
        context.pairingDataStore.edit {
            val typed = it[serverUrlKey] != null && it[learnedKey] != true
            if (typed) return@edit
            if (url == null) {
                it.remove(serverUrlKey)
                it.remove(learnedKey)
            } else {
                it[serverUrlKey] = url
                it[learnedKey] = true
            }
        }
    }

    /** The server with this certificate answered at [url], on the network [place]. */
    suspend fun answeredAt(certificate: String, url: String, place: String?) {
        context.pairingDataStore.edit {
            if (it[homeCertificateKey] != certificate) return@edit
            it[homeUrlsKey] = it[homeUrlsKey].orEmpty() + url
            if (place != null) it[homePlaceKey] = place
        }
    }

    suspend fun searched(): Searched? = read().let { Searched(it[searchedOnKey] ?: return null, it[searchedAtKey] ?: return null) }

    suspend fun saveSearched(searched: Searched) {
        context.pairingDataStore.edit {
            it[searchedOnKey] = searched.on
            it[searchedAtKey] = searched.at
        }
    }

    /** The server no longer knows this device: only the server's address stays. Not if the phone was paired again since. */
    suspend fun remove(deviceId: String) {
        context.pairingDataStore.edit {
            if (it[deviceIdKey] != deviceId) return@edit
            for (key in homeKeys + deviceIdKey + tokenKey) it.remove(key)
            it[removedKey] = true
        }
    }

    suspend fun clear() {
        context.pairingDataStore.edit { it.clear() }
    }
}
