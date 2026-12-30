package app.cairn.android.journal

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.cairn.android.ApiException
import app.cairn.android.CairnApi
import app.cairn.android.CairnJson
import app.cairn.android.Pairing
import app.cairn.android.PairingStore
import app.cairn.android.SignOut
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.JournalTyped
import app.cairn.android.api.model.JournalUpload
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException
import kotlinx.serialization.Serializable

/** An entry that's still on the phone. [text] is null for a recording. */
data class WaitingEntry(val id: String, val recordedAt: String, val durationS: Double, val text: String? = null)

/**
 * Journal entries made on the phone, waiting to upload (SPEC 4.9e). Each is a small JSON file in the
 * app's own storage, with the text of a typed one, and a recording beside it for a spoken one. They're
 * deleted only once the server has the entry. The upload uses the entry's id, so sending it twice saves it once.
 */
object JournalQueue {
    @Serializable
    private data class Meta(val recordedAt: String, val durationS: Double, val text: String? = null)

    private val waiting = MutableStateFlow(emptyList<WaitingEntry>())

    /** The ones waiting, newest first. */
    val pending: StateFlow<List<WaitingEntry>> = waiting.asStateFlow()

    private val api = CairnApi()

    private fun dir(context: Context) = File(context.filesDir, "journal-pending").apply { mkdirs() }

    private fun about(context: Context, id: String) = File(dir(context), "$id.json")

    /** An entry's recording. */
    fun file(context: Context, id: String) = File(dir(context), "$id.ogg")

    /** Moves a finished recording into the queue and starts an upload. */
    fun add(context: Context, recording: File, startedAt: Long, seconds: Double) {
        val id = UUID.randomUUID().toString()
        val audio = file(context, id)
        if (!recording.renameTo(audio)) {
            recording.copyTo(audio, overwrite = true)
            recording.delete()
        }
        // The JSON last: an entry counts once both are written.
        add(context, id, Meta(Instant.ofEpochMilli(startedAt).toString(), seconds))
    }

    /** Puts a typed entry into the queue and starts an upload. */
    fun add(context: Context, text: String, writtenAt: Long) =
        add(context, UUID.randomUUID().toString(), Meta(Instant.ofEpochMilli(writtenAt).toString(), durationS = 0.0, text))

    private fun add(context: Context, id: String, meta: Meta) {
        // All of it or nothing: a typed entry has no other copy.
        val part = File(dir(context), "$id.json.tmp")
        part.writeText(CairnJson.encodeToString(Meta.serializer(), meta))
        if (!part.renameTo(about(context, id))) throw IOException("Couldn't keep the entry")
        read(context)
        JournalUploadWorker.kick(context)
    }

    /** Looks again at what's waiting. */
    fun read(context: Context): List<WaitingEntry> {
        val found = dir(context).listFiles { f -> f.name.endsWith(".json") }.orEmpty().mapNotNull { file ->
            runCatching { CairnJson.decodeFromString(Meta.serializer(), file.readText()) }.getOrNull()
                ?.let { WaitingEntry(file.nameWithoutExtension, it.recordedAt, it.durationS, it.text) }
        }
        return found.sortedByDescending { Instant.parse(it.recordedAt) }.also { waiting.value = it }
    }

    /** Forgets an entry. One that's being uploaded is deleted on the server once it's there. */
    fun delete(context: Context, id: String) {
        about(context, id).delete()
        file(context, id).delete()
        read(context)
    }

    /** Forgets all of them. */
    fun clear(context: Context) {
        dir(context).deleteRecursively()
        read(context)
    }

    /** One sender at a time: the open app and the worker. The second one finds nothing left. */
    private val sending = Mutex()

    /** Uploads what's waiting, oldest first. True if something should be tried again later. */
    suspend fun flush(context: Context): Boolean = withContext(Dispatchers.IO) { sending.withLock { send(context) } }

    private suspend fun send(context: Context): Boolean {
        val pairing = PairingStore(context).load() ?: return false
        var retry = false
        for (entry in read(context).asReversed()) {
            // Deleted while another one was uploading.
            if (!about(context, entry.id).exists()) continue
            val upload = if (entry.text != null) typed(entry, entry.text) else spoken(context, entry) ?: continue
            val saved = try {
                upload(pairing)
            } catch (e: ApiException) {
                if (e.isRemoved) {
                    SignOut.removed(context, pairing)
                    return false
                }
                // Not reachable, or a server from before 1.3 without voice, which doesn't take
                // recordings, or one from before entries could be typed: later. Anything else stays
                // on the phone rather than being lost, and isn't retried on its own.
                if (e.isTransient || e.status == 409 || (e.status == 404 && entry.text != null)) retry = true
                continue
            } catch (e: SerializationException) {
                // It's there, whatever this build makes of the answer.
                null
            }
            if (about(context, entry.id).exists()) {
                // In the journal before it leaves the queue, so it's never out of both.
                if (saved != null) Journal.put(context, saved)
                delete(context, entry.id)
            } else {
                try {
                    Journal.delete(context, pairing, entry.id)
                } catch (e: ApiException) {
                    // It shows in the journal, where it can be deleted again.
                    Log.w("Journal", "deleted while uploading, but kept: ${e.status} ${e.code}")
                }
            }
        }
        return retry
    }

    private fun typed(entry: WaitingEntry, text: String): suspend (Pairing) -> JournalEntry =
        { api.writeJournal(it, JournalTyped(id = entry.id, writtenAt = entry.recordedAt, text = text)) }

    /** Null when its recording can't be read. */
    private fun spoken(context: Context, entry: WaitingEntry): (suspend (Pairing) -> JournalEntry)? {
        val recording = file(context, entry.id)
        if (!recording.exists()) {
            delete(context, entry.id)
            return null
        }
        val sound = try {
            recording.readBytes()
        } catch (e: IOException) {
            // Deleted just now, or it can't be read this time.
            return null
        }
        val body = JournalUpload(
            id = entry.id,
            recordedAt = entry.recordedAt,
            durationS = entry.durationS.toInt().coerceIn(0, 1860),
            mediaType = JournalUpload.MediaType.AUDIO_SLASH_OGG,
            `data` = Base64.getEncoder().encodeToString(sound),
        )
        return { api.uploadJournal(it, body) }
    }
}

/** Uploads waiting journal entries once there's a network, retrying with backoff. */
class JournalUploadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        if (JournalQueue.flush(applicationContext)) Result.retry() else Result.success()

    companion object {
        /** For a new entry. A worker that's running may have looked at what waits before it, so another one follows. */
        fun kick(context: Context) = enqueue(context, ExistingWorkPolicy.APPEND_OR_REPLACE)

        /** Makes sure there's one, and adds none where there is. */
        fun ensure(context: Context) = enqueue(context, ExistingWorkPolicy.KEEP)

        private fun enqueue(context: Context, policy: ExistingWorkPolicy) {
            val request = OneTimeWorkRequestBuilder<JournalUploadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                // Not doubling: a phone that only syncs at home would wait hours once it's back there.
                .setBackoffCriteria(BackoffPolicy.LINEAR, 10, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("journal-upload", policy, request)
        }
    }
}
