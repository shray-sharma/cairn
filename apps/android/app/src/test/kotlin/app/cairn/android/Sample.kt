package app.cairn.android

import app.cairn.android.api.model.Backups
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.Device
import app.cairn.android.api.model.DeviceKind
import app.cairn.android.api.model.ExtraDownload
import app.cairn.android.api.model.Extras
import app.cairn.android.api.model.Leaves
import app.cairn.android.api.model.LogicalDay
import app.cairn.android.api.model.ScheduleResponse
import app.cairn.android.api.model.ScheduleResponseToday
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.ServerInfo
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsCheckinTimes
import app.cairn.android.api.model.SettingsCheckinsOn
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.Task
import app.cairn.android.api.model.TaskSource
import app.cairn.android.api.model.TaskStatus
import app.cairn.android.api.model.TodayResponse
import app.cairn.android.data.LocalState
import app.cairn.android.settings.ServerFacts
import app.cairn.android.settings.ExtraOnPc
import app.cairn.android.today.DaySource
import app.cairn.android.today.KEPT_DAYS
import java.time.Duration
import java.time.Instant
import java.time.LocalDate

/** A made-up day around [now], as the server sends it: two events, three picks, a backlog and goals. */
class Sample(val now: Instant = Instant.parse("2026-12-14T20:00:00Z"), val date: String = "2026-12-14") {
    private fun at(minutes: Long) = now.plus(Duration.ofMinutes(minutes)).toString()

    fun task(
        id: String,
        title: String,
        status: TaskStatus = TaskStatus.OPEN,
        note: String? = null,
        starred: Boolean = false,
        day: String? = null,
        parent: String? = null,
        pick: Int? = null,
    ) = Task(
        title = title, description = note, status = status, parentId = parent, scheduledDate = day, dueDate = null,
        starred = starred, id = id, pickDate = pick?.let { date }, pickOrder = pick, rolledCount = 0,
        source = TaskSource.MANUAL, createdAt = "2026-12-01T00:00:00.000Z", completedAt = null,
    )

    /** Your own, on the main calendar. */
    private fun event(id: String, title: String, from: Long, to: Long) =
        CalendarEvent(id, "me", title, allDay = false, busyOnly = false, work = false, at(from), at(to), "https://www.google.com/calendar/event?eid=$id", true, false)

    /** [day] days from now, from [hour] o'clock. */
    private fun event(id: String, title: String, day: Long, hour: Int, hours: Int) =
        (day * 24 * 60 + (hour - 15) * 60).let { event(id, title, it, it + hours * 60) }

    private fun allDay(id: String, title: String, day: String) =
        event(id, title, 0, 0).copy(allDay = true, start = day, end = LocalDate.parse(day).plusDays(1).toString())

    /** From a calendar shared as free or busy only. */
    private fun CalendarEvent.busy() = copy(calendarId = "work", title = "Busy", busyOnly = true, work = true, htmlLink = null, editable = false)

    val calendars = listOf(
        CalendarSource("me", "Personal", primary = true, busyOnly = false, writable = true, selected = true, work = false),
        CalendarSource("home", "Family", primary = false, busyOnly = false, writable = true, selected = true, work = false),
        CalendarSource("work", "Work", primary = false, busyOnly = true, writable = false, selected = true, work = true),
        CalendarSource("old", "Old", primary = false, busyOnly = false, writable = true, selected = false, work = false),
    )

    val settings = Settings(
        timezone = "America/New_York",
        dayBoundaryHour = 5,
        checkinTimes = SettingsCheckinTimes("09:00", "15:30", "22:30", "02:00"),
        checkinsOn = SettingsCheckinsOn(morning = true, afternoon = true, evening = true, lateNight = true),
        checkinsFrom = "2026-12-01T00:00:00.000Z",
        lateNightReasons = listOf("Gaming", "Scrolling", "Work", "Can't sleep", "Other"),
    )

    /** With everything a server can have. */
    val server = ServerFacts(
        ServerInfo("DESKTOP-7Q2K", "1.4.0", setUp = true, Extras(calendar = true, voice = true, keyPoints = true, unpack = true), phoneApp = null, calendarAvailable = true),
        homeNetwork = true,
        diskEncrypted = true,
        backups = Backups(Backups.State.ON, "D:\\Backups", running = false, lastAt = "2026-12-14T01:00:00.000Z", checkedAt = null, remind = false),
        leaves = Leaves.Id.entries.map { Leaves(it, on = it != Leaves.Id.CLAUDE) },
        moreLeaves = false,
    )

    /** Voice, which this server's PC can download, and hasn't. */
    val voice = ExtraOnPc(ExtraDownload.State.OFF, size = 750_346_568, done = 0, disk = 836_757_119, ram = 1_500_000_000)

    /** The same for key points. */
    val keyPoints = ExtraOnPc(ExtraDownload.State.OFF, size = 4_243_003_098, done = 0, disk = 4_267_695_776, ram = 3_700_000_000)

