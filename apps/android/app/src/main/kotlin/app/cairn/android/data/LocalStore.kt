package app.cairn.android.data

import android.content.Context
import app.cairn.android.CairnJson
import app.cairn.android.read
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.settings.Downloads
import app.cairn.android.settings.ServerAnswer
import app.cairn.android.today.EventEdits
import java.io.File
import java.time.Instant
import java.time.LocalDate
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/** What this phone has done with a slot. Missing means nothing yet. */
@Serializable
enum class SlotPhase {
    /** Shown on this phone, not answered yet. */
    SHOWN,

    /**
     * Not shown here yet: another device has it, or the server couldn't be reached
     * ([SlotState.offline]). Claim again at [SlotState.retryAt].
     */
    HELD_ELSEWHERE,

    /** Answered or skipped here. */
    ANSWERED,

    /** Nothing more to do (answered elsewhere, expired, or not ours). */
    DONE,
}

@Serializable
data class SlotState(
    val phase: SlotPhase,
    val retryAt: Long? = null,
    /** Reused for follow-up updates to the same answer (the 2am check-in). */
    val answerId: String? = null,
    /**
     * The server couldn't be reached. While waiting: retrying soon. Once shown: shown without the
     * server's OK, so another device may have shown it too.
     */
    val offline: Boolean = false,
)

@Serializable
data class LocalState(
    /** Keyed by [slotKey]. */
    val slots: Map<String, SlotState> = emptyMap(),
    /** Alerts already notified, as `id|since`. */
    val notifiedAlerts: Set<String> = emptySet(),
    /** Basics ticked or unticked here and not yet confirmed by a sync: date -> basic id -> done. */
    val basicsOverrides: Map<String, Map<String, Boolean>> = emptyMap(),
    /** Changes to tasks and events that reached the server after the saved `GET /api/today` was fetched. */
    val sentOps: List<QueuedOp> = emptyList(),
    /** When a sync last reached the server (epoch ms), for the widgets' "Can't reach Cairn". */
    val lastReachedAt: Long? = null,
    /** Hide work, for the calendar and the Agenda widget. */
    @SerialName("hideBusy") val hideWork: Boolean = false,
    /** Goals are folded away on Today. */
    val goalsFolded: Boolean = false,
    /** Repeating is open on Today. It starts folded. */
    val repeatingOpen: Boolean = false,
    /** The logical date the backlog was folded away on. It's open again the next day. */
    val backlogFoldedOn: String? = null,
    /** Moods corrected and basics ticked here that the days fetched for History may not have. */
    val pastOps: List<QueuedOp> = emptyList(),
    /** History's Show work, apart from [hideWork]. */
    val showPastWork: Boolean = false,
    /** Just paired: what Android has to allow is on the screen until Done. */
    val settingUp: Boolean = false,
    /** The app's version that was put off, and when (epoch ms). */
    val laterVersion: Int? = null,
    val laterAt: Long = 0,
) {
    fun backlogFolded(day: LocalDate) = backlogFoldedOn == day.toString()

    /** Drops the ticked basics that were already in [sent], keeping any made or changed since. */
    fun withoutSent(sent: LocalState) = copy(
        basicsOverrides = basicsOverrides
            .mapValues { (date, ticks) -> ticks.filter { (id, done) -> sent.basicsOverrides[date]?.get(id) != done } }
            .filterValues { it.isNotEmpty() },
    )
}

fun slotKey(slot: String, logicalDate: String) = "$slot|$logicalDate"

/** A write waiting to reach the server. Replayed in order; every write is idempotent. */
@Serializable
data class QueuedOp(
    val id: String,
    /**
     * `answer`, `basic`, `capture` (a note added by hand), a change to a task: `new`, `task`
     * (ticked), `edit` (its fields), `pick` and `unpick` (one of [date]'s picks, or not), `keep`
     * and `skip` (this time of a repeating one, on [date]),
     * one to an event: `event` (new), `event-edit` and `event-delete`, or `mood` (a check-in's, corrected).
     */
    val kind: String,
    val basicId: String? = null,
    val taskId: String? = null,
    val captureId: String? = null,
    val checkinId: String? = null,
    /** The event as it is after this, or as it was when it was deleted. */
    val event: CalendarEvent? = null,
    /** The logical day whose picks, basics or moods change. */
    val date: String? = null,
    /** The request body, as JSON. */
    val body: String,
    /** When it was made here. */
    val at: String? = null,
)

