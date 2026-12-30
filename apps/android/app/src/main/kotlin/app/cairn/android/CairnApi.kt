package app.cairn.android

import android.net.Uri
import app.cairn.android.api.model.AlertsResponse
import app.cairn.android.api.model.AnswerRequest
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.api.model.BasicInput
import app.cairn.android.api.model.BasicOrder
import app.cairn.android.api.model.BasicsResponse
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.BasicLogRequest
import app.cairn.android.api.model.BreakOutcome
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.api.model.CaptureStatus
import app.cairn.android.api.model.CheckinMoodInput
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.CheckinNotesResponse
import app.cairn.android.api.model.CheckinStatus
import app.cairn.android.api.model.ClaimRequest
import app.cairn.android.api.model.ClaimResponse
import app.cairn.android.api.model.ConfirmCaptureRequest
import app.cairn.android.api.model.DateConfidence
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.DeviceKind
import app.cairn.android.api.model.DevicesResponse
import app.cairn.android.api.model.ErrorResponse
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.HealthResponse
import app.cairn.android.api.model.HistoryResponse
import app.cairn.android.api.model.HomeNetworkResponse
import app.cairn.android.api.model.ImportSource
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.NewEventInput
import app.cairn.android.api.model.Note
import app.cairn.android.api.model.NoteInput
import app.cairn.android.api.model.PairRequest
import app.cairn.android.api.model.PairResponse
import app.cairn.android.api.model.PairingCode
import app.cairn.android.api.model.PhoneScreenTimeDay
import app.cairn.android.api.model.PickInput
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.api.model.RepeatUnit
import app.cairn.android.api.model.SkipRequest
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskSource
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.api.model.TaskStatusInput
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.api.model.VoiceRequest
import app.cairn.android.api.model.VoiceResponse
import app.cairn.android.api.model.WorthIt
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.AudioUpdate
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.JournalListResponse
import app.cairn.android.api.model.JournalChanges
import app.cairn.android.api.model.JournalTyped
import app.cairn.android.api.model.JournalUpload
import app.cairn.android.settings.Downloads
import app.cairn.android.settings.ExtraOnPc
import app.cairn.android.settings.ServerAnswer
import app.cairn.android.settings.downloads
import app.cairn.android.settings.extraOnPc
import app.cairn.android.settings.serverFacts
import java.io.File
import java.io.IOException
import java.time.LocalDate
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.modules.SerializersModule
import kotlinx.serialization.serializer
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response

/** The app's JSON config. The generator marks fields that reference enums as @Contextual: each is listed here. */
val CairnJson = Json {
    ignoreUnknownKeys = true
    serializersModule = SerializersModule {
        contextual(BreakOutcome::class, BreakOutcome.serializer())
        contextual(CaptureItemType::class, CaptureItemType.serializer())
        contextual(CaptureStatus::class, CaptureStatus.serializer())
        contextual(CheckinStatus::class, CheckinStatus.serializer())
        contextual(DateConfidence::class, DateConfidence.serializer())
        contextual(DeviceKind::class, DeviceKind.serializer())
        contextual(ExtraId::class, ExtraId.serializer())
        contextual(ImportSource::class, ImportSource.serializer())
        contextual(LateNightAnswer::class, LateNightAnswer.serializer())
        contextual(RepeatUnit::class, RepeatUnit.serializer())
        contextual(Slot::class, Slot.serializer())
        contextual(TaskSource::class, TaskSource.serializer())
        contextual(TaskStatus::class, TaskStatus.serializer())
        contextual(WorthIt::class, WorthIt.serializer())
    }
}

/** A `GET /api/today` body, minus `next` (see [CairnApi.today]). */
fun decodeToday(raw: kotlinx.serialization.json.JsonObject): TodayResponse =
    CairnJson.read(
        TodayResponse.serializer(),
        kotlinx.serialization.json.JsonObject(raw + ("next" to kotlinx.serialization.json.JsonNull)),
    )

/** A request failed. [status] is 0 when the server couldn't be reached at all. */
class ApiException(val status: Int, val code: String, message: String) : Exception(message) {
    /** Worth retrying later: no connection or a server error. */
    val isTransient: Boolean get() = status == 0 || status >= 500