    /** A new server's: nothing that has to be set up is. */
    val noExtras = Extras(calendar = false, voice = false, keyPoints = false, unpack = false)

    /** This phone, then the others. */
    val devices = listOf(
        device("device", "Phone", DeviceKind.PHONE, seen = 0),
        device("pc", "PC", DeviceKind.DESKTOP, seen = 12),
        device("laptop", "Laptop", DeviceKind.DESKTOP, seen = 3 * 24 * 60),
    )

    /** One that was last [seen] this many minutes ago. */
    fun device(id: String, name: String, kind: DeviceKind, seen: Long) = Device(id, name, kind, "2026-12-01T00:00:00.000Z", at(-seen))

    fun slot(slot: Slot, minutes: Long) = ScheduleSlot(slot, date, at(minutes), at(minutes + 90))

    val events = listOf(event("standup", "Standup", -300, -285).copy(editable = false), event("dentist", "Dentist", 90, 135))

    val schedule = ScheduleResponse(
        generatedAt = at(-20),
        checkinsOn = true,
        days = listOf(LogicalDay(date, at(-600), at(840)), LogicalDay("2026-12-15", at(840), at(2280))),
        slots = listOf(slot(Slot.EVENING, 360)),
        basics = listOf(
            Basic("Brush teeth", true, 0, "teeth"),
            Basic("Stretch", true, 1, "stretch"),
            Basic("Go outside", true, 2, "outside"),
            Basic("Drink water", true, 3, "water"),
        ),
        lateNightReasons = listOf("Gaming", "Scrolling", "Work", "Can't sleep", "Other"),
        today = ScheduleResponseToday(date, listOf("teeth")),
    )

    val today = TodayResponse(
        logicalDate = date,
        isToday = true,
        startsAt = at(-600),
        endsAt = at(840),
        events = events,
        picks = listOf(
            task("passport", "Renew passport", TaskStatus.DONE, pick = 0),
            task("haircut", "Book a haircut", pick = 1),
            task("plumber", "Call the plumber", pick = 2),
        ),
        backlog = listOf(
            task("shelf", "Fix the shelf", note = "The one by the door.", starred = true),
            task("ink", "Order printer ink", day = "2026-12-16"),
            task("landlord", "Reply to the landlord about the heating and the broken window in the hall"),
        ),
        goals = listOf(task("spanish", "Learn Spanish", TaskStatus.SOMEDAY), task("run", "Run 10 km", TaskStatus.SOMEDAY)),
        phoneScreenTime = null,
        subtasks = listOf(
            task("number", "Find the number", TaskStatus.DONE, parent = "plumber"),
            task("ask", "Ask about Thursday", parent = "plumber"),
        ),
        basics = schedule.basics,
        doneBasicIds = listOf("teeth"),
        next = null,
        unansweredCheckin = null,
    )

    private val busyDays = listOf(
        CalendarDay("2026-12-09", listOf(event("gym", "Gym", -5, 9, 1).copy(recurring = true)), listOf(task("cards", "Post the cards", TaskStatus.DONE, day = "2026-12-09"))),
        CalendarDay("2026-12-10", listOf(event("physio", "Physio", -4, 11, 1)), listOf(task("lease", "Read the lease", day = "2026-12-10"))),
        CalendarDay(date, events, emptyList()),
        CalendarDay("2026-12-15", listOf(event("lunch", "Lunch", 1260, 1320)), emptyList()),
        CalendarDay("2026-12-16", emptyList(), today.backlog.filter { it.id == "ink" }),
        CalendarDay("2026-12-17", listOf(event("work", "", 3, 10, 2).busy(), event("dinner", "Dinner with Sam", 3, 19, 2)), emptyList()),
        CalendarDay("2026-12-25", listOf(allDay("christmas", "Christmas", "2026-12-25")), emptyList()),
        CalendarDay("2027-01-04", listOf(event("bike", "Pick up the bike", 21, 17, 1)), emptyList()),
    ).associateBy { it.logicalDate }

    /** What the phone keeps, from the Sunday before December. */
    val days = DaysResponse(
        today = date,
        days = List(KEPT_DAYS) { LocalDate.parse("2026-11-29").plusDays(it.toLong()).toString() }
            .map { busyDays[it] ?: CalendarDay(it, emptyList(), emptyList()) },
    )

    val state = LocalState(lastReachedAt = Instant.parse(at(-1)).toEpochMilli())

    val source = DaySource(schedule, today, days, state, calendars = calendars)

    /** The afternoon check-in, due [ago] minutes ago and not answered. */
    fun waiting(ago: Long) = slot(Slot.AFTERNOON, -ago).let { slot ->
        source.copy(schedule = schedule.copy(slots = schedule.slots + slot), today = today.copy(unansweredCheckin = slot))
    }
}
