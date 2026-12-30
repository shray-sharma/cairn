package app.cairn.android.settings

import android.content.Context
import androidx.compose.runtime.staticCompositionLocalOf
import app.cairn.android.CairnJson
import app.cairn.android.api.model.Backups
import app.cairn.android.api.model.Extras
import app.cairn.android.api.model.Leaves
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.data.LocalStore
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/** How a server from before it could be asked is taken, and one that hasn't answered yet. */
val EVERYTHING = Extras(calendar = true, voice = true, keyPoints = true, unpack = true)

/** What the server has set up, for any part of any screen. What it doesn't have doesn't show. */
val LocalExtras = staticCompositionLocalOf { EVERYTHING }

/** The server's extras as this phone last heard of them. */
suspend fun extras(context: Context): Extras = LocalStore.serverInfo(context)?.extras ?: EVERYTHING

/**
 * Whether a Google Calendar can be connected at the server, or is. One from before that was told
 * apart says only whether there can be events.
 */
val ServerInfo.canConnectCalendar get() = calendarAvailable ?: extras.calendar

/** What the server is and what it does with the data, as far as this version of the app knows the words for it. */
@Serializable
data class ServerFacts(
    val info: ServerInfo,
    val homeNetwork: Boolean,
    /** Null when the server can't tell. */
    val diskEncrypted: Boolean?,
    /** Null when they're in a state that's newer than this app. */
    val backups: Backups?,
    val leaves: List<Leaves>,
    /** Something in the list is newer than this app, so it can't say that nothing else leaves. */
    val moreLeaves: Boolean,
)

/** The server's answer. [facts] is null for one from before it could be asked. */
@Serializable
data class ServerAnswer(val facts: ServerFacts?)

/**
 * Reads a `GET /api/server/status` body piece by piece: servers are updated before phones, and one
 * word that's new would otherwise fail all of it.
 */
fun serverFacts(info: ServerInfo, status: JsonObject): ServerFacts {
    val leaves = CairnJson.decodeFromJsonElement<List<JsonElement>>(status["leaves"] ?: JsonNull)
    val known = leaves.mapNotNull { known<Leaves>(it) }
    return ServerFacts(
        info,
        homeNetwork = CairnJson.decodeFromJsonElement(status["home_network"] ?: JsonNull),
        diskEncrypted = CairnJson.decodeFromJsonElement(status["disk_encrypted"] ?: JsonNull),
        backups = known<Backups>(status["backups"] ?: JsonNull),
        leaves = known,
        moreLeaves = known.size < leaves.size,
    )
}

/** Null for something this app can't read. */
inline fun <reified T : Any> known(json: JsonElement): T? = try {
    CairnJson.decodeFromJsonElement<T>(json)
} catch (_: SerializationException) {
    null
}
