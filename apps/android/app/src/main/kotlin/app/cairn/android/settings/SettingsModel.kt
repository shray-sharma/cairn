package app.cairn.android.settings

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.ApiException
import app.cairn.android.CairnApi
import app.cairn.android.Pairing
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.api.model.BasicInput
import app.cairn.android.api.model.CalendarChanges
import app.cairn.android.api.model.CalendarStatus
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.ExtraDownload
import app.cairn.android.api.model.ExtraId
import app.cairn.android.api.model.PairingCode
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.data.LocalStore
import app.cairn.android.journal.gone
import java.time.Instant
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerializationException

/** The pages behind the gear (SPEC 4.13). */
enum class SettingsPage(val title: String) {
    LIST("Settings"),
    DAY("Day and check-ins"),
    TIME_ZONE("Time zone"),
    REASONS("Late-night reasons"),
    BASICS("Basics"),
    CALENDAR("Calendar"),
    JOURNAL("Journal"),
    PHONE("This phone"),
    DEVICES("Devices"),
    SERVER("Server"),
    LEAVES("What leaves your server"),
    DETAILS("Details"),
    ;

    /** Where Back goes: null out of Settings. */
    val up: SettingsPage?
        get() = when (this) {
            LIST -> null
            TIME_ZONE, REASONS -> DAY
            LEAVES, DETAILS -> SERVER
            else -> LIST
        }
}

/** The settings every device shares, as this phone knows them. Null: not on this phone yet. */
data class SettingsView(
    val day: Settings?,
    val basics: List<Basic>?,
    val calendars: CalendarStatus?,
    /** The ones that can connect, this phone among them. */
    val devices: List<Device>? = null,
    /** What connects another one, until it's used or its time is up. */
    val code: PairingCode? = null,
    val server: ServerAnswer? = null,
    /** What the server's PC can download. */
    val downloads: Downloads? = null,
    /** The time zones to choose from. */
    val zones: List<Zone>? = null,
    /** The server couldn't be asked for them. */
    val failed: Boolean = false,
    /** The last change, if it wasn't saved, until that has been shown. */
    val problem: NotSaved? = null,
)

/** Each one is its own, though it says the same. [open]: the page to do something about it. */
class NotSaved(val text: String, val open: SettingsPage? = null)

/** A code for a new device, and the devices there were [before] it. */
private class NewDevice(val code: PairingCode, val before: Set<String>) {
    /** The new one is among them. */
    fun isIn(devices: List<Device>?) = devices.orEmpty().any { it.id !in before }
}

/** How often to look whether the new device is there yet. */
private const val LOOK_EVERY_MS = 5000L

/** How often to ask how far a download is. */
private const val DOWNLOADING_EVERY_MS = 1500L

/** The same while it waits for a connection. */
private const val OFFLINE_EVERY_MS = 5000L

/**
 * The settings every device shares. They're kept on the phone to look at, but changing one needs the
 * server: a change made here offline could undo a later one from the PC.
 */
