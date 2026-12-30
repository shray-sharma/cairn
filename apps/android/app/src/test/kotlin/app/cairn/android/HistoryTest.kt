package app.cairn.android

import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.Basic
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
import app.cairn.android.api.model.PhoneScreenTimeDay
import app.cairn.android.api.model.ScreenTimeDay
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.WorthIt
import app.cairn.android.data.KeptHistory
import app.cairn.android.data.KeptJournal
import app.cairn.android.data.QueuedOp
import app.cairn.android.history.Block
import app.cairn.android.history.ChartPoint
import app.cairn.android.history.DAY_FACTORS
import app.cairn.android.history.GAMES_LONG
import app.cairn.android.history.GameTotal
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.HistoryView
import app.cairn.android.history.Line
import app.cairn.android.history.MIN_DAYS
import app.cairn.android.history.Measure
import app.cairn.android.history.Moods
import app.cairn.android.history.Past
import app.cairn.android.history.PastDays
import app.cairn.android.history.Range
import app.cairn.android.history.basicFactor
import app.cairn.android.history.basicFactors
import app.cairn.android.history.chartPoints
import app.cairn.android.history.date
import app.cairn.android.history.dayList
import app.cairn.android.history.finds
import app.cairn.android.history.gameTotals
import app.cairn.android.history.hoursText
import app.cairn.android.history.minutesText
import app.cairn.android.history.moodByFactor
import app.cairn.android.history.moodText
import app.cairn.android.history.weekPoints
import app.cairn.android.history.withChanges
import app.cairn.android.history.withClip
import app.cairn.android.history.withoutWork
import app.cairn.android.history.worthText
import app.cairn.android.ui.keepText
import java.time.Instant
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private fun basic(id: String) = Basic(id, active = true, sort = 0, id = id)

/** The same cases as the desktop's day-list, HistoryChart, mood-factors and game-totals tests. */
class HistoryTest {
    /** Every day from [first] to [last], with something recorded only on [recorded]. */
    private fun days(first: String, last: String, recorded: List<String>) =
        generateSequence(LocalDate.parse(first)) { it.plusDays(1) }.takeWhile { it <= LocalDate.parse(last) }
            .map { pastDay(it.toString(), done = if (it.toString() in recorded) listOf("Brush teeth") else emptyList()) }.toList()

    private fun short(day: LocalDate) = day.toString().drop(5)

    /** "11-30: 12-04, 11-30..12-03" for a week, "gap 10-24..12-03" for a gap. */
    private fun read(first: String, last: String, vararg recorded: String) = dayList(days(first, last, recorded.toList()), LocalDate.parse(last)).map { block ->
        when (block) {
            is Block.Gap -> "gap ${short(block.first)}..${short(block.last)}"
            is Block.Week -> "${short(block.monday)}: " + block.lines.joinToString(", ") {
                when (it) {
                    is Line.Day -> short(it.day.date)
                    is Line.Empty -> "${short(it.first)}..${short(it.last)}"
                }
            }
        }
    }

    @Test
    fun aLongEmptyStretchIsOneGap() = assertEquals(
        "its part weeks included",
        listOf("11-30: 12-06, 12-05..12-05, 12-04", "gap 10-24..12-03", "10-19: 10-23, 10-22..10-22, 10-21"),
        read("2026-10-21", "2026-12-06", "2026-10-21", "2026-10-23", "2026-12-04", "2026-12-06"),
    )

    @Test
    fun aShorterStretchStaysInItsWeeks() {
        // Tue, Nov 17 to Sat, Nov 28: 12 days, but no whole week.
        assertEquals(listOf("11-23: 11-29, 11-23..11-28", "11-16: 11-17..11-22, 11-16"), read("2026-11-16", "2026-11-29", "2026-11-16", "2026-11-29"))
        assertEquals("Monday to Sunday is a whole one", listOf("11-23: 11-23", "gap 11-16..11-22", "11-09: 11-15"), read("2026-11-15", "2026-11-23", "2026-11-15", "2026-11-23"))
        // The clocks go back on Sun, Nov 1.
        assertEquals(listOf("11-02: 11-02", "gap 10-26..11-01", "10-19: 10-25"), read("2026-10-25", "2026-11-02", "2026-10-25", "2026-11-02"))
    }

