package app.cairn.android

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerializationException
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.SerialKind
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.descriptors.getContextualDescriptor
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * Reads an answer from a server that's newer than this app, or a file from an app that was older.
 * What this app can't read, such as a word that's new, costs only the item it's in: a list goes
 * without that item, and an optional field without its value. Throws when nothing is left.
 */
fun <T> Json.read(serializer: KSerializer<T>, json: JsonElement): T = try {
    decodeFromJsonElement(serializer, json)
} catch (e: SerializationException) {
    decodeFromJsonElement(serializer, readable(serializer.descriptor, json) ?: throw e)
}

fun <T> Json.read(serializer: KSerializer<T>, text: String): T = try {
    decodeFromString(serializer, text)
} catch (_: SerializationException) {
    read(serializer, parseToJsonElement(text))
}

/** [json] without what [type] can't take, or null when that's all of it. */
@OptIn(ExperimentalSerializationApi::class)
private fun Json.readable(type: SerialDescriptor, json: JsonElement): JsonElement? {
    if (json is JsonNull) return json.takeIf { type.isNullable }
    return when (type.kind) {
        SerialKind.CONTEXTUAL -> serializersModule.getContextualDescriptor(type)?.let { readable(it, json) }
        SerialKind.ENUM -> json.takeIf { it is JsonPrimitive && type.getElementIndex(it.content) >= 0 }
        StructureKind.LIST -> (json as? JsonArray)?.let { all -> JsonArray(all.mapNotNull { readable(type.getElementDescriptor(0), it) }) }
        StructureKind.MAP -> (json as? JsonObject)?.let { all ->
            JsonObject(all.mapNotNull { (key, value) -> readable(type.getElementDescriptor(1), value)?.let { key to it } }.toMap())
        }
        StructureKind.CLASS -> (json as? JsonObject)?.let { fields(type, it) }
        else -> json
    }
}

/** An item with the fields this app knows, or null when one it can't be without isn't there or can't be read. */
@OptIn(ExperimentalSerializationApi::class)
private fun Json.fields(type: SerialDescriptor, json: JsonObject): JsonObject? {
    val known = mutableMapOf<String, JsonElement>()
    for (n in 0 until type.elementsCount) {
        val name = type.getElementName(n)
        val field = type.getElementDescriptor(n)
        val value = json[name]?.let { readable(field, it) }
        when {
            value != null -> known[name] = value
            type.isElementOptional(n) -> Unit
            field.isNullable -> known[name] = JsonNull
            else -> return null
        }
    }
    return JsonObject(known)
}
