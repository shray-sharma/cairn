package app.cairn.android

import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.HistoryCheckin
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.HistoryDayEvents
import app.cairn.android.api.model.HistoryDayEventsWithoutBusy
import app.cairn.android.api.model.HistoryGame
import app.cairn.android.api.model.ImportSource
import app.cairn.android.api.model.ImportedDone
import app.cairn.android.api.model.ImportedEntry
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.PhoneScreenTimeDay
import app.cairn.android.api.model.ScreenTimeDay
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.WorthIt
import app.cairn.android.data.KeptHistory
import java.time.Instant
import java.time.LocalDate

/** A day of History with only what's given on it. */
fun pastDay(
    date: String,
    checkins: List<HistoryCheckin> = emptyList(),
    /** The basics there were that day, and the ones done, by id: each is labeled with it. */
    basics: List<String> = emptyList(),
    done: List<String> = emptyList(),
    tasks: List<String> = emptyList(),
    events: HistoryDayEvents? = null,
    eventList: List<CalendarEvent>? = null,
    screen: ScreenTimeDay? = null,
    phone: PhoneScreenTimeDay? = null,
    games: List<HistoryGame> = emptyList(),
    notes: List<String> = emptyList(),
    imported: List<ImportedEntry> = emptyList(),
    importedDone: List<ImportedDone> = emptyList(),
    journal: List<JournalEntry> = emptyList(),
) = HistoryDay(date, checkins, done, done, basics.size, basics, tasks, events, eventList, screen, phone, games, notes, imported, importedDone, journal)

fun checkin(date: String, mood: Int?, slot: Slot = Slot.EVENING, id: String = "$date-$slot") =
    HistoryCheckin(id, slot, "${date}T21:00:00Z", mood, energy = null, lateNight = null, tags = emptyList(), note = null, clips = emptyList())

fun entry(
    id: String,
    /** The logical day it's on. */
    day: String,
    recordedAt: String,
    seconds: Double,
    text: String,
    points: List<String>? = null,
    status: JournalEntry.Status = JournalEntry.Status.DONE,
    edited: Boolean = false,
) = JournalEntry(id, day, recordedAt, seconds, text, status, edited, points)

/** One that was typed. */
fun typed(id: String, day: String, writtenAt: String, text: String, points: List<String>? = null) = entry(id, day, writtenAt, 0.0, text, points).copy(typed = true)

/** A clip under a check-in, kept or else deleted in [days]. */
fun clip(id: String, seconds: Double, days: Double? = null) =
    AudioClip(id, seconds, "", kept = days == null, checkinId = null, createdAt = "2026-12-12T16:05:00Z", deleteAfter = days?.let { Instant.now().plusSeconds((it * 86_400).toLong()).toString() })

/** What was typed at a check-in, or said in [clips]. */
fun note(id: String, day: String, slot: Slot?, mood: Int?, text: String, vararg clips: AudioClip) =
    CheckinNote(id = id, slot = slot, logicalDate = day, at = "${day}T21:05:00Z", mood = mood, text = text, clips = clips.toList())

/** Made-up days before [Sample]'s, each the same every time. */
object SampleHistory {
    /** Newest first. */
    val journal = listOf(
        entry(
            "walk", "2026-12-14", "2026-12-14T14:30:00Z", 252.4,
            "Okay, so I slept better, I think it was the walk. I need to call the landlord about the heater before Friday. And I keep thinking I want January to be smaller, fewer things at once.",
            listOf("Slept better after the walk.", "Call the landlord about the heater before Friday.", "Wants fewer things at once in January."),
        ),
        entry(
            "film", "2026-12-12", "2026-12-13T04:48:00Z", 95.0,
            "Film night was good. We ended up talking for two hours after it, mostly about whether Sam should take the job in the other city. I said I'd miss them, which I would, but it does sound like the right thing. " +
                "On the way home I noticed I hadn't looked at my phone all evening, and that I didn't mind at all.",
        ),
        entry("soup", "2026-12-09", "2026-12-09T23:15:00Z", 12.0, "The soup worked with half the salt.", edited = true),
        entry("year", "2025-12-30", "2025-12-30T20:00:00Z", 61.0, "A quiet end to the year. The soup recipe is from Ana."),
    )

    /** What was typed or said at check-ins, newest first. The last recording was never saved to one. */
    val notes get() = listOf(
        note("called", "2026-12-11", Slot.EVENING, 4, "The landlord called back. Someone is coming on Thursday to fix it.", clip("called-1", 21.0, days = 3.5)),
        note("wrote", "2026-12-08", Slot.AFTERNOON, 3, "Wrote to the landlord about the heater."),
        note("loose", "2026-12-07", null, null, "Ask the landlord about the heater.", clip("loose", 6.0, days = 0.5)),
    )

    private val today = LocalDate.parse("2026-12-14")
    private val basics = listOf("teeth", "stretch", "outside", "water")
    private val labels = mapOf("teeth" to "Brush teeth", "stretch" to "Stretch", "outside" to "Go outside", "water" to "Drink water")