    @Test
    fun todayAlwaysShows() {
        assertEquals("a gap can start today's week", listOf("12-14: 12-14", "gap 11-20..12-13", "11-16: 11-19"), read("2026-11-19", "2026-12-14", "2026-11-19"))
        assertEquals(emptyList<Block>(), dayList(emptyList(), LocalDate.parse("2026-12-14")))
    }

    @Test
    fun withNothingBeforeTodayItsOnlyToday() {
        assertEquals("with and without anything today", listOf("12-14: 12-14"), read("2026-11-15", "2026-12-14", "2026-12-14"))
        assertEquals(listOf("12-14: 12-14"), read("2026-11-15", "2026-12-14"))
    }

    private fun point(date: String, mood: Moods? = null, answers: Int = if (mood == null) 0 else 1) = ChartPoint(LocalDate.parse(date), mood, answers)

    @Test
    fun aMoodInWords() {
        fun text(average: Double, low: Double, high: Double, answers: Int, weekly: Boolean = false, from: String? = null) =
            point("2026-12-14", Moods(average, low, high), answers).copy(moodFrom = from).moodText(weekly).replace('\u00A0', ' ')
        assertEquals("Meh · Bad to Great · 3 check-ins", text(3.4, 2.0, 5.0, 3))
        assertEquals("Good · Meh to Good · 2 check-ins", text(3.6, 3.0, 4.0, 2))
        assertEquals("Awful", text(1.0, 1.0, 1.0, 1))
        assertEquals("Good · Daylio", text(4.0, 4.0, 4.0, 1, from = "Daylio"))
        assertEquals("No check-ins", point("2026-12-14").moodText())
        assertEquals("a week's range is its days'", "Meh · days from Bad to Great · 14 check-ins", text(3.4, 2.2, 4.6, 14, weekly = true))
        assertEquals("days that differ by less than a word", "Meh · 14 check-ins", text(3.4, 3.0, 3.4, 14, weekly = true))
    }

    @Test
    fun weeksRunMondayToSunday() {
        // The clocks go back on Sun, Nov 1.
        val points = listOf("2026-10-31", "2026-11-01", "2026-11-02", "2026-11-08", "2026-11-09").map { point(it) }
        assertEquals(listOf("2026-10-26", "2026-11-02", "2026-11-09"), weekPoints(points).map { it.date.toString() })
    }

    @Test
    fun aWeekIsTheAverageOfItsDays() {
        val moods = weekPoints(listOf(point("2026-12-07", Moods(2.0, 1.0, 5.0), 3), point("2026-12-08", Moods(4.0, 1.0, 5.0)), point("2026-12-09"))).single()
        assertEquals("each counts once, from the lowest to the highest", Moods(3.0, 2.0, 4.0) to 4, moods.mood to moods.answers)

        val part = weekPoints(
            listOf(
                point("2026-12-07"),
                point("2026-12-08").copy(screen = 100.0, events = 3.0, basics = 3.0, basicsTotal = 4.0, tasks = 1.0),
                point("2026-12-09").copy(screen = 201.0, events = 0.0, basics = 2.0, basicsTotal = 4.0),
            ),
        ).single()
        assertEquals("a day with nothing recorded isn't a 0", point("2026-12-07").copy(screen = 151.0, events = 1.5, basics = 2.5, basicsTotal = 4.0, tasks = 0.3), part)

        val great = Moods(5.0, 5.0, 5.0)
        val (empty, imported) = weekPoints(
            listOf(
                point("2026-12-07").copy(tasks = 2.0),
                point("2026-12-14", great).copy(moodFrom = "Daylio", basics = 2.0, basicsFrom = "Finch"),
                point("2026-12-15", great).copy(moodFrom = "Daylio"),
            ),
        )
        assertEquals(point("2026-12-07").copy(tasks = 2.0), empty)
        assertEquals("each app once", point("2026-12-14", great, 2).copy(moodFrom = "Daylio", basics = 2.0, basicsFrom = "Finch"), imported)
    }

    @Test
    fun timeInHours() = assertEquals(listOf("0m", "59m", "1h", "1h", "2h", "13h"), listOf(0, 59, 60, 89, 90, 784).map(::hoursText))

