package app.cairn.android.ui

import app.cairn.android.SampleHistory
import app.cairn.android.checkin
import app.cairn.android.data.KeptHistory
import app.cairn.android.history.HistoryPart
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.Measure
import app.cairn.android.history.PastDays
import app.cairn.android.history.Range
import app.cairn.android.pastDay
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

class HistoryScreenTest : HistoryTab() {
    private fun days(count: Int) = PastDays().with(SampleHistory.kept(count))

    private fun open(day: String) {
        spot = spot.copy(open = LocalDate.parse(day))
        history()
    }

    @Test
    fun theDays() {
        history()
        picture("history")
        assertTrue(texts().toString(), texts().containsAll(listOf("THIS WEEK", "Today", "LAST WEEK", "Sat, Dec 12", "3 of 4 basics", "2 tasks", "2 events", "4h 45m of screen time")))
        assertTrue("its moods too", texts().containsAll(listOf("Bad", "Meh", "Good")))
        assertFalse("the journal has a tab of its own", shows("New journal entry") || opens("Edit"))
        tap("Settings")

        openDay("Sat, Dec 12")
        assertEquals(LocalDate.parse("2026-12-12"), spot.open)
        assertTrue("the page of that day", shows("CHECK-INS") && !shows("LAST WEEK"))
        back()
        assertTrue("back at the days", spot.open == null && shows("LAST WEEK"))
        back()
        assertEquals("and then at Today", listOf("settings", "tab TODAY"), did)
    }

    @Test
    fun readingTheChart() {
        history()
        // The third day from the end.
        tap("Mood", 0.93f)
        assertTrue(texts().toString(), shows("Sat, Dec 12") && shows("Meh · Bad to Good · 3 check-ins"))
        picture("history-picked")
        scrub("Mood", 0.9f, 0.55f) { picture("history-scrubbed") }
        assertTrue(texts().toString(), shows("Mon, Nov 30") || shows("Tue, Dec 1") || shows("Sun, Nov 29"))
        tap("Mood", 0.93f)
        tap("Mood", 0.93f)
        assertFalse("the same one again closes it", shows("Meh · Bad to Good · 3 check-ins"))
        tap("Mood", 0.93f)
        openDay("Meh · Bad to Good · 3 check-ins")
        assertEquals(LocalDate.parse("2026-12-12"), spot.open)
    }

    @Test
    fun anotherMeasure() {
        history()
        tap("Mood", 0.93f)
        tap("Shown under mood")
        picture("history-measures")
        tap("Basics")
        assertEquals(Measure.BASICS, spot.measure)
        assertTrue(texts().toString(), shows("3 of 4 basics"))
        picture("history-basics")
        tap("Shown under mood")
        back()
        assertFalse("closed without a choice", shows("Tasks done"))
    }

    @Test
    fun aLongerRange() {
        history()
        tap("Range")
        tap("90 days")
        assertEquals(Range.QUARTER, spot.range)
        assertTrue(shows("Loading…"))
        failed = true
        settle()
        assertTrue(shows("Not on this phone"))

        past = days(90)
        settle()
        assertTrue("over 45 days it's by week", shows("MOOD · WEEKLY AVERAGE"))
        tap("Mood", 0.5f)
        picture("history-weekly")
        assertTrue(texts().toString(), texts().any { it.endsWith("a day") } && texts().any { "days from" in it })
        openDay("Oct 26 – Nov 1")
        assertTrue("scrolls to that week", spot.open == null && shows("OCT 26 – NOV 1"))
        picture("history-week")
    }

    @Test
    @Config(qualifiers = "w360dp-h1200dp-xhdpi")
    fun whatGoesWithMood() {
        history()
        tap("Patterns")
        assertTrue("90 days, whatever the days show", spot.part == HistoryPart.PATTERNS && shows("90 days") && shows("Loading…"))
        past = days(90)
        settle()
        picture("patterns")
        assertTrue(texts().toString(), texts().any { it.startsWith("Brush teeth: ") } && texts().any { it.startsWith("Not enough days yet (10 each way): ") })
        assertTrue(texts().toString(), shows("Valheim") && shows("2 sessions · Worth it: 1 yes"))
        tap("Range")
        tap("30 days")
        assertEquals(listOf(Range.MONTH, Range.MONTH), listOf(spot.range, spot.compared))
        picture("patterns-few-days")
        past = PastDays().with(KeptHistory(1, listOf(pastDay(sample.date, checkins = listOf(checkin(sample.date, 4))))), whole = true)
        settle()
        assertTrue("today isn't over", shows("Not enough days yet"))
    }

    /** Between the parts, and back to the tab before. After Patterns there's nothing here. */
    @Test
    fun swiping() {
        history()
        slide("LAST WEEK", dp = -250)
        assertTrue(spot.part == HistoryPart.PATTERNS && selected("Patterns") && shows("90 days"))
        past = days(90)
        settle()
        slide("WHAT GOES WITH MOOD", dp = -250)
        assertTrue(selected("Patterns") && did.isEmpty())
        slide("WHAT GOES WITH MOOD", dp = 250)
        assertTrue(selected("Days"))
        slide("LAST WEEK", dp = 100)
        assertEquals(listOf("tab JOURNAL"), did)
        assertTrue(selected("Journal"))
        slide("Journal", dp = -250)
        tap("Patterns")
        slide("History", dp = 250)
        assertEquals("the title leaves it from any part", Tab.JOURNAL, tab)
    }

