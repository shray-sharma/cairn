package app.cairn.android.checkin

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import app.cairn.android.ApiException
import app.cairn.android.CairnApi
import app.cairn.android.CairnJson
import app.cairn.android.HomeNetwork
import app.cairn.android.HomeRoute
import app.cairn.android.Pairing
import app.cairn.android.PairingStore
import app.cairn.android.PhoneUsage
import app.cairn.android.SignOut
import app.cairn.android.api.model.SkipRequest
import app.cairn.android.api.model.NoteInput
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.AnswerRequest
import app.cairn.android.api.model.BasicLogRequest
import app.cairn.android.api.model.CheckinMoodInput
import app.cairn.android.api.model.CheckinStatus
import app.cairn.android.api.model.ClaimRequest
import app.cairn.android.api.model.ConfirmCaptureRequest
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.NewEventInput
import app.cairn.android.api.model.PickInput
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskStatusInput
import app.cairn.android.data.LocalNote
import app.cairn.android.data.LocalStore
import app.cairn.android.data.QueuedOp
import app.cairn.android.data.SlotPhase
import app.cairn.android.data.SlotState
import app.cairn.android.data.slotKey
import app.cairn.android.history.KEPT_HISTORY
import app.cairn.android.history.Past
import app.cairn.android.journal.Journal
import app.cairn.android.today.DayView
import app.cairn.android.today.GRID_DAYS
import app.cairn.android.today.KEPT_DAYS
import app.cairn.android.today.Today
import app.cairn.android.today.gridStart
import app.cairn.android.widget.Widgets
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.temporal.ChronoUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerializationException
import java.util.UUID

/** What a check-in answer carries. Null fields are left out (the server keeps what it had). */
data class AnswerFields(
    val mood: Int? = null,
    val energy: Int? = null,
    val lateNight: LateNightAnswer? = null,
    val tags: List<String>? = null,
    val note: String? = null,
    /** Clips the note was dictated from; the server links them to the check-in. */
    val audioIds: List<String>? = null,
    val skipped: Boolean = false,
)

/** [NOT_PAIRED]: it never was, or it was removed on another device. */
enum class SyncResult { OK, UNREACHABLE, NOT_PAIRED }

/**
 * The phone's check-in and basics logic: claim due check-ins, answer them, queue writes while
 * offline, and keep one exact alarm set for the next thing to do. Safe to call from receivers,
 * workers and the UI.
 */
object Checkins {
    private const val TAG = "Checkins"
    private const val FALLBACK_WAKE_MS = 6 * 3600_000L
    private val api = CairnApi()

    private fun now() = System.currentTimeMillis()

    private fun nowIso() = Instant.now().truncatedTo(ChronoUnit.MILLIS).toString()