    @Test
    fun aMeasureInWords() {
        val before = point("2026-08-17")
        assertEquals("nothing recorded", listOf(null, null, "0 tasks", null), Measure.entries.map { before.text(it) })
        val quiet = point("2026-12-14").copy(screen = 0.0, events = 0.0, basicsTotal = 4.0)
        assertEquals("something to count", listOf("0m", "0 of 4 basics", "0 tasks", "0 events"), Measure.entries.map { quiet.text(it) })
        val some = point("2026-12-14").copy(screen = 377.0, events = 2.5, basics = 1.0, basicsTotal = 1.0, tasks = 1.0)
        assertEquals(listOf("6h 17m", "1 of 1 basic", "1 task", "2.5 events"), Measure.entries.map { some.text(it) })
        assertEquals("imported goals count, though the total isn't known", "2 basics", point("2026-09-10").copy(basics = 2.0).text(Measure.BASICS))
        assertEquals(listOf("0m", "40m", "1h 00m", "12h 05m"), listOf(-1, 40, 60, 725).map { minutesText(it) })
    }

    @Test
    fun aDayOnTheChart() {
        val phone = PhoneScreenTimeDay(games = 60, youtube = 600, twitch = 300, browser = 300, social = 120, video = 0, other = 60)
        assertEquals("every category counts", 24.0, chartPoints(listOf(pastDay("2026-12-14", phone = phone))).single().screen)
        assertEquals("the PC's too", 34.0, chartPoints(listOf(pastDay("2026-12-14", phone = phone, screen = ScreenTimeDay(600, 0, 0, 0)))).single().screen)

        val imported = pastDay(
            "2026-09-10",
            done = listOf("Brush teeth"),
            imported = listOf(ImportedEntry(ImportSource.DAYLIO, "2026-09-11T00:00:00Z", 5, emptyList(), null), ImportedEntry(ImportSource.DAYLIO, "2026-09-11T01:00:00Z", null, emptyList(), "A note.")),
            importedDone = listOf(ImportedDone(ImportSource.FINCH, "Stretch"), ImportedDone(ImportSource.FINCH, "Read")),
        )
        assertEquals(
            "imported moods are on the line, and goals with the basics",
            point("2026-09-10", Moods(5.0, 5.0, 5.0)).copy(moodFrom = "Daylio", basics = 3.0, basicsFrom = "Finch"),
            chartPoints(listOf(imported)).single(),
        )
        assertEquals("a goal that was done was there", 6.0, chartPoints(listOf(imported.copy(basicsTotal = 4))).single().basicsTotal)
    }

    private var n = 0L

    /** The next day, with one check-in of [mood], or none. */
    private fun next(mood: Int?, there: List<String> = emptyList(), done: List<String> = emptyList(), phone: Int? = null, pc: Int? = null, events: HistoryDayEvents? = null): HistoryDay {
        val date = LocalDate.parse("2027-01-01").plusDays(n++).toString()
        return pastDay(
            date,
            checkins = listOfNotNull(mood?.let { checkin(date, it) }),
            basics = there,
            done = done,
            events = events,
            screen = pc?.let { ScreenTimeDay(it, 0, 0, 0) },
            phone = phone?.let { PhoneScreenTimeDay(games = it) },
        )
    }

    private val later = LocalDate.parse("2028-01-01")
    private val walk = listOf("walk")

    @Test
    fun moodWithABasicAndWithout() {
        val days = listOf(next(5, walk, walk), next(4, walk, walk), next(2, walk + "meds", listOf("meds")))
        val row = moodByFactor(days, basicFactors(days, listOf(basic("walk"))).filter { it.label == "walk" }, later).single()
        assertEquals(listOf(2, 1) to listOf(4.5, 2.0), listOf(row.withDays, row.withoutDays) to listOf(row.with, row.without))
    }

    @Test
    fun daysThatDontCountForABasic() {
        val days = listOf(
            next(1), // not there yet, so not "not done"
            next(null, walk, listOf("meds")), // no check-in
            next(2, walk + "meds"), // nothing ticked at all: likely not ticked, rather than not done
            next(4, walk, walk),
            next(2, walk, listOf("meds")), // today: it may still be done
        )
        val row = moodByFactor(days, listOf(basicFactor("walk", "Walk"), basicFactor("new", "New")), today = days.last().date).single()
        assertEquals(listOf("Walk", 1, 0, null), listOf(row.label, row.withDays, row.withoutDays, row.without))
    }

