package app.cairn.android.today

import app.cairn.android.CairnJson
import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.PickInput
import app.cairn.android.api.model.SkipRequest
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskInput
import app.cairn.android.api.model.TaskRepeat
import app.cairn.android.api.model.TaskSource
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.api.model.TaskStatusInput
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.QueuedOp
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.ChronoUnit
import java.util.UUID
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

val Task.done get() = status == TaskStatus.DONE

/**
 * Changes to tasks, as they wait in the queue. Each says only what it changes, so one sent hours
 * later leaves alone what the PC did meanwhile (SPEC 4.9c).
 */
object TaskEdits {
    private fun op(kind: String, taskId: String, body: String, date: String? = null) = QueuedOp(
        UUID.randomUUID().toString(),
        kind,
        taskId = taskId,
        date = date,
        body = body,
        at = Instant.now().truncatedTo(ChronoUnit.MILLIS).toString(),
    )

    /** A new task, under an id made here, so it can be changed or ticked before the server has it. */
    fun create(task: TaskInput, id: String = UUID.randomUUID().toString()) =
        op("new", id, CairnJson.encodeToString(TaskInput.serializer(), task))

    /**
     * Only the status. Unticking a goal keeps it a [goal]. [on]: the logical day it's ticked, from
     * which a repeating task's next day counts, however late the tick is sent. [seen]: the day it had.
     */
    fun tick(id: String, done: Boolean, goal: Boolean = false, on: String? = null, seen: String? = null): QueuedOp {
        val status = if (done) TaskStatus.DONE else if (goal) TaskStatus.SOMEDAY else TaskStatus.OPEN
        return op("task", id, CairnJson.encodeToString(TaskStatusInput.serializer(), TaskStatusInput(status, on.takeIf { done }, seen.takeIf { done })))
    }

    /** Skip this time, on the logical day [today]. [day]: the one the task had, so it counts once. */
    fun skip(id: String, day: String?, today: String) =
        op("skip", id, CairnJson.encodeToString(SkipRequest.serializer(), SkipRequest(day, today)), today)

    /** The fields that differ between the two; null when none do. */
    fun change(before: Task, after: Task): QueuedOp? {
        val old = fields(before)
        val changed = fields(after).filter { (name, value) -> old[name] != value }.toMutableMap()
        // Left out it stays as it is, so null is only for one that stops repeating.
        if (before.repeat != after.repeat) {
            changed["repeat"] = after.repeat?.let { CairnJson.encodeToJsonElement(TaskRepeat.serializer(), it) } ?: JsonNull
        }
        return if (changed.isEmpty()) null else op("edit", before.id, JsonObject(changed).toString())
    }

    private fun fields(t: Task) = CairnJson.encodeToJsonElement(
        TaskInput.serializer(),
        TaskInput(t.title, t.description, t.status, t.parentId, t.scheduledDate, t.dueDate, t.starred),
    ).jsonObject

    fun delete(task: Task): QueuedOp? = change(task, task.copy(status = TaskStatus.DROPPED))

    /** Brings a deleted task back to where it was: among [date]'s picks if [picked], before the pick [before]. */
    fun restore(task: Task, date: String, picked: Boolean, before: String?): List<QueuedOp> {
        val deleted = task.copy(status = TaskStatus.DROPPED)
        if (!picked) return listOfNotNull(change(deleted, task))
        // Only an open task can be picked, so a finished one is ticked again after.
        val open = task.copy(status = TaskStatus.OPEN)
        return listOfNotNull(change(deleted, open), pick(task.id, date, before), change(open, task))
    }

    /** One of [date]'s picks, before the pick [before], else last. */
    fun pick(id: String, date: String, before: String? = null) =
        op("pick", id, CairnJson.encodeToString(PickInput.serializer(), PickInput(before)), date)

    fun unpick(id: String, date: String) = op("unpick", id, "{}", date)

    /** Keep on the rolled-over question: counts from zero again. */
    fun keep(id: String) = op("keep", id, "{}")
}

/**
 * The day's tasks: what the server last sent with the changes made here on top, sorted into the
 * same lists in the same order as the server would (apps/server/src/tasks.ts, buildToday).
 */
