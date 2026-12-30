package app.cairn.android.today

import app.cairn.android.CairnJson
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.EventChanges
import app.cairn.android.api.model.EventTime
import app.cairn.android.api.model.NewEventInput
import app.cairn.android.data.QueuedOp
import java.io.Serializable
import java.security.MessageDigest
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.UUID

/** Google's own name for the main calendar, until its id is known here. */
const val MAIN_CALENDAR = "primary"

private const val DAY_MINUTES = 24 * 60L

/** When an event is, as a sheet sets it. Serializable, so it stays when the phone is turned. */
data class EventSpan(
    /** Its first day. */
    val day: LocalDate,
    val start: LocalTime,
    /** How long it is, by the clock. */
    val minutes: Long,
    val allDay: Boolean = false,
    /** An all-day event's last day. */
    val lastDay: LocalDate = day,
) : Serializable {
    val endsAt: LocalDateTime get() = day.atTime(start).plusMinutes(minutes)

    /** On another day, as long as before. */
    fun on(day: LocalDate) = copy(day = day, lastDay = lastDay.plusDays(ChronoUnit.DAYS.between(this.day, day)))

    /** Starts at another time, as long as before. */
    fun startingAt(time: LocalTime) = copy(start = time)

    /** Ends the next time it's [time]. One that lasts for days keeps the day it ends on. */
    fun endingAt(time: LocalTime): EventSpan {
        val from = day.atTime(start)
        val end = (if (minutes > DAY_MINUTES) endsAt.toLocalDate() else day).atTime(time)
        return copy(minutes = ChronoUnit.MINUTES.between(from, if (end > from) end else end.plusDays(1)))
    }

    operator fun contains(date: LocalDate) = date in day..(if (allDay) lastDay else endsAt.minusNanos(1).toLocalDate())

    /** As the server takes it: dates, the last one not included, or moments. */
    fun time(zone: ZoneId): EventTime {
        // With seconds: the server doesn't take a time without them, and toString leaves out ":00".
        fun at(time: LocalDateTime): String = DateTimeFormatter.ISO_OFFSET_DATE_TIME.format(time.atZone(zone))
        return if (allDay) EventTime(true, day.toString(), lastDay.plusDays(1).toString()) else EventTime(false, at(day.atTime(start)), at(endsAt))
    }

    companion object {
        private val MORNING = LocalTime.of(9, 0)

        /** The next full hour. */
        fun next(now: LocalDateTime): EventSpan {
            val hour = now.truncatedTo(ChronoUnit.HOURS).plusHours(1)
            return EventSpan(hour.toLocalDate(), hour.toLocalTime(), minutes = 60)
        }

        /** The next full hour's time on [day]: at night, when that isn't what another day's event is for, 9 AM. */
        fun on(day: LocalDate, now: LocalDateTime): EventSpan = next(now).on(day).let { if (it.start < MORNING) it.startingAt(MORNING) else it }

        /** An all-day event has no time, so [now] is what it starts from if it's given one. */
        fun of(event: CalendarEvent, now: LocalDateTime, zone: ZoneId): EventSpan {
            if (event.allDay) {
                return on(LocalDate.parse(event.start), now).copy(allDay = true, lastDay = LocalDate.parse(event.end).minusDays(1))
            }
            val (from, to) = listOf(event.start, event.end).map { Instant.parse(it) }
            val (start, end) = listOf(from, to).map { it.atZone(zone).toLocalDateTime() }
            // The clock can go back while it's on.
            val minutes = ChronoUnit.MINUTES.between(start, end).takeIf { it > 0 } ?: ChronoUnit.MINUTES.between(from, to)
            return EventSpan(start.toLocalDate(), start.toLocalTime(), minutes.coerceAtLeast(1))
        }
    }
}

/** What an event's sheet can change. */
data class EventForm(val title: String, val span: EventSpan, val calendarId: String) : Serializable {
    companion object {
        fun of(event: CalendarEvent, now: LocalDateTime, zone: ZoneId) = EventForm(event.title, EventSpan.of(event, now, zone), event.calendarId)
    }
}