class SettingsModel(
    app: Context,
    private val scope: CoroutineScope,
    private val api: CairnApi,
    private val pairing: () -> Pairing,
    /** Whether voice is on, each time the server says how its download is. */
    private val onVoice: (Boolean) -> Unit,
    /** Something was changed: the rest of the app shows it too. */
    onChanged: () -> Unit,
) {
    private var problem: NotSaved? by mutableStateOf(null)
    private var zones: List<Zone>? by mutableStateOf(null)
    private var adding: NewDevice? by mutableStateOf(null)
    private var watching: Job? = null

    /** After a change: the rest of the app hears of it, or [otherwise] says that it wasn't made. */
    private val onAnswer = { otherwise: String -> { e: Exception? -> if (e == null) onChanged() else failed(e, otherwise) } }
    private val day = Saved(scope, { api.settings(pairing()) }, { LocalStore.settings(app) }, { LocalStore.saveSettings(app, it) }, onAnswer("Couldn't save"))
    private val basics = Saved(scope, { api.basics(pairing()) }, { LocalStore.basics(app) }, { LocalStore.saveBasics(app, it) }, onAnswer("Couldn't save"))
    private val calendars = Saved(scope, { api.calendars(pairing()) }, { LocalStore.calendars(app) }, { LocalStore.saveCalendars(app, it) }, onAnswer("Couldn't save"))
    private val downloads = Saved(scope, { api.downloads(pairing()).also(::heard) }, { LocalStore.downloads(app) }, { LocalStore.saveDownloads(app, it) }) { e -> if (e != null) failed(e, "Couldn't change it") }
    private val devices = Saved(scope, { api.devices(pairing()) }, { LocalStore.devices(app) }, { LocalStore.saveDevices(app, it) }, onAnswer("Couldn't remove it"))
    private val server = Saved(scope, { api.server(pairing()) }, { LocalStore.server(app) }, { LocalStore.saveServer(app, it) }, onAnswer("Couldn't save"))
    private val all = listOf(day, basics, calendars, downloads, devices, server)

    val view get() = SettingsView(
        day.value,
        basics.value,
        calendars.value,
        devices.value,
        adding?.takeUnless { it.isIn(devices.value) }?.code,
        server.value,
        downloads.value,
        zones,
        failed = all.any { it.failed },
        problem,
    )

    private fun failed(e: Exception, otherwise: String) {
        problem = NotSaved(if ((e as? ApiException)?.status == 0) "Can't reach Cairn" else otherwise)
    }

    fun load() {
        all.forEach { it.load() }
        if (zones == null) scope.launch { zones = withContext(Dispatchers.Default) { TimeZones.all(Instant.now()) } }
    }

    fun forget() {
        stopAdding()
        all.forEach { it.forget() }
        problem = null
    }

    fun problemShown() {
        problem = null
    }

    fun change(changes: SettingsChanges) = day.change({ it.with(changes) }) {
        val saved = api.changeSettings(pairing(), changes)
        ({ saved })
    }

    fun addBasic(label: String) {
        val id = UUID.randomUUID().toString()
        val input = BasicInput(label, active = true, sort = (basics.value.orEmpty().maxOfOrNull { it.sort } ?: -1) + 1)
        basics.change({ it.with(Basic(input.label, input.active, input.sort, id)) }) {
            val saved = api.putBasic(pairing(), id, input)
            ({ it.with(saved) })
        }
    }

    fun changeBasic(id: String, changes: BasicChanges) = basics.change({ list -> list.firstOrNull { it.id == id }?.let { list.with(it.with(changes)) } ?: list }) {
        val saved = api.changeBasic(pairing(), id, changes)
        ({ it.with(saved) })
    }

    fun orderBasics(ids: List<String>) = basics.change({ it.inOrder(ids) }) {
        val saved = api.orderBasics(pairing(), ids)
        ({ saved })
    }

    fun changeCalendar(id: String, changes: CalendarChanges) = calendars.change({ it.with(id, changes) }) {
        val saved = api.changeCalendar(pairing(), id, changes)
        ({ saved })
    }

    private fun heard(now: Downloads) {
        now.voice?.state?.let { onVoice(it == ExtraDownload.State.ON) }
    }

    private fun changeExtra(id: ExtraId, show: (ExtraOnPc) -> ExtraOnPc, send: suspend () -> ExtraOnPc) =
        downloads.change({ all -> all[id]?.let { all.with(id, show(it)) } ?: all }) {
            val now = send()
            heard(Downloads().with(id, now))
            ({ it.with(id, now) })
        }

    /** Starts its download on the PC, or goes on with it. */
    fun downloadExtra(id: ExtraId) = changeExtra(id, { it.copy(state = ExtraDownload.State.DOWNLOADING, problem = null) }) { api.downloadExtra(pairing(), id) }

    /** Stops its download, or turns it off. Either way what was downloaded goes. */
    fun removeExtra(id: ExtraId) = changeExtra(id, { it.copy(state = ExtraDownload.State.OFF, done = 0, problem = null) }) { api.removeExtra(pairing(), id) }

    /** Keeps asking how the downloads are, until none gets any further or this is cancelled. */
    suspend fun followDownloads() {
        while (true) {
            val moving = downloads.value?.all.orEmpty().filter { it.moves }
            if (moving.isEmpty()) return
            delay(if (moving.any { it.state == ExtraDownload.State.DOWNLOADING }) DOWNLOADING_EVERY_MS else OFFLINE_EVERY_MS)
            downloads.load().join()
        }
    }

    fun removeDevice(id: String) {
        val without = { list: List<Device> -> list.filter { it.id != id } }
        devices.change(without) {
            gone { api.deleteDevice(pairing(), id) }
            without
        }
    }

    /** Gets a code that connects another device, and looks out for that device until the code's time is up. */
    fun addDevice() {
        stopAdding()
        watching = scope.launch {
            val code = try {
                api.pairingCode(pairing())
            } catch (e: ApiException) {
                return@launch failed(e, "Couldn't make a code")
            } catch (e: SerializationException) {
                return@launch failed(e, "Couldn't make a code")
            }
            val new = NewDevice(code, devices.value.orEmpty().map { it.id }.toSet())
            adding = new
            while (Instant.now() < Instant.parse(code.expiresAt) && !new.isIn(devices.value)) {
                delay(LOOK_EVERY_MS)
                devices.load().join()
            }
            adding = null
        }
    }

    /** The page with the code was left. The code still works, but it isn't shown again. */
    fun stopAdding() {
        watching?.cancel()
        adding = null
    }
}
