package app.cairn.android

import app.cairn.android.api.model.VoiceResponse
import java.io.File
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.descriptors.SerialKind
import kotlinx.serialization.descriptors.StructureKind
import kotlinx.serialization.descriptors.elementDescriptors
import kotlinx.serialization.descriptors.getContextualDescriptor
import kotlinx.serialization.serializer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalSerializationApi::class)
class ApiTypesTest {
    /** A field's type, or what its list holds. */
    private fun SerialDescriptor.fields(): List<SerialDescriptor> =
        elementDescriptors.flatMap { if (it.kind == StructureKind.LIST || it.kind == StructureKind.MAP) it.fields() else listOf(it) }

    /** The generator leaves some types to [CairnJson]. One it doesn't know would fail only once the server sent it. */
    @Test
    fun everyTypeTheServerSendsCanBeRead() {
        val models = File("build/generated/openapi/src/main/kotlin/app/cairn/android/api/model").list().orEmpty().map { it.removeSuffix(".kt") }
        assertTrue("found them", models.size > 50)
        val unknown = models.flatMap { name ->
            val type = serializer(Class.forName("app.cairn.android.api.model.$name")).descriptor
            type.fields().filter { it.kind == SerialKind.CONTEXTUAL && CairnJson.serializersModule.getContextualDescriptor(it) == null }.map { "${it.serialName} in $name" }
        }
        assertEquals("add these to CairnJson", emptyList<String>(), unknown)
    }

    @Test
    fun aVoiceNotesText() {
        val said = CairnJson.decodeFromString<VoiceResponse>("""{"audio_id":"abcdefgh","text":"Hi.","duration_s":63.2,"suggested_keep":true}""")
        assertEquals(VoiceResponse("abcdefgh", "Hi.", 63.2, true), said)
    }
}