    /** Claims due check-ins, shows the ones this phone gets, and sets the next alarm. */
    suspend fun runDue(context: Context) {
        val pairing = PairingStore(context).load()
        val schedule = LocalStore.schedule(context)
        if (pairing == null || schedule == null) {
            Alarms.set(context, if (pairing == null) null else now() + FALLBACK_WAKE_MS)
            return
        }
        val states = LocalStore.state(context).slots
        for (slot in CheckinEngine.due(schedule.slots, states, now())) {
            val key = slotKey(slot.slot.value, slot.logicalDate)
            val next: SlotState = try {
                val result = api.claim(pairing, ClaimRequest(slot.slot, slot.logicalDate))
                when {
                    result.claimed -> {
                        Notifications.showCheckin(context, slot)
                        SlotState(SlotPhase.SHOWN)
                    }
                    result.checkin.status == CheckinStatus.PENDING && result.checkin.deliveredTo != null ->
                        CheckinEngine.heldElsewhere(slot, now())
                    else -> SlotState(SlotPhase.DONE)
                }
            } catch (e: ApiException) {
                if (e.isRemoved) return SignOut.removed(context, pairing)
                when {
                    // Offline: retry briefly, then show it anyway and sync the answer later (SPEC §4.4).
                    e.isTransient -> CheckinEngine.unreachable(slot, states[key], now(), away = HomeRoute.outOfReach(context, pairing)) ?: run {
                        Log.i(TAG, "showing ${slot.slot.value} ${slot.logicalDate} offline: ${e.status} ${e.code}")
                        Notifications.showCheckin(context, slot)
                        SlotState(SlotPhase.SHOWN, offline = true)
                    }
                    e.code == "not_due" -> SlotState(SlotPhase.HELD_ELSEWHERE, retryAt = now() + 60_000)
                    else -> {
                        Log.w(TAG, "claim failed: ${e.status} ${e.code}")
                        SlotState(SlotPhase.DONE)
                    }
                }
            } catch (e: SerializationException) {
                // What this phone gets is an open check-in, so this is another device's. Ask again later.
                Log.w(TAG, "unreadable claim: ${e.message}")
                CheckinEngine.heldElsewhere(slot, now())
            }
            LocalStore.updateState(context) { it.copy(slots = it.slots + (key to next)) }
        }

        val cutoff = LocalDate.parse(CheckinEngine.currentLogicalDate(schedule, now())).minusDays(10).toString()
        val pruned = LocalStore.updateState(context) { s ->
            s.copy(slots = s.slots.filterKeys { it.substringAfter('|') >= cutoff })
        }
        val wake = CheckinEngine.nextWake(schedule.slots, pruned.slots, now())
        Alarms.set(context, minOf(wake ?: Long.MAX_VALUE, now() + FALLBACK_WAKE_MS))
    }

    /** Sends queued writes, refreshes the schedule and alerts, then runs due check-ins. */
    suspend fun sync(context: Context): SyncResult {
        val pairing = PairingStore(context).load() ?: return SyncResult.NOT_PAIRED
        // Ticks are queued before they show, so every one in here is sent by this flush at the latest.
        val sent = LocalStore.state(context)
        val flushed = flushQueue(context)
        val result = try {
            val schedule = api.schedule(pairing)
            takeDown(context, schedule)
            LocalStore.saveSchedule(context, schedule)
            learnServer(context, pairing)
            learnHomeNetwork(context, pairing)
            sendScreenTime(context, pairing, schedule)
            // Changes sent by now are in the today fetched next; one sent since still shows from
            // here. A failure to read it mustn't stop check-ins.
            val sentOps = LocalStore.state(context).sentOps.map { it.id }.toSet()
            val today = readable("today") { api.today(pairing) }
            // Today doesn't wait for the calendar, whose months can fail on their own.
            if (today != null) LocalStore.saveToday(context, today)
            val days = readable("days") { keptDays(pairing, schedule) }
            if (days != null) LocalStore.saveDays(context, days)
            // The sent changes go once both are here, so nothing jumps back for a moment.
            if (today != null) LocalStore.updateState(context) { s -> s.copy(sentOps = s.sentOps.filter { it.id !in sentOps }) }
            fetchNote(context, pairing)
            fetchCalendars(context, pairing)
            keepHistory(context, pairing, schedule)
            if (flushed == FlushResult.DONE && LocalStore.queue(context).isEmpty()) {
                // The server's schedule now includes every basic ticked before it was fetched.
                // One made since stays on top until the next sync.
                LocalStore.updateState(context) { it.withoutSent(sent) }
            }
            val alerts = readable("alerts") { api.alerts(pairing).alerts }
            if (alerts != null) {
                val keys = alerts.map { "${it.id}|${it.since}" }.toSet()
                val notified = LocalStore.state(context).notifiedAlerts
                alerts.filter { "${it.id}|${it.since}" !in notified }.forEach {
                    Notifications.showAlert(context, it)
                }
                // Forget resolved alerts, so a later recurrence notifies again.
                LocalStore.updateState(context) { it.copy(notifiedAlerts = keys) }
            }
            LocalStore.updateState(context) { it.copy(lastReachedAt = now()) }
            SyncResult.OK
        } catch (e: ApiException) {
            if (e.isRemoved) {
                SignOut.removed(context, pairing)
                return SyncResult.NOT_PAIRED
            }
            SyncResult.UNREACHABLE
        } catch (e: SerializationException) {
            // As good as no answer: the check-ins go on with the schedule that's here.
            Log.w(TAG, "unreadable: ${e.message}")
            SyncResult.UNREACHABLE
        }
        runDue(context)
        Widgets.update(context)
        return result
    }