data class DayTasks(
    val picks: List<Task>,
    val backlog: List<Task>,
    val goals: List<Task>,
    val steps: List<Task>,
    /** Repeating tasks whose day is still to come. */
    val repeating: List<Task> = emptyList(),
) {
    companion object {
        /** [dayStart]: when the logical day [date] began. Null if the schedule doesn't reach it. */
        fun of(cached: TodayResponse, changes: List<QueuedOp>, date: String, dayStart: Instant?): DayTasks {
            val tasks = LinkedHashMap<String, Task>()
            val listed = cached.picks + cached.backlog + cached.goals + cached.subtasks + cached.repeating.orEmpty()
            for (t in listed) tasks.putIfAbsent(t.id, t)
            // A goal ticked here stays in place until the next sync.
            val goals = cached.goals.mapTo(mutableSetOf()) { it.id }
            fun applyAll(ops: List<QueuedOp>) {
                for (change in ops) {
                    apply(tasks, change)
                    when (tasks[change.taskId]?.status) {
                        TaskStatus.SOMEDAY -> goals += change.taskId!!
                        TaskStatus.OPEN -> goals -= change.taskId!!
                        else -> Unit
                    }
                }
            }

            val sameDay = cached.logicalDate == date
            // What was done before the day began comes before what the server does as it begins.
            val (before, since) = changes.partition { op -> dayStart != null && op.at?.let { Instant.parse(it) < dayStart } != false }
            applyAll(before)
            rollForward(tasks, date)
            if (cached.logicalDate < date) startDay(tasks, cached.logicalDate, date)
            applyAll(since)
            rollForward(tasks, date)

            val now = withNextDates(tasks).filter { t ->
                when {
                    t.status == TaskStatus.DROPPED -> false
                    // Finished tasks stay until the day ends.
                    t.done && t.pickDate != date -> t.completedAt?.let { dayStart != null && Instant.parse(it) >= dayStart } ?: sameDay
                    else -> true
                }
            }
            val (steps, whole) = now.partition { it.parentId != null }
            val (waiting, rest) = whole.partition { it.waits(date) && it.id !in goals }
            return DayTasks(
                picks = rest.filter { it.pickDate == date }.sortedWith(compareBy<Task> { it.done }.then(pickOrder)),
                backlog = rest.filter { it.pickDate == null && it.id !in goals }.sortedWith(backlogOrder),
                goals = rest.filter { it.pickDate == null && it.id in goals }.sortedWith(backlogOrder),
                steps = steps,
                repeating = waiting.sortedWith(compareBy<Task> { it.scheduledDate }.thenBy(String.CASE_INSENSITIVE_ORDER) { it.title }),
            )
        }

        /** A repeating task between its times: not in the backlog, under Repeating. */
        private fun Task.waits(date: String) =
            status == TaskStatus.OPEN && repeat != null && pickDate == null && scheduledDate.let { it != null && it > date }

        /** What the server does at 05:00 (SPEC 4.8), when the last sync was before it. */
        private fun rollForward(tasks: MutableMap<String, Task>, date: String) {
            for (t in tasks.values.toList()) {
                if (t.pickDate == null || t.pickDate >= date || t.done) continue
                tasks[t.id] = t.copy(pickDate = null, pickOrder = null, rolledCount = t.rolledCount + 1)
            }
        }

        /**
         * The server's startDay, when the last sync was on the day [last]: an unfinished repeating task
         * whose next day has come moves to it, and every task planned for a day since is a pick.
         */
        private fun startDay(tasks: MutableMap<String, Task>, last: String, date: String) {
            val today = LocalDate.parse(date)
            for (t in tasks.values.toList()) {
                val rule = t.repeat ?: continue
                if (t.status != TaskStatus.OPEN || rule.afterDone || t.scheduledDate == null || t.scheduledDate >= date) continue
                var day = LocalDate.parse(t.scheduledDate)
                while (true) {
                    val next = nextRepeat(rule, day)
                    if (next > today) break
                    day = next
                }
                tasks[t.id] = t.copy(scheduledDate = day.toString())
            }
            val due = tasks.values
                .filter { it.status == TaskStatus.OPEN && it.parentId == null && it.pickDate == null }
                .filter { t -> t.scheduledDate.let { it != null && it > last && it <= date } }
                .sortedWith(backlogOrder)
            val first = 1 + (tasks.values.filter { it.pickDate == date }.maxOfOrNull { it.pickOrder ?: -1 } ?: -1)
            due.forEachIndexed { i, t -> tasks[t.id] = t.copy(pickDate = date, pickOrder = first + i) }
        }

        /** A finished repeating task has the day of the next one while that one is open. */
        private fun withNextDates(tasks: Map<String, Task>): List<Task> = tasks.values.map { t ->
            if (!t.done) return@map if (t.nextDate == null) t else t.copy(nextDate = null)
            val next = if (t.repeat == null) null else tasks[nextTaskId(t.id)]
            if (next == null) t else t.copy(nextDate = next.scheduledDate.takeIf { next.status == TaskStatus.OPEN })
        }

        /**
         * The calendar's tasks by date, as buildDays has them: [days] as the server sent them, with the
         * changes made here on top. [cached], today's lists, has every open task, also one only given a
         * date here, and is fetched more often than a month far away.
         */
        fun dated(cached: TodayResponse?, days: Collection<CalendarDay>, changes: List<QueuedOp>): Map<String, List<Task>> {
            val tasks = LinkedHashMap<String, Task>()
            val listed = cached?.run { picks + backlog + goals + repeating.orEmpty() }.orEmpty()
            for (t in listed + days.flatMap { it.tasks }) tasks.putIfAbsent(t.id, t)
            for (change in changes) apply(tasks, change)
            return withNextDates(tasks)
                .filter { it.scheduledDate != null && it.parentId == null && (it.status == TaskStatus.OPEN || it.done) }
                .sortedWith(backlogOrder)
                .groupBy { it.scheduledDate!! }
        }

        private val pickOrder = compareBy<Task>({ it.pickOrder }, { it.createdAt })

        /** SPEC 4.2a: pinned, due date, scheduled date, oldest; finished ones below. */
        private val backlogOrder = compareBy<Task> { it.done }
            .thenByDescending { it.starred }
            .thenBy(nullsLast()) { it.dueDate }
            .thenBy(nullsLast()) { it.scheduledDate }
            .thenBy { it.createdAt }
            .thenBy { it.id }

        /** What the server will do with [op]. */
        private fun apply(tasks: MutableMap<String, Task>, op: QueuedOp) {
            if (op.kind == "new") op.newTask()?.let { tasks.putIfAbsent(it.id, it) }
            val task = tasks[op.taskId] ?: return
            when (op.kind) {
                "skip" -> skip(tasks, task, op)
                // A tick queued by an older build holds the whole task; only its status counts.
                "task" -> tasks[task.id] = task.with(JsonObject(op.fields().filterKeys { it == "status" }), op.at)
                "edit" -> tasks[task.id] = task.with(op.fields(), op.at)
                "pick" -> place(tasks, task, op.date ?: return, CairnJson.decodeFromString(PickInput.serializer(), op.body).before)
                "unpick" -> if (task.pickDate == op.date) tasks[task.id] = task.copy(pickDate = null, pickOrder = null)
                "keep" -> tasks[task.id] = task.copy(rolledCount = 0)
            }
            if (op.kind == "task" || op.kind == "edit") followRepeat(tasks, task, op)
        }

        /** The logical day [op] was made, when it doesn't say: the day ends at 05:00. */
        private fun QueuedOp.day(): LocalDate =
            at?.let { Instant.parse(it).atZone(ZoneId.systemDefault()).toLocalDateTime().minusHours(5).toLocalDate() } ?: LocalDate.now()

        private fun skip(tasks: MutableMap<String, Task>, task: Task, op: QueuedOp) {
            val rule = task.repeat ?: return
            val seen = CairnJson.decodeFromString(SkipRequest.serializer(), op.body).date
            if (task.status != TaskStatus.OPEN || task.scheduledDate != seen) return
            val today = op.date?.let(LocalDate::parse) ?: op.day()
            val next = nextRepeat(rule, maxOf(seen?.let(LocalDate::parse) ?: today, today))
            tasks[task.id] = task.copy(scheduledDate = next.toString(), pickDate = null, pickOrder = null, rolledCount = 0)
        }

        /**
         * The server's followRepeat: ticking a repeating task makes the next one, and unticking takes
         * that away again, or, if it's already done, ends the rule on this one. [before]: the task as
         * it was.
         */
        private fun followRepeat(tasks: MutableMap<String, Task>, before: Task, op: QueuedOp) {
            val task = tasks.getValue(before.id)
            val rule = task.repeat ?: before.repeat.takeIf { before.done } ?: return
            if (before.done == task.done) return
            val nextId = nextTaskId(task.id)
            val next = tasks[nextId]
            if (before.done) {
                if (next?.status == TaskStatus.OPEN) {
                    tasks[nextId] = next.copy(status = TaskStatus.DROPPED, pickDate = null, pickOrder = null)
                } else if (next?.done == true) {
                    tasks[task.id] = task.copy(repeat = null, nextDate = null)
                }
                return
            }
            if (next != null && next.status != TaskStatus.DROPPED) return
            val done = op.fields()["done_on"]?.jsonPrimitive?.content?.let(LocalDate::parse) ?: op.day()
            val own = (op.fields()["seen_date"]?.jsonPrimitive?.content ?: task.scheduledDate)?.let(LocalDate::parse) ?: done
            tasks[nextId] = task.copy(
                id = nextId,
                status = TaskStatus.OPEN,
                scheduledDate = nextRepeat(rule, maxOf(own, done)).toString(),
                dueDate = next?.dueDate,
                completedAt = null,
                pickDate = null,
                pickOrder = null,
                rolledCount = 0,
                source = next?.source ?: TaskSource.MANUAL,
                createdAt = next?.createdAt ?: op.at.orEmpty(),
                nextDate = null,
            )
        }

        private fun QueuedOp.newTask(): Task? {
            val input = CairnJson.decodeFromString(TaskInput.serializer(), body)
            return Task(
                title = input.title,
                description = input.description,
                status = input.status,
                parentId = input.parentId,
                scheduledDate = input.scheduledDate,
                dueDate = input.dueDate,
                starred = input.starred,
                id = taskId ?: return null,
                pickDate = null,
                pickOrder = null,
                rolledCount = 0,
                source = TaskSource.MANUAL,
                createdAt = at.orEmpty(),
                completedAt = null,
                repeat = input.repeat,
            )
        }

        private fun QueuedOp.fields() = CairnJson.parseToJsonElement(body).jsonObject

        private fun Task.with(changes: JsonObject, at: String?): Task {
            val merged = CairnJson.encodeToJsonElement(Task.serializer(), this).jsonObject + changes
            val next = CairnJson.decodeFromJsonElement(Task.serializer(), JsonObject(merged))
            return when (next.status) {
                TaskStatus.DONE -> next.copy(completedAt = completedAt ?: at)
                TaskStatus.OPEN -> next.copy(completedAt = null)
                TaskStatus.DROPPED -> next.copy(completedAt = null, pickDate = null, pickOrder = null)
                // A goal doesn't repeat.
                TaskStatus.SOMEDAY -> next.copy(completedAt = null, pickDate = null, pickOrder = null, repeat = null)
            }
        }

        private fun place(tasks: MutableMap<String, Task>, task: Task, date: String, before: String?) {
            if (task.status != TaskStatus.OPEN && !(task.done && task.pickDate == date)) return
            val ids = tasks.values.filter { it.pickDate == date && it.id != task.id }.sortedWith(pickOrder).map { it.id }.toMutableList()
            val at = ids.indexOf(before)
            ids.add(if (at < 0) ids.size else at, task.id)
            ids.forEachIndexed { order, id -> tasks[id] = tasks.getValue(id).copy(pickDate = date, pickOrder = order) }
        }
    }
}
