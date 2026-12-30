package app.cairn.android.today

import app.cairn.android.CairnJson
import app.cairn.android.api.model.CaptureItem
import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.api.model.ConfirmCaptureRequest
import app.cairn.android.api.model.DateConfidence
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskRepeat
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.data.QueuedOp
import java.io.Serializable
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID

/** What's filled in on the add sheet (SPEC 4.11). Serializable, so it stays when the phone is turned. */
data class NewItem(
    val type: CaptureItemType = CaptureItemType.TASK,
    val title: String = "",
    /** The day a task is for. Null: the backlog. */
    val day: LocalDate? = null,
    /** When an event is. */
    val span: EventSpan,
    /** The calendar chosen for an event. Null: the main one. */
    val calendarId: String? = null,
    /** How a task repeats, as JSON: the rule itself can't be kept when the phone is turned. */
    val repeatJson: String? = null,
) : Serializable {
    val repeat: TaskRepeat? get() = repeatJson?.let { CairnJson.decodeFromString(TaskRepeat.serializer(), it) }

    fun repeating(rule: TaskRepeat?) = copy(repeatJson = rule?.let { CairnJson.encodeToString(TaskRepeat.serializer(), it) })

    /** A day chosen for a task goes along to an event. */
    fun of(type: CaptureItemType, today: LocalDate): NewItem {
        val day = day?.takeIf { type == CaptureItemType.EVENT && this.type != type && it != today }
        return copy(type = type, span = if (day == null) span else span.on(day))
    }

    /** The next one like it, for Add another. */
    fun another() = copy(title = "")

    /** Whether Today shows it once it's added. */
    fun onToday(today: LocalDate) = when (type) {
        CaptureItemType.TASK -> true
        CaptureItemType.EVENT -> today in span
        CaptureItemType.NOTE -> false
    }

    /** The day the calendar shows it on. Null for what has none: a note, the backlog, and today's picks. */
    fun calendarDay(today: LocalDate): LocalDate? = when (type) {
        CaptureItemType.TASK -> day?.takeIf { it != today }
        CaptureItemType.EVENT -> span.day
        CaptureItemType.NOTE -> null
    }

    /** What adding it sends. A task for [today] is one of today's picks. */
    fun changes(today: LocalDate, zone: ZoneId): List<QueuedOp> = when (type) {
        CaptureItemType.TASK -> {
            val task = TaskEdits.create(
                TaskInput(
                    title = title.trim(),
                    description = null,
                    status = TaskStatus.OPEN,
                    parentId = null,
                    // A repeating task's rhythm counts from its day, so today is written too.
                    scheduledDate = day?.takeIf { it != today || repeatJson != null }?.toString(),
                    dueDate = null,
                    starred = false,
                    repeat = repeat,
                ),
            )
            if (day == today) listOf(task, TaskEdits.pick(task.taskId!!, today.toString())) else listOf(task)
        }
        CaptureItemType.EVENT -> listOf(EventEdits.create(title.trim(), span.time(zone), calendarId))
        CaptureItemType.NOTE -> listOf(note())
    }

    /** A new capture id, confirmed with just this item. */
    private fun note(): QueuedOp {
        val item = CaptureItem(
            type = type,
            title = title.trim(),
            start = null,
            end = null,
            allDay = false,
            dateConfidence = DateConfidence.HIGH,
            dateReasoning = null,
            notes = null,
        )
        return QueuedOp(
            UUID.randomUUID().toString(),
            "capture",
            captureId = UUID.randomUUID().toString(),
            body = CairnJson.encodeToString(ConfirmCaptureRequest.serializer(), ConfirmCaptureRequest(listOf(item))),
            at = Instant.now().truncatedTo(ChronoUnit.MILLIS).toString(),
        )
    }

    companion object {
        /** An empty task. As an event it would be the next full hour. */
        fun blank(now: LocalDateTime) = NewItem(span = EventSpan.next(now))

        /** An empty task for [day], for the calendar's + where there are no events. */
        fun task(now: LocalDateTime, day: LocalDate, today: LocalDate) = blank(now).copy(day = maxOf(day, today))

        /** An empty event on [day], for the calendar's +. A day that's gone becomes [today]. */
        fun event(now: LocalDateTime, day: LocalDate, today: LocalDate) =
            NewItem(CaptureItemType.EVENT, day = maxOf(day, today), span = if (day <= today) EventSpan.next(now) else EventSpan.on(day, now))
    }
}