    /** Takes down the check-ins that were turned off in Settings, on any device (SPEC 4.4). */
    private suspend fun takeDown(context: Context, after: ScheduleResponse) {
        val before = LocalStore.schedule(context) ?: return
        val gone = CheckinEngine.turnedOff(before, after, LocalStore.state(context).slots)
        if (gone.isEmpty()) return
        LocalStore.updateState(context) { s ->
            s.copy(slots = s.slots + gone.associate { slotKey(it.slot.value, it.logicalDate) to SlotState(SlotPhase.DONE) })
        }
        for (slot in gone) Notifications.cancel(context, slot.slot.value, slot.logicalDate)
    }

    /** Null for an answer this build can't read, which mustn't fail the sync: check-ins matter more. */
    private suspend fun <T> readable(what: String, get: suspend () -> T): T? = try {
        get()
    } catch (e: SerializationException) {
        Log.w(TAG, "unreadable $what: ${e.message}")
        null
    }

    /** This month and the next two, for the calendar and the widget. */
    private suspend fun keptDays(pairing: Pairing, schedule: ScheduleResponse): DaysResponse {
        val first = gridStart(YearMonth.from(LocalDate.parse(schedule.today.logicalDate)))
        val parts = (0 until KEPT_DAYS step GRID_DAYS).map { api.days(pairing, first.plusDays(it.toLong()), GRID_DAYS) }
        return parts.first().copy(days = parts.flatMap { it.days })
    }

    /** The scratch note as the other devices left it, unless it was changed here meanwhile. */
    private suspend fun fetchNote(context: Context, pairing: Pairing) {
        val before = LocalStore.note(context)
        val text = try {
            api.note(pairing).text
        } catch (e: ApiException) {
            if (e.isRemoved) throw e
            Log.w(TAG, "note: ${e.status}")
            return
        }
        LocalStore.updateNote(context) { if (it == before && !it.unsent) LocalNote(text, base = text) else it }
    }

    /** The calendars to choose from, which can change on the PC. */
    private suspend fun fetchCalendars(context: Context, pairing: Pairing) {
        try {
            readable("calendars") { api.calendars(pairing) }?.let { LocalStore.saveCalendars(context, it) }
        } catch (e: ApiException) {
            if (e.isRemoved) throw e
            Log.w(TAG, "calendars: ${e.status}")
        }
    }

    /** The journal and the last days of History, once a day: opening History fetches them too (SPEC 4.13). */
    private suspend fun keepHistory(context: Context, pairing: Pairing, schedule: ScheduleResponse) {
        if (LocalStore.history(context)?.days?.lastOrNull()?.logicalDate == schedule.today.logicalDate) return
        try {
            readable("journal") { Journal.fetch(context, pairing) }
            readable("history") { Past.fetch(context, pairing, KEPT_HISTORY) }
        } catch (e: ApiException) {
            if (e.isRemoved) throw e
            Log.w(TAG, "history: ${e.status}")
        }
    }

    /** What the server has set up, which can change: the rest doesn't show. The sync goes on without it. */
    suspend fun learnServer(context: Context, pairing: Pairing) {
        try {
            LocalStore.saveServerInfo(context, api.serverInfo(pairing))
        } catch (e: ApiException) {
            if (e.isRemoved) throw e
            Log.w(TAG, "server: ${e.status}")
        } catch (e: SerializationException) {
            Log.w(TAG, "unreadable server: ${e.message}")
        }
    }