    @Test
    fun whatHasEnoughDaysComesFirst() {
        val days = List(MIN_DAYS * 2) { if (it % 2 == 1) next(4, listOf("a", "b", "c"), listOf("a")) else next(3, listOf("a", "b", "c"), listOf("b")) } + next(5, listOf("c"), listOf("c"))
        val rows = moodByFactor(days, listOf("c", "b", "a").map { basicFactor(it, it) }, later)
        assertEquals("by how much higher mood was with it", listOf("a" to true, "b" to true, "c" to false), rows.map { it.label to it.enough })
    }

    @Test
    fun aBasicThatsGoneKeepsItsName() {
        val days = listOf(next(3, walk, walk), next(4, walk + "old", listOf("old")))
        assertEquals(setOf("walk", "old", "new"), basicFactors(days, listOf(basic("walk"), basic("new"))).map { it.label }.toSet())
    }

    @Test
    fun factsAboutADay() {
        val (games, _, late, work) = DAY_FACTORS
        val half = GAMES_LONG / 2
        assertEquals("the PC and the phone", listOf(true, false, null), listOf(next(3, phone = half, pc = half), next(3, pc = half), next(3)).map { games.has(it, null) })

        val night = next(2).run { copy(checkins = checkins + checkin(logicalDate, null, Slot.LATE_NIGHT)) }
        val after = next(3)
        val early = next(4)
        val imported = next(null)
        val afterImported = next(4)
        n += 1
        val afterGap = next(4)
        assertEquals(
            "only where the day before is known",
            listOf(true, false, null, null, null),
            listOf(late.has(after, night), late.has(early, after), late.has(afterImported, imported), late.has(afterGap, afterImported), late.has(after, null)),
        )

        fun events(own: Int?) = HistoryDayEvents(3, 0, own?.let { HistoryDayEventsWithoutBusy(it, 0) })
        assertEquals("only where they were told apart", listOf(true, false, null, null), listOf(events(2), events(3), events(null), null).map { work.has(next(3, events = it), null) })
    }

    @Test
    fun gamesAddedUp() {
        fun session(name: String, minutes: Int, worth: WorthIt? = null) = HistoryGame(name, "2027-01-01T20:00:00Z", minutes, worth)
        val totals = gameTotals(
            listOf(
                pastDay("2027-01-01", games = listOf(session("Celeste", 30), session("Valheim", 95, WorthIt.YES))),
                pastDay("2027-01-02", games = listOf(session("Valheim", 60, WorthIt.NO), session("Valheim", 20))),
                pastDay("2027-01-03"),
            ),
        )
        assertEquals("most time first", listOf(GameTotal("Valheim", 175, 3, mapOf(WorthIt.YES to 1, WorthIt.NO to 1)), GameTotal("Celeste", 30, 1, emptyMap())), totals)
        assertEquals("only the answers given", "5 yes · 1 no", worthText(mapOf(WorthIt.NO to 1, WorthIt.YES to 5)))
        assertNull(worthText(emptyMap()))
    }

    private fun kept(first: String, last: String, at: Long = 1) = KeptHistory(at, days(first, last, emptyList()))
    private fun PastDays.span() = "${days.first().logicalDate}..${days.last().logicalDate}"

    @Test
    fun daysFetchedInParts() {
        val month = PastDays().with(kept("2026-11-15", "2026-12-14"))
        assertEquals(30, month.last(Range.MONTH)?.size)
        assertNull("they aren't here", month.last(Range.QUARTER) ?: month.last(Range.ALL))

        val quarter = month.with(kept("2026-09-16", "2026-12-14", at = 2))
        assertEquals("still there for the longer range", "2026-09-16..2026-12-15", quarter.with(kept("2026-11-16", "2026-12-15", at = 3)).span())
        assertEquals(listOf(30, 90), listOf(Range.MONTH, Range.QUARTER).map { quarter.last(it)?.size })

        val all = quarter.with(kept("2026-08-01", "2026-12-14"), whole = true)
        assertEquals("every range is", listOf(30, 90, 136), Range.entries.map { all.last(it)?.size })
        assertTrue("and one more day keeps it so", all.with(kept("2026-11-16", "2026-12-15")).all)
        val gone = all.with(kept("2027-01-20", "2027-02-18"))
        assertEquals("days missing in between", "2027-01-20..2027-02-18" to false, gone.span() to gone.all)
    }

