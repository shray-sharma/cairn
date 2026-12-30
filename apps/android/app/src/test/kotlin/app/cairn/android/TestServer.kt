package app.cairn.android

import app.cairn.android.api.model.BasicsResponse
import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.CheckinNotesResponse
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.DevicesResponse
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.HistoryResponse
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.JournalListResponse
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.ServerStatus
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.settings.ExtraOnPc
import java.io.Closeable
import java.io.InputStream
import java.net.ServerSocket
import java.net.Socket
import java.time.LocalDate
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.serialization.KSerializer

/** Answers as it's told to, and writes down what it gets. With a [certificate] it's the PC's port on the home network. */
class TestServer(certificate: TestCertificate? = null) : Closeable {
    private val socket = certificate?.listen() ?: ServerSocket(0)
    val port get() = socket.localPort
    val address = "http://127.0.0.1:$port"

    /** Each request with its body, as in `PUT /api/note {"text":"Milk","base":""}`. */
    val got = CopyOnWriteArrayList<String>()

    /** The status and body for a request. */
    @Volatile
    var answer: (String) -> Pair<Int, String> = { 200 to "{}" }

    /** The one token it takes, or null for any. */
    @Volatile
    var token: String? = null

    init {
        thread(isDaemon = true) {
            while (!socket.isClosed) runCatching { socket.accept().use(::serve) }
        }
    }

    override fun close() = socket.close()

    private fun serve(connection: Socket) {
        val input = connection.getInputStream()
        val request = input.line().substringBeforeLast(' ')
        val headers = generateSequence { input.line() }.takeWhile { it.isNotEmpty() }
            .associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
        val body = String(ByteArray(headers["content-length"]?.toInt() ?: 0) { input.read().toByte() })
        val whole = "$request $body".trim()
        got += whole
        val known = token.let { it == null || headers["authorization"] == "Bearer $it" || request in OPEN }
        val (status, text) = if (known) answer(whole) else REMOVED
        connection.getOutputStream().apply {
            write("HTTP/1.1 $status -\r\nContent-Length: ${text.toByteArray().size}\r\nConnection: close\r\n\r\n$text".toByteArray())
            flush()
        }
    }

    private fun InputStream.line() = buildString {
        while (true) {
            val c = this@line.read()
            if (c == -1 || c == '\n'.code) break
            if (c != '\r'.code) append(c.toChar())
        }
    }

    companion object {
        private val OPEN = setOf("GET /healthz", "POST /api/pair")

        /** To a device that was removed. */
        val REMOVED = 401 to """{"error":"unauthorized","message":"-"}"""
    }
}

private fun <T> json(serializer: KSerializer<T>, value: T) = 200 to CairnJson.encodeToString(serializer, value)

fun journalJson(entries: List<JournalEntry>) = json(JournalListResponse.serializer(), JournalListResponse(entries))

fun notesJson(notes: List<CheckinNote>) = json(CheckinNotesResponse.serializer(), CheckinNotesResponse(notes))

/** A download as the server says it. */
fun json(extra: ExtraOnPc, id: ExtraId = ExtraId.VOICE) = extra.run {
    """{"id":"${id.value}","state":"${state!!.value}","size":$size,"done":$done,"disk":$disk,"ram":$ram,"problem":${problem?.let { "\"${it.value}\"" }}}"""
}

/** What the server says on this day to whatever the app asks for. */
fun Sample.answer(request: String): Pair<Int, String> = when {
    "/api/schedule" in request -> json(ScheduleResponse.serializer(), schedule)
    "/api/today" in request -> json(TodayResponse.serializer(), today)
    "/api/note" in request -> 200 to """{"text":"","updated_at":null}"""
    "/api/home-network" in request -> 200 to """{"urls":[],"certificate_sha256":""}"""
    "/api/alerts" in request -> 200 to """{"alerts":[]}"""
    "/api/calendar" in request -> json(CalendarStatus.serializer(), CalendarStatus(true, true, false, null, calendars))
    "/api/days?" in request -> {
        val (start, count) = Regex("start=(.*)&count=(.*)").find(request)!!.destructured
        val days = List(count.toInt()) { CalendarDay(LocalDate.parse(start).plusDays(it.toLong()).toString(), emptyList(), emptyList()) }
        json(DaysResponse.serializer(), DaysResponse(date, days))
    }
    "GET /api/journal" == request -> journalJson(SampleHistory.journal)
    "GET /api/checkins/notes" == request -> notesJson(SampleHistory.notes)
    "/api/history?" in request -> json(HistoryResponse.serializer(), HistoryResponse(date, SampleHistory.days(request.substringAfter("days=").toInt())))
    "GET /api/settings" == request -> json(Settings.serializer(), settings)
    "GET /api/basics" == request -> json(BasicsResponse.serializer(), BasicsResponse(schedule.basics))
    "GET /api/server" == request -> json(ServerInfo.serializer(), server.info)
    "GET /api/server/status" == request -> json(ServerStatus.serializer(), server.run { ServerStatus(homeNetwork, diskEncrypted, backups!!, leaves) })
    "GET /api/extras" == request -> 200 to """{"extras":[]}"""
    "GET /api/devices/me" == request -> json(Device.serializer(), devices.first())
    "GET /api/devices" == request -> json(DevicesResponse.serializer(), DevicesResponse(devices))
    else -> 200 to "{}"
}