    /** Keeps up with the server's addresses, which can change: at home, and in Tailscale (SPEC §6). */
    private suspend fun learnHomeNetwork(context: Context, pairing: Pairing) {
        val found = try {
            api.homeNetwork(pairing)
        } catch (e: ApiException) {
            // An older server doesn't have this. The rest of the sync goes on either way.
            if (e.isRemoved) throw e
            Log.w(TAG, "home network: ${e.status}")
            return
        }
        val certificate = found.certificateSha256
        val store = PairingStore(context)
        store.learnTailscale(found.tailscaleUrl)
        val known = store.load()?.home
        if (certificate == null || found.urls.isEmpty()) {
            // A phone without another address keeps the only one it has.
            if (known != null && !pairing.homeOnly) store.saveHome(null)
            return
        }
        // The one that answered just now stays, also where the server doesn't know it yet.
        val urls = found.urls.toSet() + listOfNotNull(HomeRoute.answering)
        if (known?.urls != urls || known.certificate != certificate) store.saveHome(HomeNetwork(urls, certificate))
    }

    /**
     * Yesterday's and today's phone screen time (SPEC 4.6c), recounted from the OS each sync:
     * nothing to queue, and yesterday's last hours arrive once the day has ended.
     */
    private suspend fun sendScreenTime(context: Context, pairing: Pairing, schedule: ScheduleResponse) {
        if (!PhoneUsage.hasAccess(context)) return
        val now = now()
        for (day in schedule.days) {
            if (java.time.Instant.parse(day.startsAt).toEpochMilli() > now) break
            if (java.time.Instant.parse(day.endsAt).toEpochMilli() < now - SCREEN_TIME_BACK_MS) continue
            val totals = runCatching { PhoneUsage.day(context, day, now) }
                .onFailure { Log.w(TAG, "usage stats: $it") }
                .getOrNull() ?: continue
            try {
                api.putPhoneScreenTime(pairing, day.logicalDate, totals)
            } catch (e: ApiException) {
                // A failure here mustn't stop check-ins; the next sync sends it again.
                if (e.isRemoved) throw e
                Log.w(TAG, "screen time: ${e.status}")
            }
        }
    }

    private const val SCREEN_TIME_BACK_MS = 24 * 3600_000L

    enum class FlushResult { DONE, RETRY, STOPPED }

    /** One sender at a time: a second one could replay an older change over a newer one. */
    private val sending = Mutex()

    /** Replays queued writes in order, then the note. Stops at the first one that can't be sent yet. */
    suspend fun flushQueue(context: Context): FlushResult = sending.withLock {
        val pairing = PairingStore(context).load() ?: return FlushResult.STOPPED
        try {
            send(context, pairing)
        } catch (e: ApiException) {
            if (!e.isRemoved) throw e
            SignOut.removed(context, pairing)
            FlushResult.STOPPED
        }
    }