/** The last days of History as they were at [at] (epoch ms), oldest first. */
@Serializable
data class KeptHistory(val at: Long, val days: List<HistoryDay>)

/** The journal as it was at [at] (epoch ms), newest first. */
@Serializable
data class KeptJournal(
    val at: Long,
    val entries: List<JournalEntry>,
    /** What was typed or said at check-ins, which a search finds too. Null until it has been fetched. */
    val notes: List<CheckinNote>? = null,
) {
    fun without(id: String) = copy(entries = entries.filter { it.id != id })

    /** With [entry] as it is now, in its place. */
    fun with(entry: JournalEntry) = copy(entries = (without(entry.id).entries + entry).sortedByDescending { Instant.parse(it.recordedAt) })

    /** With the check-in recording [id] as it is [now], or without it. One that was never saved to a check-in is all its note is. */
    fun withClip(id: String, now: AudioClip?) = copy(
        notes = notes?.mapNotNull { note ->
            if (note.clips.none { it.id == id }) return@mapNotNull note
            note.copy(clips = note.clips.mapNotNull { if (it.id == id) now else it }).takeIf { it.slot != null || it.clips.isNotEmpty() }
        },
    )
}

/** The scratch note as this phone has it, with what the server needs to keep another device's change too. */
@Serializable
data class LocalNote(
    val text: String = "",
    /** The server's text that [text] was typed over; the same text once it's saved there. */
    val base: String = "",
    /**
     * What was last sent, while it isn't known to have arrived. It's sent again as it was, before
     * anything typed since: otherwise a save whose answer got lost would look like another device's.
     */
    val trying: String? = null,
) {
    val unsent get() = text != base || trying != null

    /** Typed here, starting from [over]. */
    fun typed(to: String, over: String) = if (unsent) copy(text = to) else LocalNote(to, base = over)

    fun sending() = if (unsent && trying == null) copy(trying = text) else this

    /** The server has [trying], and its note now says [server]. */
    fun saved(server: String): LocalNote {
        val sent = trying ?: return this
        return if (text == sent) LocalNote(server, server) else LocalNote(text, base = sent)
    }
}

/**
 * Small JSON files in the app's private storage: the last schedule, local state, the note and the
 * offline queue. One lock for all of them keeps read-modify-write safe across receivers, workers and the UI.
 */
object LocalStore {
    private val lock = Mutex()

    /** Goes up with every change, so an open screen can read again: widgets and alarms write here too. */
    val version: StateFlow<Int> get() = changes
    private val changes = MutableStateFlow(0)

    private fun file(context: Context, name: String) = File(context.filesDir, name)

    private fun <T> read(context: Context, name: String, serializer: KSerializer<T>): T? {
        val f = file(context, name)
        if (!f.exists()) return null
        val text = f.readText()
        return runCatching { CairnJson.decodeFromString(serializer, text) }
            // Written before an update, maybe with changes that aren't sent yet.
            .recoverCatching { CairnJson.read(serializer, marked(CairnJson.parseToJsonElement(text))) }
            .getOrNull()
    }

    /** Events and calendars from before they said whether they're for work (M17): the busy-only ones were. */
    private fun marked(json: JsonElement): JsonElement = when (json) {
        is JsonArray -> JsonArray(json.map(::marked))
        is JsonObject -> {
            val busy = json["busy_only"]
            JsonObject((if (busy == null) emptyMap() else mapOf("work" to busy)) + json.mapValues { marked(it.value) })
        }
        else -> json
    }

    private fun <T> write(context: Context, name: String, serializer: KSerializer<T>, value: T) {
        val f = file(context, name)
        val tmp = File(f.parentFile, "$name.tmp")
        tmp.writeText(CairnJson.encodeToString(serializer, value))
        if (!tmp.renameTo(f)) {
            f.delete()
            tmp.renameTo(f)
        }
        changes.update { it + 1 }
    }