    /** The days' moods, newest first, over and over. */
    private val moods = listOf(
        listOf(3, 4), listOf(), listOf(2, 3, 4), listOf(4, 5), listOf(4, 1, 3), listOf(3), listOf(4, 4), listOf(2, 4), listOf(5), listOf(3, 2), listOf(1, 2),
        listOf(3, 4, 4), listOf(5, 4), listOf(4), listOf(3, 3), listOf(2), listOf(3, 5), listOf(4, 4, 5), listOf(4, 2), listOf(3), listOf(4), listOf(5, 3, 4),
    )
    private val slots = listOf(Slot.MORNING to "16:05", Slot.AFTERNOON to "21:05", Slot.EVENING to "02:10")

    /** The last [count] days, oldest first. */
    fun days(count: Int): List<HistoryDay> = (count - 1 downTo 0).map { day(today.minusDays(it.toLong()), it) }

    fun kept(count: Int = 30) = KeptHistory(1, days(count))

    private fun day(date: LocalDate, ago: Int): HistoryDay = when {
        ago in 9..11 -> pastDay(date.toString())
        ago == 2 -> full(date.toString())
        ago == 13 -> imported(date.toString())
        else -> usual(date, ago)
    }

    private fun answers(date: LocalDate, moods: List<Int>) = moods.mapIndexed { n, mood ->
        val (slot, at) = slots[n]
        checkin(date.toString(), mood, slot).copy(respondedAt = "${if (n == 2) date.plusDays(1) else date}T$at:00Z", energy = if (n == 1) 4 else null)
    }

    private fun usual(date: LocalDate, ago: Int): HistoryDay {
        val done = basics.filterIndexed { n, _ -> (ago * 7 + n * 3) % 5 < 3 }
        val events = (ago * 5) % 7 / 3
        return pastDay(
            date.toString(),
            checkins = answers(date, moods[ago % moods.size]),
            basics = basics,
            done = done,
            tasks = List((ago * 3) % 4) { "Task ${it + 1}" },
            events = HistoryDayEvents(events, events * 45, HistoryDayEventsWithoutBusy(events, events * 45)),
            eventList = emptyList(),
            screen = if (ago % 7 == 3) null else ScreenTimeDay(games = ago * 977 % 7200, youtube = ago * 431 % 3000, reddit = ago * 211 % 1500, other = 1800),
            phone = PhoneScreenTimeDay(games = 0, youtube = ago * 613 % 4000, twitch = 0, browser = 900, social = 700, video = 0, other = ago * 97 % 2400),
        ).named()
    }

    private fun HistoryDay.named() = copy(basicsDone = basicIdsDone.map { labels.getValue(it) })

    private fun event(id: String, title: String, at: String, work: Boolean = false) =
        CalendarEvent(id, if (work) "work" else "me", title, allDay = false, busyOnly = work, work, at, at, null, editable = false, recurring = false)

    /** Something of everything. */
    private fun full(date: String): HistoryDay = pastDay(
        date,
        checkins = listOf(
            checkin(date, 2, Slot.MORNING).copy(respondedAt = "${date}T16:05:00Z", energy = 2, note = "Slept badly. The upstairs neighbors were moving furniture until one."),
            checkin(date, 3, Slot.AFTERNOON).copy(respondedAt = "${date}T21:02:00Z"),
            checkin(date, 4, Slot.EVENING).copy(respondedAt = "2026-12-13T02:10:00Z", energy = 4),
            checkin(date, null, Slot.LATE_NIGHT).copy(respondedAt = "2026-12-13T07:04:00Z", lateNight = LateNightAnswer.AUTOPILOT, tags = listOf("Gaming", "Scrolling")),
        ),
        basics = basics,
        done = listOf("teeth", "stretch", "water"),
        tasks = listOf("Return the parcel", "Fix the shelf in the hall so the box of winter things stops falling on people"),
        events = HistoryDayEvents(3, 210, HistoryDayEventsWithoutBusy(2, 120)),
        eventList = listOf(event("brunch", "Brunch with Sam", "${date}T16:30:00Z"), event("busy", "Busy", "${date}T19:00:00Z", work = true), event("film", "Film night", "2026-12-13T00:30:00Z")),
        screen = ScreenTimeDay(games = 6180, youtube = 600, reddit = 360, other = 1680),
        phone = PhoneScreenTimeDay(games = 20, youtube = 2400, twitch = 900, browser = 1680, social = 1500, video = 0, other = 1800),
        games = listOf(
            HistoryGame("Valheim", "${date}T18:00:00Z", 47, WorthIt.YES),
            HistoryGame("Celeste", "${date}T22:00:00Z", 21, WorthIt.MEH),
            HistoryGame("Valheim", "2026-12-13T03:00:00Z", 35, null),
        ),
        notes = listOf("The gym closes early on Saturdays."),
    ).named()

    /** From before Cairn had basics. */
    private fun imported(date: String) = pastDay(
        date,
        imported = listOf(ImportedEntry(ImportSource.DAYLIO, "${date}T23:30:00Z", 5, listOf("friends", "walk"), "Met everyone by the river.")),
        importedDone = listOf(ImportedDone(ImportSource.FINCH, "Drink water"), ImportedDone(ImportSource.FINCH, "Read")),
    )
}