    private suspend fun send(context: Context, pairing: Pairing): FlushResult {
        /** The events that can't be sent yet, and the ones that weren't added: later changes to them wait or go too. */
        val waiting = mutableSetOf<String>()
        val refused = mutableSetOf<String>()
        for (op in LocalStore.queue(context)) {
            val event = op.event
            if (event?.id in waiting) continue
            if (event?.id in refused) {
                LocalStore.removeFromQueue(context, op.id)
                continue
            }
            try {
                when (op.kind) {
                    "answer" -> api.answer(pairing, CairnJson.decodeFromString(AnswerRequest.serializer(), op.body))
                    "basic" -> api.logBasic(
                        pairing,
                        op.basicId ?: "",
                        CairnJson.decodeFromString(BasicLogRequest.serializer(), op.body),
                    )
                    "new" -> api.putTask(pairing, op.taskId ?: "", CairnJson.decodeFromString(TaskInput.serializer(), op.body))
                    // Ticks queued by older builds hold the whole task; only its status is read.
                    "task" -> api.putTaskStatus(
                        pairing,
                        op.taskId ?: "",
                        CairnJson.decodeFromString(TaskStatusInput.serializer(), op.body),
                    )
                    "edit" -> api.changeTask(pairing, op.taskId ?: "", op.body)
                    "pick" -> api.putPick(
                        pairing,
                        op.date ?: "",
                        op.taskId ?: "",
                        CairnJson.decodeFromString(PickInput.serializer(), op.body),
                    )
                    "unpick" -> api.deletePick(pairing, op.date ?: "", op.taskId ?: "")
                    "keep" -> api.keepTask(pairing, op.taskId ?: "")
                    "skip" -> api.skipTask(pairing, op.taskId ?: "", CairnJson.decodeFromString(SkipRequest.serializer(), op.body))
                    "capture" -> api.confirmCapture(
                        pairing,
                        op.captureId ?: "",
                        CairnJson.decodeFromString(ConfirmCaptureRequest.serializer(), op.body),
                    )
                    "event" -> api.addEvent(pairing, CairnJson.decodeFromString(NewEventInput.serializer(), op.body))
                    // One that's still on another calendar is found by its id.
                    "event-edit" -> api.changeEvent(pairing, event?.calendarId ?: "", event?.id ?: "", op.body)
                    "event-delete" -> api.deleteEvent(pairing, event?.calendarId ?: "", event?.id ?: "")
                    "mood" -> api.correctMood(pairing, op.checkinId ?: "", CairnJson.decodeFromString(CheckinMoodInput.serializer(), op.body))
                }
            } catch (e: ApiException) {
                // Cairn is there but Google isn't, or it needs connecting again: the event stays
                // queued, and only what's done to it later waits too.
                if (e.code == "calendar_failed" || e.code == "calendar_reauth") {
                    waiting += event?.id ?: op.id
                    continue
                }
                if (e.isTransient) return FlushResult.RETRY
                // Something in between wants a sign-in, unless it's Cairn that says so.
                if (e.isRemoved) throw e
                if (e.status == 401) return FlushResult.STOPPED
                // Already gone is as good as deleted.
                if (op.kind != "event-delete" || e.code != "not_found") {
                    // Rejected for good (e.g. a basic that no longer exists): drop it, keep going.
                    Log.w(TAG, "dropped queued ${op.kind}: ${e.status} ${e.code}")
                    if (event != null) {
                        Notifications.showRefused(context, op.kind, event.title, e.code)
                        if (op.kind == "event") refused += event.id
                    }
                    LocalStore.removeFromQueue(context, op.id)
                    Past.refused(context, op)
                    // They showed it as done.
                    Widgets.update(context)
                    continue
                }
            }
            LocalStore.sent(context, op)
        }
        val note = sendNote(context, pairing)
        return if (note == FlushResult.DONE && waiting.isNotEmpty()) FlushResult.RETRY else note
    }

    /** Sends what was typed in the scratch note, until the server has the latest. */
    private suspend fun sendNote(context: Context, pairing: Pairing): FlushResult {
        while (true) {
            val note = LocalStore.updateNote(context) { it.sending() }
            val text = note.trying ?: return FlushResult.DONE
            val saved = try {
                api.putNote(pairing, NoteInput(text, note.base))
            } catch (e: ApiException) {
                if (e.isRemoved) throw e
                Log.w(TAG, "note not saved: ${e.status} ${e.code}")
                return if (e.isTransient) FlushResult.RETRY else FlushResult.STOPPED
            }
            LocalStore.updateNote(context) { it.saved(saved.text) }
        }
    }