    suspend fun schedule(context: Context): ScheduleResponse? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "schedule.json", ScheduleResponse.serializer()) }
    }

    suspend fun saveSchedule(context: Context, value: ScheduleResponse) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "schedule.json", ScheduleResponse.serializer(), value) }
    }

    /** The last `GET /api/today`, for the widgets. */
    suspend fun today(context: Context): TodayResponse? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "today.json", TodayResponse.serializer()) }
    }

    suspend fun saveToday(context: Context, value: TodayResponse) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "today.json", TodayResponse.serializer(), value) }
    }

    /** The last `GET /api/days`, for the calendar and the Agenda widget: this month and the next two. */
    suspend fun days(context: Context): DaysResponse? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "days.json", DaysResponse.serializer()) }
    }

    suspend fun saveDays(context: Context, value: DaysResponse) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "days.json", DaysResponse.serializer(), value) }
    }

    /** The last `GET /api/calendar`: the calendars' names, and which ones take new events. */
    suspend fun calendars(context: Context): CalendarStatus? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "calendars.json", CalendarStatus.serializer()) }
    }

    suspend fun saveCalendars(context: Context, value: CalendarStatus) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "calendars.json", CalendarStatus.serializer(), value) }
    }

    /** What can be downloaded onto the server's PC, and how far it is. */
    suspend fun downloads(context: Context): Downloads? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "downloads.json", Downloads.serializer()) }
    }

    suspend fun saveDownloads(context: Context, value: Downloads) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "downloads.json", Downloads.serializer(), value) }
    }

    suspend fun settings(context: Context): Settings? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "settings.json", Settings.serializer()) }
    }

    suspend fun saveSettings(context: Context, value: Settings) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "settings.json", Settings.serializer(), value) }
    }

    /** Every basic, the ones that are off too. The schedule has the others. */
    suspend fun basics(context: Context): List<Basic>? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "basics.json", basicsSerializer) }
    }

    suspend fun saveBasics(context: Context, value: List<Basic>) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "basics.json", basicsSerializer, value) }
    }

    suspend fun devices(context: Context): List<Device>? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "devices.json", devicesSerializer) }
    }

    suspend fun saveDevices(context: Context, value: List<Device>) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "devices.json", devicesSerializer, value) }
    }

    suspend fun server(context: Context): ServerAnswer? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "server.json", ServerAnswer.serializer()) }
    }

    suspend fun saveServer(context: Context, value: ServerAnswer) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "server.json", ServerAnswer.serializer(), value) }
    }

    /** The last `GET /api/server`. Null before the first, and for an older server: that one has everything. */
    suspend fun serverInfo(context: Context): ServerInfo? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "server-info.json", ServerInfo.serializer()) }
    }

    suspend fun saveServerInfo(context: Context, value: ServerInfo?) = withContext(Dispatchers.IO) {
        lock.withLock {
            when {
                value != null -> write(context, "server-info.json", ServerInfo.serializer(), value)
                file(context, "server-info.json").delete() -> changes.update { it + 1 }
            }
        }
    }

    suspend fun history(context: Context): KeptHistory? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "history.json", KeptHistory.serializer()) }
    }

    suspend fun saveHistory(context: Context, value: KeptHistory) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "history.json", KeptHistory.serializer(), value) }
    }

    /** Null where there's nothing yet. */
    suspend fun updateHistory(context: Context, change: (KeptHistory?) -> KeptHistory?) = withContext(Dispatchers.IO) {
        lock.withLock { change(read(context, "history.json", KeptHistory.serializer()))?.let { write(context, "history.json", KeptHistory.serializer(), it) } }
    }

    suspend fun journal(context: Context): KeptJournal? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "journal.json", KeptJournal.serializer()) }
    }

    /** Null where there's nothing yet. */
    suspend fun updateJournal(context: Context, change: (KeptJournal?) -> KeptJournal?) = withContext(Dispatchers.IO) {
        lock.withLock { change(read(context, "journal.json", KeptJournal.serializer()))?.let { write(context, "journal.json", KeptJournal.serializer(), it) } }
    }

    suspend fun state(context: Context): LocalState = withContext(Dispatchers.IO) {
        lock.withLock { read(context, "state.json", LocalState.serializer()) ?: LocalState() }
    }

    suspend fun updateState(context: Context, change: (LocalState) -> LocalState): LocalState =
        withContext(Dispatchers.IO) {
            lock.withLock {
                val next = change(read(context, "state.json", LocalState.serializer()) ?: LocalState())
                write(context, "state.json", LocalState.serializer(), next)
                next
            }
        }

    suspend fun note(context: Context): LocalNote = withContext(Dispatchers.IO) { lock.withLock { readNote(context) } }

    suspend fun updateNote(context: Context, change: (LocalNote) -> LocalNote): LocalNote = withContext(Dispatchers.IO) {
        lock.withLock {
            val before = readNote(context)
            change(before).also { if (it != before) write(context, "note.json", LocalNote.serializer(), it) }
        }
    }

    /** The journal entry that's being typed, until it's saved or discarded. */
    suspend fun journalDraft(context: Context): String? = withContext(Dispatchers.IO) {
        lock.withLock { read(context, DRAFT, String.serializer()) }
    }

    suspend fun hasJournalDraft(context: Context): Boolean = withContext(Dispatchers.IO) {
        lock.withLock { file(context, DRAFT).exists() }
    }

    /** Null when there's none any more. */
    suspend fun saveJournalDraft(context: Context, text: String?) = withContext(Dispatchers.IO) {
        lock.withLock {
            when {
                text != null -> write(context, DRAFT, String.serializer(), text)
                file(context, DRAFT).delete() -> changes.update { it + 1 }
            }
        }
    }

    suspend fun queue(context: Context): List<QueuedOp> = withContext(Dispatchers.IO) {
        lock.withLock { readQueue(context) }
    }

    suspend fun enqueue(context: Context, ops: List<QueuedOp>) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "queue.json", queueSerializer, EventEdits.queued(readQueue(context), ops)) }
    }

    suspend fun enqueue(context: Context, op: QueuedOp) = enqueue(context, listOf(op))

    /** The server has [op]. A task's or event's change still shows from here until today is fetched again. */
    suspend fun sent(context: Context, op: QueuedOp) {
        if (op.taskId != null || op.event != null) updateState(context) { it.copy(sentOps = it.sentOps + op) }
        removeFromQueue(context, op.id)
    }

    suspend fun removeFromQueue(context: Context, id: String) = withContext(Dispatchers.IO) {
        lock.withLock { write(context, "queue.json", queueSerializer, readQueue(context).filter { it.id != id }) }
    }

    /** Whether something was changed here that the server doesn't have. */
    suspend fun anyUnsent(context: Context): Boolean = withContext(Dispatchers.IO) {
        lock.withLock { readQueue(context).isNotEmpty() || readNote(context).unsent }
    }

    /** Forgets what the server said, and with [unsent] also what it doesn't have yet. */
    suspend fun clear(context: Context, unsent: Boolean) = withContext(Dispatchers.IO) {
        lock.withLock {
            val stays = if (unsent) emptyList() else listOfNotNull("queue.json", DRAFT, "note.json".takeIf { readNote(context).unsent })
            for (name in files - stays) file(context, name).delete()
            changes.update { it + 1 }
        }
    }

    private fun readNote(context: Context) = read(context, "note.json", LocalNote.serializer()) ?: LocalNote()

    private const val DRAFT = "journal-draft.json"

    private val files = listOf(
        "schedule.json", "today.json", "days.json", "calendars.json", "downloads.json", "settings.json", "basics.json", "devices.json", "server.json",
        "server-info.json", "history.json", "journal.json", "state.json", "note.json", "queue.json", DRAFT,
    )

    private val basicsSerializer = ListSerializer(Basic.serializer())
    private val devicesSerializer = ListSerializer(Device.serializer())
    private val queueSerializer = ListSerializer(QueuedOp.serializer())

    private fun readQueue(context: Context) = read(context, "queue.json", queueSerializer) ?: emptyList()
}