    /** This phone was removed. Only Cairn itself says so, not a sign-in page in between. */
    val isRemoved: Boolean get() = status == 401 && code == "unauthorized"
}

/**
 * The small hand-written HTTP layer. Payload types come from the generated models
 * (packages/shared/openapi.json), so only paths and methods live here.
 */
class CairnApi(
    private val client: OkHttpClient = sharedClient,
) {
    private val jsonType = "application/json".toMediaType()

    suspend fun health(serverUrl: String): HealthResponse =
        send(Request.Builder().url("$serverUrl/healthz").build())

    suspend fun pair(serverUrl: String, body: PairRequest): PairResponse =
        send(post("$serverUrl/api/pair", CairnJson.encodeToString(PairRequest.serializer(), body)))

    /** Pairs with the PC that a link names, over the home network. Nothing but that certificate will do. */
    suspend fun connect(link: ConnectLink, name: String): Pairing {
        val home = HomeNetwork(setOf(link.url), link.certificate)
        val (way, place) = HomeRoute.reach(home, client) ?: throw ApiException(0, "unreachable", "Can't reach the PC")
        val body = PairRequest(code = link.code, name = name, kind = DeviceKind.PHONE)
        val answer: PairResponse = send(post("${way.url}/api/pair", CairnJson.encodeToString(PairRequest.serializer(), body)), HomeRoute.client(link.certificate, way, client))
        return Pairing(serverUrl = null, answer.deviceId, answer.token, home.copy(place = place))
    }

    suspend fun me(p: Pairing): Device = send(authed(p, "/api/devices/me").build())

    /** The devices that can connect, newest first. */
    suspend fun devices(p: Pairing): List<Device> = send<DevicesResponse>(authed(p, "/api/devices").build()).devices

    /** Signs a device out: this one, or another. */
    suspend fun deleteDevice(p: Pairing, id: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/devices/$id").delete().build())
    }

    /** What the server is, and what it does with the data. One from before this has no such routes. */
    suspend fun server(p: Pairing): ServerAnswer = try {
        ServerAnswer(serverInfo(p)?.let { serverFacts(it, send(authed(p, "/api/server/status").build())) })
    } catch (e: ApiException) {
        if (e.status != 404) throw e
        ServerAnswer(null)
    }

    /** What the server is and has set up. Null for one from before it could be asked. */
    suspend fun serverInfo(p: Pairing): ServerInfo? = try {
        send(authed(p, "/api/server").build())
    } catch (e: ApiException) {
        if (e.status != 404) throw e
        null
    }

    /** What can be downloaded onto the server's PC. One from before that has no such route. */
    suspend fun downloads(p: Pairing): Downloads = try {
        downloads(send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/extras").build()))
    } catch (e: ApiException) {
        if (e.status != 404) throw e
        Downloads()
    }

    /** Starts downloading one of them, or goes on with it. Safe to repeat. */
    suspend fun downloadExtra(p: Pairing, id: ExtraId): ExtraOnPc =
        extraOnPc(send(authed(p, "/api/extras/${id.value}/download").post("".toRequestBody()).build()))

    /** Stops its download, or turns it off. What was downloaded is deleted, and nothing else. */
    suspend fun removeExtra(p: Pairing, id: ExtraId): ExtraOnPc = extraOnPc(send(authed(p, "/api/extras/${id.value}").delete().build()))

    /** A code that connects another device. */
    suspend fun pairingCode(p: Pairing): PairingCode = send(authed(p, "/api/pairing-codes").post("".toRequestBody()).build())

    suspend fun homeNetwork(p: Pairing): HomeNetworkResponse = send(authed(p, "/api/home-network").build())

    suspend fun schedule(p: Pairing): ScheduleResponse = send(authed(p, "/api/schedule").build())

    suspend fun alerts(p: Pairing): AlertsResponse = send(authed(p, "/api/alerts").build())

    suspend fun claim(p: Pairing, body: ClaimRequest): ClaimResponse =
        send(authed(p, "/api/checkins/claim").post(json(ClaimRequest.serializer(), body)).build())

    suspend fun answer(p: Pairing, body: AnswerRequest) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/checkins/answer").post(json(AnswerRequest.serializer(), body)).build())
    }

    suspend fun logBasic(p: Pairing, basicId: String, body: BasicLogRequest) {
        send<kotlinx.serialization.json.JsonObject>(
            authed(p, "/api/basics/$basicId/log").put(json(BasicLogRequest.serializer(), body)).build(),
        )
    }

    /** The phone's screen time for a logical day so far. Totals only grow, so it's safe to resend. */
    suspend fun putPhoneScreenTime(p: Pairing, date: String, body: PhoneScreenTimeDay) {
        send<kotlinx.serialization.json.JsonObject>(
            authed(p, "/api/screen-time/$date/phone").put(json(PhoneScreenTimeDay.serializer(), body)).build(),
        )
    }

    /**
     * Today's events, picks and backlog. `next` is dropped before decoding: the generator turns
     * NextAction's two variants into one class that needs both, and the phone doesn't use it.
     */
    suspend fun today(p: Pairing): TodayResponse =
        decodeToday(send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/today").build()))

    /** [count] days from [start], 42 at most. */
    suspend fun days(p: Pairing, start: LocalDate, count: Int): DaysResponse =
        send(authed(p, "/api/days?start=$start&count=$count").build())

    /** Every day as it was recorded, oldest first: the last [count], today included, or all of them. */
    suspend fun history(p: Pairing, count: Int?): HistoryResponse =
        send(authed(p, "/api/history?days=${count ?: "all"}").build(), if (count == null) slowClient else client)

    /** Corrects an answered check-in's mood. Safe to replay. */
    suspend fun correctMood(p: Pairing, checkinId: String, body: CheckinMoodInput) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/checkins/$checkinId/mood").put(json(CheckinMoodInput.serializer(), body)).build())
    }

    /** Ticks or unticks a task. Only its status changes. Safe to replay. */
    suspend fun putTaskStatus(p: Pairing, id: String, body: TaskStatusInput) {
        send<kotlinx.serialization.json.JsonObject>(
            authed(p, "/api/tasks/$id/status").put(json(TaskStatusInput.serializer(), body)).build(),
        )
    }

    /** Creates a task under the id it got here. Safe to replay. */
    suspend fun putTask(p: Pairing, id: String, body: TaskInput) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/tasks/$id").put(json(TaskInput.serializer(), body)).build())
    }

    /** Changes some of a task's fields. [changes] is a `TaskChanges` body, with only those fields in it. */
    suspend fun changeTask(p: Pairing, id: String, changes: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/tasks/$id").patch(changes.toRequestBody(jsonType)).build())
    }

    /** Skip this time: an open repeating task moves to its next day. Safe to replay. */
    suspend fun skipTask(p: Pairing, id: String, body: SkipRequest) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/tasks/$id/skip").post(json(SkipRequest.serializer(), body)).build())
    }

    /** Makes a task one of a day's picks, or moves it among them. */
    suspend fun putPick(p: Pairing, date: String, id: String, body: PickInput) {
        send<kotlinx.serialization.json.JsonObject>(
            authed(p, "/api/days/$date/picks/$id").put(json(PickInput.serializer(), body)).build(),
        )
    }

    /** Sends a pick back to the backlog. */
    suspend fun deletePick(p: Pairing, date: String, id: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/days/$date/picks/$id").delete().build())
    }

    /** Keeps a task that keeps rolling over: its count starts again. */
    suspend fun keepTask(p: Pairing, id: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/tasks/$id/keep").post("".toRequestBody()).build())
    }

    suspend fun calendars(p: Pairing): CalendarStatus = send(authed(p, "/api/calendar").build())

    /** Changes whether a calendar shows, or is for work. */
    suspend fun changeCalendar(p: Pairing, id: String, changes: CalendarChanges): CalendarStatus =
        send(authed(p, "/api/calendar/calendars/${Uri.encode(id)}").patch(json(CalendarChanges.serializer(), changes)).build())

    suspend fun settings(p: Pairing): Settings = send(authed(p, "/api/settings").build())

    /** Changes the settings in [changes], and no others. */
    suspend fun changeSettings(p: Pairing, changes: SettingsChanges): Settings =
        send(authed(p, "/api/settings").patch(json(SettingsChanges.serializer(), changes)).build())

    /** Every basic, the ones that are off too. */
    suspend fun basics(p: Pairing): List<Basic> = send<BasicsResponse>(authed(p, "/api/basics").build()).basics

    suspend fun putBasic(p: Pairing, id: String, body: BasicInput): Basic =
        send(authed(p, "/api/basics/$id").put(json(BasicInput.serializer(), body)).build())

    suspend fun changeBasic(p: Pairing, id: String, changes: BasicChanges): Basic =
        send(authed(p, "/api/basics/$id").patch(json(BasicChanges.serializer(), changes)).build())

    suspend fun orderBasics(p: Pairing, ids: List<String>): List<Basic> =
        send<BasicsResponse>(authed(p, "/api/basics/order").put(json(BasicOrder.serializer(), BasicOrder(ids))).build()).basics

    /** Adds an event. Safe to replay. */
    suspend fun addEvent(p: Pairing, body: NewEventInput) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/events").post(json(NewEventInput.serializer(), body)).build())
    }

    /** Changes some of an event's fields. [changes] is an `EventChanges` body, with only those fields in it. */
    suspend fun changeEvent(p: Pairing, calendarId: String, id: String, changes: String) {
        send<kotlinx.serialization.json.JsonObject>(event(p, calendarId, id).patch(changes.toRequestBody(jsonType)).build())
    }

    suspend fun deleteEvent(p: Pairing, calendarId: String, id: String) {
        send<kotlinx.serialization.json.JsonObject>(event(p, calendarId, id).delete().build())
    }

    private fun event(p: Pairing, calendarId: String, id: String) = authed(p, "/api/events/${Uri.encode(calendarId)}/${Uri.encode(id)}")

    /** Saves items made by hand under a new capture id, with no parse. Safe to replay. */
    suspend fun confirmCapture(p: Pairing, id: String, body: ConfirmCaptureRequest) {
        send<kotlinx.serialization.json.JsonObject>(
            authed(p, "/api/captures/$id/confirm").post(json(ConfirmCaptureRequest.serializer(), body)).build(),
        )
    }

    suspend fun note(p: Pairing): Note = send(authed(p, "/api/note").build())

    /** Saves the scratch note. The answer also has what another device changed meanwhile. */
    suspend fun putNote(p: Pairing, body: NoteInput): Note =
        send(authed(p, "/api/note").put(json(NoteInput.serializer(), body)).build())

    /** Transcribes a clip on the server. That can take a while, so this waits longer. */
    suspend fun voice(p: Pairing, body: VoiceRequest): VoiceResponse =
        send(authed(p, "/api/voice").post(json(VoiceRequest.serializer(), body)).build(), slowClient)

    /** Saves a journal entry (up to 30 minutes of audio). The server answers before transcribing. */
    suspend fun uploadJournal(p: Pairing, body: JournalUpload): JournalEntry =
        send(authed(p, "/api/journal").post(json(JournalUpload.serializer(), body)).build(), slowClient)

    /** Saves an entry that was typed. A server from before there were any answers 404. */
    suspend fun writeJournal(p: Pairing, body: JournalTyped): JournalEntry =
        send(authed(p, "/api/journal/typed").post(json(JournalTyped.serializer(), body)).build())

    /** Every journal entry, newest first. */
    suspend fun journal(p: Pairing): List<JournalEntry> = send<JournalListResponse>(authed(p, "/api/journal").build()).propertyEntries

    /** What was typed or said at check-ins, newest first. A server from before it could be asked answers 404. */
    suspend fun checkinNotes(p: Pairing): List<CheckinNote> = send<CheckinNotesResponse>(authed(p, "/api/checkins/notes").build()).notes

    suspend fun correctJournal(p: Pairing, id: String, body: JournalChanges): JournalEntry =
        send(authed(p, "/api/journal/$id").patch(json(JournalChanges.serializer(), body)).build())

    suspend fun retranscribeJournal(p: Pairing, id: String): JournalEntry =
        send(authed(p, "/api/journal/$id/retranscribe").post("".toRequestBody()).build())

    /** Deletes an entry and its recording. */
    suspend fun deleteJournal(p: Pairing, id: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/journal/$id").delete().build())
    }

    /** Fetches a recording into [file], in Ogg: Android's player can't skip through a browser's WebM. */
    suspend fun audio(p: Pairing, id: String, file: File) {
        ask(authed(p, "/api/audio/$id?format=ogg").build(), slowClient) { answer ->
            file.outputStream().use { answer.body.byteStream().copyTo(it) }
        }
    }

    suspend fun keepAudio(p: Pairing, id: String, keep: Boolean): AudioClip =
        send(authed(p, "/api/audio/$id").patch(json(AudioUpdate.serializer(), AudioUpdate(keep = keep))).build())

    suspend fun deleteAudio(p: Pairing, id: String) {
        send<kotlinx.serialization.json.JsonObject>(authed(p, "/api/audio/$id").delete().build())
    }

    /** Fetches the server's Android app into [file]. [onPart]: how much of its [size] is here, in percent. */
    suspend fun phoneApp(p: Pairing, file: File, size: Int, onPart: (Int) -> Unit) {
        ask(authed(p, "/api/phone-app").build(), downloadClient) { answer ->
            file.outputStream().use { to ->
                val from = answer.body.byteStream()
                val part = ByteArray(64 * 1024)
                var got = 0L
                while (true) {
                    val n = from.read(part)
                    if (n == -1) break
                    got += n
                    if (got > size) throw IOException("Longer than it should be")
                    to.write(part, 0, n)
                    onPart((got * 100 / size).toInt())
                }
                if (got != size.toLong()) throw IOException("$got bytes of $size")
            }
        }
    }

    private fun <T> json(serializer: kotlinx.serialization.KSerializer<T>, body: T) =
        CairnJson.encodeToString(serializer, body).toRequestBody(jsonType)

    private fun post(url: String, body: String) =
        Request.Builder().url(url).post(body.toRequestBody(jsonType)).build()

    /** To its home address if it has no other. [fetch] sends it there only at home. */
    private fun authed(p: Pairing, path: String) =
        Request.Builder().url(p.address + path).tag(Pairing::class.java, p).header("Authorization", "Bearer ${p.token}")

    private suspend inline fun <reified T> send(request: Request, via: OkHttpClient = client): T =
        ask(request, via) { CairnJson.read(serializer<T>(), it.body.string()) }

    /** [read] takes what it needs from the answer, unless that's an error. */
    private suspend fun <T> ask(request: Request, via: OkHttpClient, read: (Response) -> T): T = withContext(Dispatchers.IO) {
        try {
            fetch(request, via) { answer ->
                if (!answer.isSuccessful) {
                    val text = answer.body.string()
                    val error = runCatching { CairnJson.decodeFromString<ErrorResponse>(text) }.getOrNull()
                    throw ApiException(answer.code, error?.error ?: "unknown", error?.message ?: "HTTP ${answer.code}")
                }
                read(answer)
            }
        } catch (e: IOException) {
            throw ApiException(0, "unreachable", e.message ?: "Can't reach the server")
        }
    }

    /**
     * Over the home network if the server is on this Wi-Fi, else at its paired address. A request
     * that fails at home goes to the paired address instead. Repeating one is always safe: the
     * offline queue does it too. A phone that only has the home network sends nothing anywhere else.
     */
    private suspend fun <T> fetch(request: Request, via: OkHttpClient, read: (Response) -> T): T {
        val server = request.tag(Pairing::class.java)
        val way = server?.home?.let { HomeRoute.find(server, client) }
        if (way != null) {
            val base = way.url.toHttpUrl()
            val here = request.url.newBuilder().scheme(base.scheme).host(base.host).port(base.port).build()
            try {
                return HomeRoute.client(server.home.certificate, way, via).newCall(request.newBuilder().url(here).build()).execute().use(read)
            } catch (e: IOException) {
                HomeRoute.lost(way.url)
                if (server.homeOnly) throw e
            }
        }
        if (server?.homeOnly == true) throw IOException("Not at home")
        return via.newCall(request).execute().use(read)
    }

    companion object {
        private val sharedClient: OkHttpClient =
            OkHttpClient.Builder().callTimeout(15, TimeUnit.SECONDS).build()
        private val slowClient: OkHttpClient =
            sharedClient.newBuilder().callTimeout(120, TimeUnit.SECONDS).build()

        /** For the app itself, which is large. It gives up once nothing arrives any more. */
        private val downloadClient: OkHttpClient =
            sharedClient.newBuilder().callTimeout(30, TimeUnit.MINUTES).readTimeout(30, TimeUnit.SECONDS).build()
    }
}