    /** Saves the scratch note as typed here, starting from the text [over]. */
    suspend fun setNote(context: Context, text: String, over: String) {
        LocalStore.updateNote(context) { it.typed(text, over) }
        QueueWorker.kick(context)
    }

    /**
     * Records an answer and queues it. The first answer for a slot gets a new answer id; later
     * ones (the 2am follow-up, edits from the app) reuse it, so the server updates the same answer.
     */
    suspend fun answer(context: Context, slot: Slot, logicalDate: String, fields: AnswerFields) {
        val key = slotKey(slot.value, logicalDate)
        val state = LocalStore.updateState(context) { s ->
            val id = s.slots[key]?.answerId ?: UUID.randomUUID().toString()
            s.copy(slots = s.slots + (key to SlotState(SlotPhase.ANSWERED, answerId = id)))
        }
        val request = AnswerRequest(
            slot = slot,
            logicalDate = logicalDate,
            answerId = state.slots.getValue(key).answerId!!,
            respondedAt = nowIso(),
            skipped = fields.skipped,
            mood = fields.mood,
            energy = fields.energy,
            lateNight = fields.lateNight,
            tags = fields.tags,
            note = fields.note,
            audioIds = fields.audioIds,
        )
        LocalStore.enqueue(
            context,
            QueuedOp(UUID.randomUUID().toString(), "answer", body = CairnJson.encodeToString(AnswerRequest.serializer(), request)),
        )
        QueueWorker.kick(context)
        Widgets.update(context)
    }

    /** Ticks or unticks a basic for a logical day; shows at once, syncs when it can. */
    suspend fun setBasic(context: Context, basicId: String, logicalDate: String, done: Boolean) {
        val body = BasicLogRequest(logicalDate = logicalDate, done = done, at = nowIso())
        val op = QueuedOp(
            UUID.randomUUID().toString(),
            "basic",
            basicId = basicId,
            date = logicalDate,
            body = CairnJson.encodeToString(BasicLogRequest.serializer(), body),
        )
        LocalStore.enqueue(context, op)
        LocalStore.updateState(context) { s ->
            val day = (s.basicsOverrides[logicalDate] ?: emptyMap()) + (basicId to done)
            s.copy(basicsOverrides = s.basicsOverrides + (logicalDate to day), pastOps = Past.changed(s.pastOps, op))
        }
        QueueWorker.kick(context)
        Widgets.update(context)
    }

    /** Corrects the mood of a check-in answered on [logicalDate]; shows at once, syncs when it can. */
    suspend fun correctMood(context: Context, checkinId: String, logicalDate: String, mood: Int) {
        val body = CairnJson.encodeToString(CheckinMoodInput.serializer(), CheckinMoodInput(mood))
        val op = QueuedOp(UUID.randomUUID().toString(), "mood", checkinId = checkinId, date = logicalDate, body = body)
        LocalStore.enqueue(context, op)
        LocalStore.updateState(context) { it.copy(pastOps = Past.changed(it.pastOps, op)) }
        QueueWorker.kick(context)
    }

    /** Today's done basics: the server's list with local changes on top. */
    suspend fun doneBasics(context: Context, logicalDate: String): Set<String> {
        val schedule = LocalStore.schedule(context) ?: return emptySet()
        return DayView.doneBasics(schedule, LocalStore.state(context), logicalDate)
    }
}

/** One exact alarm at a time, for the next thing [Checkins.runDue] needs to do. */
object Alarms {
    fun set(context: Context, at: Long?) {
        val manager = context.getSystemService(AlarmManager::class.java)
        val intent = PendingIntent.getBroadcast(
            context,
            1,
            Intent(context, AlarmReceiver::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        if (at == null) {
            manager.cancel(intent)
            return
        }
        try {
            manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        } catch (_: SecurityException) {
            // Exact alarms are turned off, which only Android 12 lets the person do: fire close to the time.
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, intent)
        }
    }
}