    @Test
    fun noSwipingOutOfADay() {
        open("2026-12-12")
        slide("CHECK-INS", dp = 250)
        slide("CHECK-INS", dp = -250)
        assertTrue(did.isEmpty() && shows("CHECK-INS"))
        back()
        assertTrue(spot.open == null && did.isEmpty())
        slide("History", dp = 250)
        assertEquals(listOf("tab JOURNAL"), did)
    }

    /** A finger on the chart picks a day, however far it goes. */
    @Test
    fun theChartKeepsItsSwipes() {
        history()
        scrub("Mood", 0.1f, 0.95f)
        scrub("Mood", 0.95f, 0.1f)
        assertTrue(did.isEmpty() && selected("Days"))
    }

    /** Opens what a row leads to, by one of the texts on it. */
    private fun openDay(text: String) = openRow(text, "Open")

    @Test
    fun emptyDays() {
        val none = SampleHistory.days(30).map { if (it.logicalDate in "2026-11-26".."2026-12-10") pastDay(it.logicalDate) else it }
        past = PastDays().with(KeptHistory(1, none))
        entries = emptyList()
        history()
        assertTrue(texts().toString(), shows("Nov 26 – Dec 10 · Nothing recorded"))
        picture("history-gap")
        past = PastDays().with(KeptHistory(1, emptyList()), whole = true)
        spot = HistorySpot(range = Range.ALL)
        settle()
        assertTrue(shows("Nothing recorded yet"))
    }

    @Test
    fun notReached() {
        failed = true
        history(TodayStatus(sync = "Can't reach Cairn. Last synced 8:40 AM."))
        assertTrue("what's here still shows", shows("Can't reach Cairn. Last synced 8:40 AM.") && shows("LAST WEEK"))
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun aDay() {
        open("2026-12-12")
        picture("day")
        assertFalse("work is left out", shows("Busy"))
        tap("Show work")
        assertTrue(shows("Busy") && shows("Hide work"))
        tap("Valheim 1h 22m")
        assertTrue(texts().toString(), shows("1:00 PM") && shows("47m · Worth it: Yes"))
        picture("day-work-and-sessions")
        tap("Go outside")
        assertEquals(listOf("basic 2026-12-12 outside true"), did)
    }

    @Test
    fun aMoodThatWasWrong() {
        open("2026-12-12")
        openRow("Morning", "Change mood")
        picture("day-mood")
        tap("Bad")
        assertEquals("the one it has already", emptyList<String>(), did)
        openRow("Morning", "Change mood")
        tap("Great")
        assertEquals(listOf("mood 2026-12-12 2026-12-12-morning 5"), did)
        assertFalse("closed", shows("Cancel"))
        assertFalse("nothing to correct", opensAs("Late night", "Change mood"))
    }

    @Test
    fun anOlderDay() {
        open("2026-12-01")
        picture("day-imported")
        assertTrue(texts().toString(), texts().containsAll(listOf("FROM DAYLIO", "FROM FINCH", "Drink water · Read")))
        assertFalse(shows("CHECK-INS") || shows("BASICS"))
        spot = spot.copy(open = LocalDate.parse("2026-11-28"))
        settle()
        assertFalse("its basics can't be ticked any more", opens("Brush teeth"))
        assertTrue(texts().toString(), texts().any { it.startsWith("Brush teeth") || it.startsWith("Stretch") || it.startsWith("Go outside") })
    }

    /** Its numbers are on one line beside its faces, and a fifth face doesn't push them to a second. */
    @Test
    fun aFullDay() {
        val days = SampleHistory.days(30)
        val full = days.first { it.logicalDate == "2026-12-12" }.run {
            copy(
                checkins = checkins.filter { it.mood != null }.let { it + it.take(2) },
                basicsDone = List(8) { "Basic ${it + 1}" },
                basicsTotal = 9,
                tasksDone = List(12) { tasksDone.first() },
                screenTime = screenTime?.copy(games = 24_000),
            )
        }
        past = PastDays().with(KeptHistory(1, days.map { if (it.logicalDate == full.logicalDate) full else it }))
        history()
        assertTrue(texts().toString(), shows("8 of 9 basics") && shows("12 tasks") && shows("2 events") && shows("+2"))
        assertEquals(bounds("Sun, Dec 13").height, bounds("Sat, Dec 12").height, 0.5f)
        picture("history-full-day")
    }

    @Test
    fun aDayWithNothing() {
        past = PastDays().with(KeptHistory(1, SampleHistory.days(30).dropLast(1) + pastDay(sample.date)))
        open(sample.date)
        assertTrue("its basics can still be ticked", shows("None answered") && opens("Brush teeth"))
        assertFalse(shows("EVENTS") || shows("DONE") || shows("GAMES"))
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        history()
        tap("Mood", 0.93f)
        picture("history-large-text")
        spot = spot.copy(open = LocalDate.parse("2026-12-12"))
        settle()
        picture("day-large-text")
        past = days(90)
        spot = HistorySpot(HistoryPart.PATTERNS)
        settle()
        picture("patterns-large-text")
    }

    /** The range goes under the parts. Without days: Android 12 draws their spaced titles a little elsewhere. */
    @Test
    fun largestText() {
        RuntimeEnvironment.setFontScale(2f)
        past = PastDays()
        history()
        picture("history-largest-text")
    }
}