    private fun view(journal: List<JournalEntry>?, vararg days: HistoryDay, notes: List<CheckinNote>? = null) =
        HistoryView.of(PastDays().with(KeptHistory(1, days.toList())), journal, Sample().source, HistorySpot(), LocalDate.parse("2026-12-14"), notes)

    @Test
    fun findingAnEntry() {
        fun found(search: String) = view(SampleHistory.journal, notes = SampleHistory.notes).found(search)?.map { it.id }
        assertEquals("nothing searched for", listOf("walk", "film", "soup", "year"), found("  "))
        assertEquals("every word, in any order and case", listOf("year"), found("recipe\t SOUP"))
        assertEquals("newest first", listOf("soup", "year"), found("soup"))
        assertEquals("in its key points", listOf("walk"), found("wants fewer"))
        assertEquals(emptyList<String>(), found("penguin"))
        assertEquals("what was typed and said at check-ins too, among them", listOf("walk", "called", "wrote", "loose"), found("landlord"))
        assertEquals(listOf("called"), found("Thursday landlord"))
        assertNull("they aren't here", view(null, notes = SampleHistory.notes).found("soup"))
        assertEquals("only the notes aren't", listOf("walk"), view(SampleHistory.journal).found("landlord")?.map { it.id })
        assertTrue(finds("", listOf("Bread.")) && finds(" bread ", listOf("Bread.")) && !finds("bread soup", listOf("Bread.")))
    }

    @Test
    fun aDaysJournalIsTheOneHere() {
        val film = SampleHistory.journal.first { it.id == "film" }
        val lunch = entry("lunch", "2026-12-12", "2026-12-12T17:00:00Z", 5.0, "Lunch.")
        val day = pastDay("2026-12-12", journal = listOf(film.copy(text = "Film nite."), film.copy(id = "gone")))
        fun of(journal: List<JournalEntry>?) = view(journal, day).day(day.date)!!.journal
        assertEquals("corrected, deleted and added since, oldest first", listOf(lunch, film), of(listOf(film, lunch)))
        assertEquals("the day's own, until the journal is here", day.journal, of(null))
    }

    @Test
    fun theJournalAsItsKept() {
        val (walk, film, soup) = SampleHistory.journal
        val kept = KeptJournal(1, listOf(walk, soup))
        assertEquals("newest first", listOf(walk, film, soup), kept.with(film).entries)
        val fixed = walk.copy(text = "Slept better.")
        assertEquals("in its place", listOf(fixed, soup), kept.with(fixed).entries)
        assertEquals(listOf(soup), kept.without("walk").entries)
    }

    @Test
    fun aCheckinNotesClipThatsKeptOrDeleted() {
        val (called, wrote, loose) = SampleHistory.notes
        val kept = KeptJournal(1, SampleHistory.journal, listOf(called, wrote, loose))
        val clip = called.clips.single().copy(kept = true, deleteAfter = null)
        assertEquals(listOf(called.copy(clips = listOf(clip)), wrote, loose), kept.withClip(clip.id, clip).notes)
        assertEquals("its words stay", listOf(called.copy(clips = emptyList()), wrote, loose), kept.withClip(clip.id, null).notes)
        assertEquals("one that was never saved is only its recording", listOf(called, wrote), kept.withClip(loose.id, null).notes)
        assertEquals("a file from before", KeptJournal(1, emptyList()), CairnJson.decodeFromString(KeptJournal.serializer(), """{"at":1,"entries":[]}"""))
    }

