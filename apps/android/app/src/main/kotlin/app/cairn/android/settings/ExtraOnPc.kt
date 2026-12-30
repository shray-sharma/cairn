package app.cairn.android.settings

import app.cairn.android.CairnJson
import app.cairn.android.api.model.ExtraDownload
import app.cairn.android.api.model.ExtraId
import java.util.Locale
import kotlin.math.roundToLong
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement

/** Voice or key points, as a download on the server's PC (SPEC 4.15). The sizes are in bytes. */
@Serializable
data class ExtraOnPc(
    /** Null when it's one that's newer than this app. */
    val state: ExtraDownload.State?,
    val size: Long,
    /** How much of [size] is there. */
    val done: Long,
    /** The space it takes once it's on. */
    val disk: Long,
    /** What it takes while it works. */
    val ram: Long,
    /** Why it stopped. Null then when it's a reason that's newer than this app. */
    val problem: ExtraDownload.Problem? = null,
) {
    /** It gets further by itself, also once the PC has a connection again. */
    val moves get() = state == ExtraDownload.State.DOWNLOADING || state == ExtraDownload.State.FAILED && problem == ExtraDownload.Problem.OFFLINE
}

/** What can be downloaded onto the server's PC. Null where one can't. */
@Serializable
data class Downloads(
    val voice: ExtraOnPc? = null,
    /** Missing from what a phone kept before there was any. */
    val keyPoints: ExtraOnPc? = null,
) {
    val all get() = listOfNotNull(voice, keyPoints)

    operator fun get(id: ExtraId) = when (id) {
        ExtraId.VOICE -> voice
        ExtraId.KEY_POINTS -> keyPoints
    }

    fun with(id: ExtraId, extra: ExtraOnPc) = when (id) {
        ExtraId.VOICE -> copy(voice = extra)
        ExtraId.KEY_POINTS -> copy(keyPoints = extra)
    }
}

/** Reads a `GET /api/extras` body, without what's newer than this app. */
fun downloads(answer: JsonObject): Downloads {
    val all = CairnJson.decodeFromJsonElement<List<JsonObject>>(answer["extras"] ?: JsonNull)
    return all.fold(Downloads()) { found, extra ->
        val id = extra["id"]?.let { known<ExtraId>(it) }
        if (id == null) found else found.with(id, extraOnPc(extra))
    }
}

/** Reads it piece by piece, as [serverFacts] does. */
fun extraOnPc(json: JsonObject): ExtraOnPc {
    fun bytes(name: String): Long = CairnJson.decodeFromJsonElement(json[name] ?: JsonNull)
    fun word(name: String): JsonElement = json[name] ?: JsonNull
    return ExtraOnPc(known(word("state")), bytes("size"), bytes("done"), bytes("disk"), bytes("ram"), known(word("problem")))
}

private const val MB = 1_000_000L
private const val GB = 1_000_000_000L

/** 1.5, and 2 rather than 2.0 */
private fun gigabytes(bytes: Long) = "%.1f".format(Locale.US, bytes.toDouble() / GB).removeSuffix(".0")

/** Smaller sizes are in MB, to the nearest 10. */
private fun inGigabytes(bytes: Long) = bytes >= 995 * MB

private fun tens(bytes: Long) = (bytes.toDouble() / (10 * MB)).roundToLong() * 10

/** "750 MB", "1.5 GB" */
fun space(bytes: Long) = if (inGigabytes(bytes)) "${gigabytes(bytes)} GB" else "${tens(bytes)} MB"

/** "310 of 750 MB" */
fun progress(done: Long, size: Long): String {
    // Rounded down, so it isn't all there before it is.
    val part = if (inGigabytes(size)) gigabytes(done / (100 * MB) * (100 * MB)) else "${done / (10 * MB) * 10}"
    return "$part of ${space(size)}"
}