/** The calendars an event can be put on, the main one first. */
fun List<CalendarSource>.writable() = filter { it.selected && it.writable }

/**
 * Changes to events, as they wait in the queue (SPEC 4.9c). Each keeps the event as it is after it,
 * so it shows here before the server has it.
 */
object EventEdits {
    private fun op(kind: String, event: CalendarEvent, body: String = "{}") = QueuedOp(
        UUID.randomUUID().toString(),
        kind,
        event = event,
        body = body,
        at = Instant.now().truncatedTo(ChronoUnit.MILLIS).toString(),
    )

    /** The id Google gets for an event made here, so it can be changed before it's sent. As apps/server/src/google.ts, madeEventId. */
    fun googleId(id: String): String = MessageDigest.getInstance("SHA-256").digest(id.toByteArray()).toHexString()

    /** A new event. Without a [calendarId] it goes on the main calendar. */
    fun create(title: String, time: EventTime, calendarId: String?, id: String = UUID.randomUUID().toString()): QueuedOp {
        val event = CalendarEvent(
            id = googleId(id),
            calendarId = calendarId ?: MAIN_CALENDAR,
            title = title,
            allDay = time.allDay,
            busyOnly = false,
            work = false,
            start = moment(time.start),
            end = moment(time.end),
            htmlLink = null,
            editable = true,
            recurring = false,
        )
        // Once: by the time it's sent again, it may have been changed.
        val body = NewEventInput(title, time.allDay, time.start, time.end, calendarId, id, once = true)
        return op("event", event, CairnJson.encodeToString(NewEventInput.serializer(), body))
    }

    /** What's different in [after]. Null when nothing is. */
    fun change(event: CalendarEvent, before: EventForm, after: EventForm, zone: ZoneId): QueuedOp? {
        val time = after.span.time(zone).takeIf { it != before.span.time(zone) }
        val title = after.title.trim().takeIf { after.title != event.title && it.isNotEmpty() && it != event.title }
        val calendarId = after.calendarId.takeIf { it != event.calendarId }
        if (time == null && title == null && calendarId == null) return null
        val body = EventChanges(
            calendarId = calendarId,
            title = title,
            allDay = time?.allDay,
            start = time?.start,
            end = time?.end,
            // So a time set elsewhere meanwhile stays.
            seen = time?.let { EventTime(event.allDay, event.start, event.end) },
        )
        return op("event-edit", event.with(body), CairnJson.encodeToString(EventChanges.serializer(), body))
    }

    fun delete(event: CalendarEvent) = op("event-delete", event)

    /** The queue with [added]. Nothing done to an event before it was deleted needs sending. */
    fun queued(queue: List<QueuedOp>, added: List<QueuedOp>): List<QueuedOp> {
        val deleted = added.filter { it.kind == "event-delete" }.mapNotNull { it.event?.id }
        return queue.filter { it.event?.id !in deleted } + added
    }

    /**
     * The events changed or added by [ops] as they are now, by id, with null for the ones deleted.
     * [known]: the event as the server last sent it, if it has.
     */
    fun changed(ops: List<QueuedOp>, known: (String) -> CalendarEvent?): Map<String, CalendarEvent?> {
        val events = LinkedHashMap<String, CalendarEvent?>()
        for (op in ops) {
            val made = op.event ?: continue
            val event = if (made.id in events) events[made.id] else known(made.id)
            events[made.id] = when (op.kind) {
                "event-delete" -> null
                // The server's own copy, once it has it, may have been changed since.
                "event" -> event ?: made
                else -> event?.with(CairnJson.decodeFromString(EventChanges.serializer(), op.body)) ?: made
            }
        }
        return events
    }

    private fun CalendarEvent.with(changes: EventChanges) = copy(
        calendarId = changes.calendarId ?: calendarId,
        title = changes.title ?: title,
        allDay = changes.allDay ?: allDay,
        start = changes.start?.let(::moment) ?: start,
        end = changes.end?.let(::moment) ?: end,
    )

    /** A date as it is, or a moment as the server writes it. */
    private fun moment(time: String) = if ('T' in time) OffsetDateTime.parse(time).toInstant().toString() else time
}