    @Test
    fun aClipThatsKeptOrDeleted() {
        val day = pastDay("2026-12-12", checkins = listOf(checkin("2026-12-12", 2).copy(clips = listOf(clip("a", 3.0, days = 2.0), clip("b", 4.0))), checkin("2026-12-12", 4, Slot.MORNING)))
        val days = listOf(pastDay("2026-12-11", checkins = listOf(checkin("2026-12-11", 3))), day)
        fun after(change: AudioClip?) = withClip(days, "a", change).also { assertEquals(days.first(), it.first()) }.last().checkins.map { it.clips }
        assertEquals(listOf(listOf(clip("a", 3.0), clip("b", 4.0)), emptyList()), after(clip("a", 3.0)))
        assertEquals(listOf(listOf(clip("b", 4.0)), emptyList()), after(null))
    }

    @Test
    fun howLongAClipStays() {
        fun said(until: String?) = keepText(clip("a", 3.0).copy(kept = until == null, deleteAfter = until), Instant.parse("2026-12-14T20:00:00Z"))
        assertNull(said(null))
        assertEquals(
            listOf("Goes in 5 days", "Goes in 2 days", "Goes tomorrow", "Goes tomorrow"),
            listOf("2026-12-19T19:00:00Z", "2026-12-15T21:00:00Z", "2026-12-15T19:00:00Z", "2026-12-14T03:00:00Z").map(::said),
        )
    }

    private fun op(id: String, kind: String, date: String, basic: String? = null, checkin: String? = null, body: String) = QueuedOp(id, kind, basicId = basic, checkinId = checkin, date = date, body = body)
    private fun mood(id: String, checkin: String, date: String, mood: Int) = op(id, "mood", date, checkin = checkin, body = """{"mood":$mood}""")
    private fun tick(id: String, basic: String, date: String, done: Boolean) = op(id, "basic", date, basic = basic, body = """{"logical_date":"$date","done":$done,"at":"2026-12-14T20:00:00Z"}""")

    @Test
    fun whatWasChangedHereShows() {
        val days = listOf(
            pastDay("2026-12-13", checkins = listOf(checkin("2026-12-13", 2, id = "a"), checkin("2026-12-13", null, Slot.LATE_NIGHT, id = "b"))),
            pastDay("2026-12-14", basics = listOf("teeth", "walk"), done = listOf("walk")),
        )
        val basics = listOf("teeth", "walk", "new").map(::basic)
        val (sunday, monday) = withChanges(
            days,
            listOf(
                mood("1", "a", "2026-12-13", 4),
                mood("2", "gone", "2026-12-13", 1),
                tick("3", "teeth", "2026-12-14", true),
                tick("4", "new", "2026-12-14", true),
                tick("5", "walk", "2026-12-14", false),
                tick("6", "teeth", "2026-12-01", true),
            ),
            basics,
        )
        assertEquals(listOf(4, null), sunday.checkins.map { it.mood })
        assertEquals("in their set order", listOf("teeth", "new"), monday.basicIdsDone)
        assertEquals("one that's ticked was there", listOf("teeth", "walk", "new") to 3, monday.basicIds to monday.basicsTotal)
    }

    @Test
    fun aLaterChangeReplacesAnEarlierOne() {
        val first = mood("1", "a", "2026-12-13", 4)
        val other = tick("2", "teeth", "2026-12-13", true)
        val ops = listOf(first, other, mood("3", "a", "2026-12-13", 5), tick("4", "teeth", "2026-12-12", true)).fold(emptyList<QueuedOp>()) { all, op -> Past.changed(all, op) }
        assertEquals(listOf("2", "3", "4"), ops.map { it.id })
    }

    @Test
    fun withoutWorkEvents() {
        fun event(id: String, work: Boolean) = CalendarEvent(id, "home", id, allDay = false, busyOnly = work, work = work, start = "2026-12-14T15:00:00Z", end = "2026-12-14T16:00:00Z", htmlLink = null, editable = false, recurring = false)
        val day = pastDay("2026-12-14", events = HistoryDayEvents(3, 150, HistoryDayEventsWithoutBusy(1, 30)), eventList = listOf(event("Busy", true), event("Dentist", false), event("Busy", true)))
        assertEquals(1 to listOf("Dentist"), day.withoutWork().run { events?.count to eventList?.map { it.title } })
        val old = pastDay("2026-08-01", events = HistoryDayEvents(3, 150, null))
        assertEquals("only a count from then, which stays", old, old.withoutWork())
    }
}
