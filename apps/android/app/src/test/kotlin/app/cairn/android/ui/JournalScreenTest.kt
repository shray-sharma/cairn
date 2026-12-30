package app.cairn.android.ui

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.SampleHistory
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.api.model.Slot
import app.cairn.android.clip
import app.cairn.android.entry
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.note
import app.cairn.android.typed
import app.cairn.android.voice.Heard
import app.cairn.android.voice.Sound
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config

/** The journal: its tab, the edit page, a day's own entries and clips, and the recorder. */
class JournalScreenTest : HistoryTab() {
    private fun list(status: TodayStatus = TodayStatus()) {
        tab = Tab.JOURNAL
        history(status)
    }

    @Test
    fun theEntries() {
        list()
        picture("journal")
        assertTrue(texts().toString(), texts().containsAll(listOf("Mon, Dec 14 · 9:30 AM", "Sat, Dec 12 · 11:48 PM", "Slept better after the walk.")))
        assertFalse("the journal is always whole", shows("30 days"))
        tap("Settings")
        tap("Record")
        tap("Write")
        assertEquals(listOf("settings", "record", "write"), did)
        did.clear()
        tap("Show transcript")
        assertTrue(texts().any { it.startsWith("Okay, so I slept better") } && !shows("Slept better after the walk."))
        tap("Show key points")
        assertTrue(shows("Slept better after the walk."))

        // The first card's.
        tap("More")
        picture("journal-menu")
        tap("Re-transcribe")
        tap("More")
        tap("Delete")
        assertEquals("not before it's asked", listOf("retranscribe walk"), did)
        picture("journal-delete")
        tap("No")
        tap("More")
        tap("Delete")
        tap("Yes")
        assertEquals(listOf("retranscribe walk", "delete walk"), did)
        journal = journal.copy(deleting = setOf("walk"))
        settle()
        assertTrue(shows("Deleting…"))
        entries = entries!!.drop(1)
        journal = journal.copy(deleting = emptySet())
        settle()
        assertFalse(shows("Slept better after the walk."))
    }

    @Test
    fun searching() {
        list()
        type(SEARCH, "SOUP  half")
        assertTrue("any case, and every word", shows("The soup worked with half the salt.") && !shows("Mon, Dec 14 · 9:30 AM"))
        tap("More")
        assertFalse("one put right by hand would be lost", shows("Re-transcribe"))
        back()
        type(SEARCH, "landlord")
        assertTrue("in the key points too", shows("Slept better after the walk."))
        type(SEARCH, "penguin")
        assertTrue(shows("No matches"))
        tap("Clear")
        assertTrue(texts().toString(), shows("Mon, Dec 14 · 9:30 AM") && shows("Sat, Dec 12 · 11:48 PM"))
        type(SEARCH, "quiet end")
        assertTrue("the year, when it isn't this one", shows("Tue, Dec 30, 2025 · 3:00 PM"))
    }

    /** What was typed or said at check-ins is found with the entries. */
    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun searchingCheckinNotes() {
        list()
        assertFalse("only entries without a search", texts().any { "check-in ·" in it })
        type(SEARCH, "landlord")
        picture("journal-search")
        val said = texts()
        assertTrue(said.toString(), said.containsAll(listOf("Evening check-in · Fri, Dec 11", "Goes in 4 days", "Afternoon check-in · Tue, Dec 8", "Not saved to a check-in · Mon, Dec 7", "Goes tomorrow", "Good")))
        assertEquals("newest first", listOf("Mon, Dec 14 · 9:30 AM", "Evening check-in · Fri, Dec 11", "Afternoon check-in · Tue, Dec 8"), said.filter { "Dec 14 ·" in it || "check-in ·" in it }.dropLast(1))
        assertEquals("nothing to play in the typed one", 3, said.count { it == "Play" })

        type(SEARCH, "thursday")
        tap("Play")
        tap("Keep")
        tap("Delete")
        assertTrue(shows("Delete the recording?"))
        tap("Yes")
        assertEquals(listOf("play called-1", "keep called-1 true", "delete clip called-1"), did)
        notes = notes!!.map { it.copy(clips = emptyList()) }
        settle()
        assertTrue("its words stay", shows("Evening check-in · Fri, Dec 11") && !shows("Play") && !shows("Keep"))
    }

    @Test
    @Config(qualifiers = "w360dp-h1300dp-xhdpi", fontScale = 1.5f)
    fun searchingCheckinNotesInLargeText() {
        list()
        picture("journal-search-hint-large-text")
        type(SEARCH, "landlord")
        picture("journal-search-large-text")
    }

    /** One note said in two recordings, and one with more to say than fits. */
    @Test
    @Config(qualifiers = "w360dp-h1100dp-xhdpi")
    fun longerCheckinNotes() {
        val long = "Slow start, but the walk at lunch helped. The heron was there again, on the same post, and I stood and watched it for a while. I want to do that more, and leave the phone at home when I do."
        notes = listOf(
            note("two", "2026-12-11", Slot.EVENING, 5, "The heron was back, and it stayed until the rain came.", clip("two-1", 4.0, days = 3.5), clip("two-2", 65.0)),
            note("long", "2025-12-10", Slot.LATE_NIGHT, 2, long),
        )
        list()
        type(SEARCH, "heron")
        picture("journal-search-longer")
        assertTrue("the year, when it isn't this one", shows("Late night check-in · Wed, Dec 10, 2025"))
        tap("Show all")
        assertTrue(shows("Show less"))
    }

    /** From an app that didn't keep them, until the server is asked. */
    @Test
    fun checkinNotesThatArentHere() {
        notes = null
        list()
        val missing = "Check-in notes aren't on this phone yet"
        assertFalse("it doesn't matter without a search", shows(missing))
        type(SEARCH, "landlord")
        picture("journal-search-without-notes")
        assertTrue(shows(missing) && shows("Slept better after the walk."))
        // No entry yet, but there are notes.
        entries = emptyList()
        notes = SampleHistory.notes
        settle()
        assertTrue(!shows(missing) && shows("Afternoon check-in · Tue, Dec 8"))
        // The last one is deleted: what's searched for can still be changed.
        notes = emptyList()
        settle()
        assertTrue(shows("No matches"))
        tap("Clear")
        assertTrue(shows("No entries") && !shows(SEARCH))
    }

    @Test
    @Config(qualifiers = "w360dp-h1300dp-xhdpi")
    fun entriesThatArentDone() {
        entries = listOf(
            entry("new", "2026-12-14", "2026-12-14T19:30:00Z", 754.0, "", status = JournalEntry.Status.TRANSCRIBING),
            entry("failed", "2026-12-14", "2026-12-14T18:00:00Z", 40.0, "", status = JournalEntry.Status.FAILED),
            entry("silent", "2026-12-13", "2026-12-13T18:00:00Z", 3.0, ""),
        )
        // After midnight it's still that evening's.
        journal = JournalState(
            waiting = listOf(WaitingEntry("waiting", "2026-12-14T06:10:00Z", 1801.0)),
            heard = mapOf("new" to Heard(Sound.PLAYING, 310.0), "failed" to Heard(at = 12.0)),
            problems = mapOf("failed" to "Can't reach Cairn"),
        )
        list(TodayStatus(sync = "Can't reach Cairn. Last synced 8:40 AM."))
        picture("journal-states")
        assertTrue(
            texts().toString(),
            texts().containsAll(listOf("Waiting to upload", "Sun, Dec 13 · 1:10 AM", "Transcribing…", "Couldn't transcribe it", "No words were heard", "5:10 / 12:34", "Can't reach Cairn")),
        )
        tap("Pause")
        tap("Try again")
        assertEquals(listOf("play new", "retranscribe failed"), did)
        tap("More")
        tap("Delete")
        tap("Yes")
        assertEquals("the one waiting is first", "delete waiting waiting", did.last())
        type(SEARCH, "anything")
        assertFalse("it has no words to find yet", shows("Waiting to upload"))
    }

    /** Typed ones have no recording. */
    @Test
    @Config(qualifiers = "w360dp-h1300dp-xhdpi")
    fun typedEntries() {
        val long = "Walked along the canal before work and it was the first morning this week that felt slow. The heron was there again, on the same post, and I stood and watched it for a while. " +
            "I want to do that more, and leave the phone at home when I do. The rest of the day was meetings."
        val (walk, _, soup) = SampleHistory.journal
        entries = listOf(
            typed("heron", "2026-12-14", "2026-12-14T18:30:00Z", long, listOf("Walked along the canal before work.", "Wants more mornings without the phone, like this one.")),
            walk,
            typed("bread", "2026-12-13", "2026-12-13T18:00:00Z", "The bread rose this time."),
            soup,
        )
        journal = JournalState(waiting = listOf(WaitingEntry("w", "2026-12-14T19:30:00Z", 0.0, long)))
        list()
        picture("journal-typed", typed = long)
        assertEquals("only the spoken ones", 2, texts().count { it == "Play" })
        tap("Show all")
        assertTrue(shows("Show less"))
        tap("Show text")
        assertTrue(shows(long) && shows("Show key points"))

        type(SEARCH, "heron post")
        assertTrue("one that waits is found by its text", shows("Waiting to upload") && texts().count { it == long } == 2)
        type(SEARCH, "bread")
        assertFalse(shows("Waiting to upload"))
        tap("More")
        assertFalse(shows("Re-transcribe"))
        back()
        tap("Edit")
        assertTrue(shows("Entry") && !shows("Transcript") && !shows("Play"))
        type("Entry", "The bread rose.")
        tap("Save")
        assertEquals(listOf("""save bread {"text":"The bread rose."}"""), did)
        journal = journal.copy(correction = null)
        settle()
        type(SEARCH, "")
        tap("More")
        tap("Delete")
        tap("Yes")
        assertEquals("delete waiting w", did.last())

        // Only that one, and nothing from the server yet.
        entries = emptyList()
        settle()
        type(SEARCH, "heron")
        assertTrue(shows("Waiting to upload"))
    }

    /** From the phone to the server it's the same card in the same place. */
    @Test
    fun oneThatWasJustUploaded() {
        val text = "The bread rose this time."
        journal = JournalState(waiting = listOf(WaitingEntry("bread", "2026-12-14T19:30:00Z", 0.0, text)))
        list()
        assertTrue(shows("Waiting to upload") && shows(text))
        entries = listOf(typed("bread", "2026-12-14", "2026-12-14T19:30:00Z", text)) + SampleHistory.journal
        settle()
        assertEquals("never twice", 1, texts().count { it == text })
        journal = JournalState()
        settle()
        assertTrue(shows(text) && !shows("Waiting to upload"))
    }

    @Test
    fun beforeItsHere() {
        entries = null
        list()
        assertTrue(shows("Loading…"))
        failed = true
        settle()
        assertTrue(shows("Not on this phone"))
        entries = emptyList()
        settle()
        assertTrue(shows("No entries"))
    }

    /** Where the server can download voice, and there's nothing yet to show what the journal is. */
    @Test
    fun voiceCanBeTurnedOn() {
        entries = emptyList()
        notes = emptyList()
        source = source.copy(extras = source.extras.copy(voice = false))
        onVoice = { did += "voice" }
        list()
        picture("journal-turn-on-voice")
        assertTrue(shows("No entries") && shows("Write"))
        tap("Turn on voice")
        assertEquals(listOf("voice"), did)

        fun offered() = settle().let { shows("Turn on voice") }
        journal = JournalState(waiting = listOf(WaitingEntry("w", "2026-12-14T19:30:00Z", 0.0, "The bread rose.")))
        assertFalse("not with an entry", offered())
        journal = JournalState()
        entries = SampleHistory.journal
        assertFalse(offered())
        entries = null
        assertFalse("nor before they're here", offered())
        entries = emptyList()
        assertTrue(offered())
        onVoice = null
        assertFalse("it can't be downloaded there", offered())
        onVoice = {}
        source = source.copy(extras = source.extras.copy(voice = true))
        assertFalse("it's on", offered())
    }

    /** It's kept all the same, and becomes text once there's voice. */
    @Test
    fun aRecordingWithoutVoice() {
        entries = listOf(
            entry("failed", "2026-12-14", "2026-12-14T18:00:00Z", 40.0, "", status = JournalEntry.Status.FAILED),
            entry("said", "2026-12-13", "2026-12-13T18:00:00Z", 9.0, "The bread rose this time."),
        )
        source = source.copy(extras = source.extras.copy(voice = false))
        list()
        picture("journal-without-voice")
        assertTrue(shows("Voice is off, so there's no text yet") && !shows("Couldn't transcribe it"))
        assertFalse(shows("Try again"))
        tap("Play")
        assertEquals(listOf("play failed"), did)
        tap("More")
        assertTrue(shows("Delete") && !shows("Re-transcribe"))
        back()

        entries = listOf(entry("failed", "2026-12-14", "2026-12-14T18:00:00Z", 40.0, "", status = JournalEntry.Status.TRANSCRIBING))
        source = source.copy(extras = source.extras.copy(voice = true))
        settle()
        assertTrue("it was turned on", shows("Transcribing…"))
    }

    @Test
    fun skippingAlong() {
        list()
        tap("Position", 0.5f)
        scrub("Position", 0.1f, 0.75f) {
            assertEquals("not until it lets go", 1, did.size)
            assertTrue(texts().toString(), shows("3:09 / 4:12"))
        }
        assertEquals(listOf("seek walk 126", "seek walk 189"), did)
        tap("Play")
        journal = journal.copy(heard = mapOf("walk" to Heard(Sound.LOADING)))
        settle()
        assertTrue("fetching it takes a while", shows("Loading…") && shows("Pause"))
        val before = left
        tab = Tab.HISTORY
        settle()
        assertEquals("out of view", before + 1, left)
    }

    /** A tab that's only looked at doesn't stop what's playing, but leaving does. */
    @Test
    fun swipingAwayFromAPlayer() {
        list()
        journal = journal.copy(heard = mapOf("walk" to Heard(Sound.PLAYING)))
        settle()
        val before = left
        slide("Journal", dp = -100, slowly = true)
        slide("Journal", dp = 100, slowly = true)
        assertEquals(before, left)
        slide("Journal", dp = -250)
        assertEquals(listOf("tab HISTORY"), did)
        assertEquals("out of view", before + 1, left)
        slide("LAST WEEK", dp = 250)
        slide("Slept better after the walk.", dp = 250)
        assertEquals(listOf("tab HISTORY", "tab JOURNAL", "tab CALENDAR"), did)
    }

    @Test
    fun noSwipingOutOfAnEntrysText() {
        list()
        type(SEARCH, "soup half")
        tap("Edit")
        slide("Wed, Dec 9 · 6:15 PM", dp = -250)
        slide("Wed, Dec 9 · 6:15 PM", dp = 250)
        assertTrue(did.isEmpty() && shows("The soup worked with half the salt."))
        type("Transcript", "The stew")
        // Changed, so it stays while another tab is open, and shows again as that one is left.
        tap("History")
        did.clear()
        journal = journal.copy(correction = null)
        settle()
        slide("LAST WEEK", dp = 250)
        assertEquals(listOf("tab JOURNAL"), did)
        assertTrue("the search is still there", shows("soup half"))
    }

    @Test
    fun puttingItRight() {
        list()
        type(SEARCH, "soup half")
        tap("Edit")
        picture("journal-edit")
        assertTrue("what was heard", shows("The soup worked with half the salt.") && shows("Wed, Dec 9 · 6:15 PM"))
        back()
        assertTrue("nothing changed, nothing asked. The search is still there", shows("soup half"))

        tap("Edit")
        type("Transcript", "The stew worked with half the salt.")
        back()
        picture("journal-edit-leaving")
        assertTrue(shows("Discard the changes?"))
        tap("No")
        tap("Save")
        assertEquals(listOf("""save soup {"text":"The stew worked with half the salt."}"""), did)
        journal = journal.copy(correction = journal.correction!!.copy(saving = false), problems = mapOf("soup" to "Can't reach Cairn"))
        settle()
        assertTrue("nothing typed is lost", shows("Can't reach Cairn") && shows("The stew worked with half the salt."))
        type("Transcript", " ")
        assertFalse("an entry has some text", canTap("Save"))
        back()
        tap("Yes")
        assertTrue(shows("soup half"))
    }

    private val points get() = journal.correction?.points

    /** Edit is for what's showing: the points while they do. */
    @Test
    fun puttingKeyPointsRight() {
        entries = listOf(
            SampleHistory.journal.first().copy(
                keyPoints = listOf(
                    "Slept better after the walk.",
                    "Call the landlord about the heater before Friday, and ask whether the bike can stay in the hall over the winter.",
                    "Wants fewer things at once in January.",
                ),
            ),
        )
        list()
        tap("Edit")
        assertFalse("nothing changed", canTap("Save"))
        assertFalse("the one to change is tapped first", focused("Key point 1 of 3"))
        picture("journal-points-edit")
        type("Key point 1 of 3", "Slept better after the walk.  ")
        assertFalse("spaces don't count", canTap("Save"))
        back()
        assertTrue("nor are they asked about", shows("Show transcript"))

        tap("Edit")
        type("Key point 1 of 3", "Slept well after the walk. ")
        back()
        assertTrue(shows("Discard the changes?"))
        tap("No")
        tap("Save")
        val sent = "save walk {\"key_points\":[\"Slept well after the walk.\",\"${entries!![0].keyPoints!![1]}\",\"Wants fewer things at once in January.\"]}"
        assertEquals(listOf(sent), did)
        assertFalse("nothing typed while it's saving", canType("Key point 1 of 3") || canTap("Save"))
        journal = journal.copy(correction = journal.correction!!.copy(saving = false), problems = mapOf("walk" to "Can't reach Cairn"))
        settle()
        assertTrue("nothing typed is lost", shows("Can't reach Cairn") && shows("Slept well after the walk. ") && canType("Key point 1 of 3") && canTap("Save"))
        journal = JournalState()
        settle()

        tap("Show transcript")
        tap("Edit")
        assertTrue("its text, while that shows", shows("Transcript") && points == null)
    }

    @Test
    fun keyPointsAreAList() {
        list()
        tap("Edit")
        tap("Key point 1 of 3")
        focusWindow()
        assertTrue(focused("Key point 1 of 3"))
        enter("Key point 1 of 3", "Slept better".length)
        assertEquals(listOf("Slept better", " after the walk."), points!!.take(2))
        assertTrue("the cursor goes along", focused("Key point 2 of 4") && cursor("Key point 2 of 4") == 0)
        backspace()
        assertEquals("one again", SampleHistory.journal.first().keyPoints, points)
        assertTrue(focused("Key point 1 of 3") && cursor("Key point 1 of 3") == "Slept better".length)
        assertFalse("as it was", canTap("Save"))
        backspace()
        assertEquals("inside a point it's the field's own", "Slept bette after the walk.", points!![0])

        // Pasted lines are points too, and blank ones go.
        type("Key point 3 of 3", "Smaller January.\r\n\nCall Sam.")
        assertEquals(listOf("Smaller January.", "", "Call Sam."), points!!.drop(2))
        assertTrue(focused("Key point 5 of 5") && cursor("Key point 5 of 5") == "Call Sam.".length)
        tap("Save")
        assertEquals(listOf("""save walk {"key_points":["Slept bette after the walk.","Call the landlord about the heater before Friday.","Smaller January.","Call Sam."]}"""), did)
    }

    @Test
    fun noKeyPointsLeft() {
        list()
        tap("Edit")
        for (n in 1..3) type("Key point $n of 3", " ")
        tap("Save")
        assertEquals("the entry shows its text then", listOf("""save walk {"key_points":[]}"""), did)
        entries = entries!!.map { it.copy(keyPoints = null) }
        journal = JournalState()
        settle()
        assertTrue(texts().any { it.startsWith("Okay, so I slept better") })
    }

    /** What the server takes: 50 points of 500 characters. */
    @Test
    fun asManyAsFit() {
        list()
        tap("Edit")
        val before = points
        type("Key point 1 of 3", "a\n".repeat(48) + "a")
        type("Key point 1 of 3", "a".repeat(501))
        assertEquals("neither is taken", before, points)
        type("Key point 1 of 3", "a\n".repeat(47) + "a".repeat(500))
        assertEquals(50, points!!.size)
        assertTrue("the one with the cursor is scrolled to", inView("Key point 48 of 50"))
        assertFalse(inView("Key point 1 of 50"))
    }

    @Test
    @Config(fontScale = 1.3f)
    fun keyPointsInLargeText() {
        list()
        tap("Edit")
        type("Key point 3 of 3", "Wants fewer things at once in January, and one evening a week with nothing planned.")
        picture("journal-points-edit-large-text")
    }

    @Test
    @Config(qualifiers = "w360dp-h1500dp-xhdpi")
    fun aDaysOwn() {
        past = past.copy(
            days = past.days.map { day ->
                if (day.logicalDate != "2026-12-12") return@map day
                val (morning, afternoon) = day.checkins
                day.copy(checkins = listOf(morning.copy(clips = listOf(clip("slept", 34.0, days = 4.5))), afternoon.copy(note = "Better after lunch.", clips = listOf(clip("lunch", 8.0)))) + day.checkins.drop(2))
            },
        )
        journal = JournalState(waiting = listOf(WaitingEntry("late", "2026-12-13T06:30:00Z", 20.0)))
        spot = spot.copy(open = LocalDate.parse("2026-12-12"))
        history()
        picture("day-journal")
        assertTrue(texts().toString(), texts().containsAll(listOf("JOURNAL", "11:48 PM", "1:30 AM", "Waiting to upload", "Goes in 5 days")))
        tap("Keep")
        tap("✓ Keep")
        tap("Delete")
        assertTrue(shows("Delete the recording?"))
        tap("Yes")
        assertEquals(listOf("keep slept true", "keep lunch false", "delete clip slept"), did)
        tap("Edit")
        assertEquals("film", journal.correction?.entry?.id)
        back()
        assertTrue("back at the day", shows("CHECK-INS"))
    }

    @Test
    fun recording() {
        val levels = List(LEVELS) { n -> ((n * 7) % 10) / 10f }
        var ended = ""
        show { RecordingPage(754, levels, null, on = true, silent = false, onBack = { ended += "back " }, onSave = { ended += "save " }, onDiscard = { ended += "discard " }, onWrite = { ended += "write " }) }
        picture("recording")
        assertTrue(texts().toString(), texts().containsAll(listOf("12:34", "Recording", "Stops by itself at 30 minutes.")))
        tap("Discard")
        picture("recording-discard")
        assertEquals("not before it's asked", "", ended)
        tap("No")
        tap("Stop and save")
        tap("Discard")
        tap("Yes")
        assertEquals("save discard ", ended)
        tap("No")
        tap("Type instead")
        assertTrue("it asks too", shows("Discard the recording?") && ended == "save discard ")
        tap("Yes")
        assertEquals("save discard write ", ended)
    }

    /** The line takes the other one's place, so nothing moves. */
    @Test
    fun recordingNothing() {
        fun page() = show { RecordingPage(42, List(LEVELS) { 0f }, null, on = true, silent = true, onBack = {}, onSave = {}, onDiscard = {}, onWrite = {}) }
        page()
        picture("recording-no-sound")
        assertTrue(shows("No sound from the microphone") && !shows("Stops by itself at 30 minutes."))
        assertTrue("it's saved as before", canTap("Stop and save"))
        RuntimeEnvironment.setFontScale(2f)
        page()
        picture("recording-no-sound-largest-text")
    }

    @Test
    fun recordingFor3Seconds() {
        var ended = ""
        show { RecordingPage(3, List(LEVELS) { 0f }, null, on = true, silent = false, onBack = {}, onSave = {}, onDiscard = { ended += "discard " }, onWrite = { ended += "write " }) }
        tap("Discard")
        tap("Type instead")
        assertEquals("nothing to ask about yet", "discard write ", ended)
        show { RecordingPage(0, List(LEVELS) { 0f }, "Microphone access is off", on = false, silent = false, onBack = {}, onSave = {}, onDiscard = {}, onWrite = { ended = "write" }) }
        assertFalse(shows("Stop and save") || shows("0:00") || shows("Discard"))
        picture("recording-off")
        tap("Type instead")
        assertEquals("write", ended)
    }

    private val thoughts = "Walked along the canal before work. The heron was there again, on the same post.\n\nI want to do that more, and leave the phone at home when I do."
    private var text: String? by mutableStateOf(null)
    private var closed = ""

    private fun openWriting() = show { WritingPage(text, { text = it }, onSave = { closed += "save " }, onDiscard = { closed += "discard " }) }

    @Test
    fun writing() {
        openWriting()
        focusWindow()
        assertFalse("until what was typed before is here", shows("Journal entry") || canTap("Save"))
        back()
        assertEquals("discard ", closed)
        text = ""
        settle()
        assertTrue("the keyboard is up", focused("Journal entry"))
        type("Journal entry", "  ")
        assertFalse("an entry has some text", canTap("Save"))
        back()
        assertEquals("nothing to ask about", "discard discard ", closed)
        closed = ""

        type("Journal entry", thoughts)
        picture("writing", typed = thoughts)
        type("Journal entry", "a".repeat(100_001))
        assertEquals("no more than an entry can have", thoughts, text)
        tap("Save")
        tap("Back")
        picture("writing-leaving", typed = thoughts)
        assertTrue(shows("Discard the entry?"))
        back()
        assertFalse("Back answers No", shows("Discard the entry?"))
        tap("Back")
        tap("No")
        assertEquals("save ", closed)
        tap("Back")
        tap("Yes")
        assertEquals("save discard ", closed)
    }

    @Test
    fun saved() {
        show { JournalSaved { closed += "closed " } }
        assertEquals("", texts().filter { it != "Back" && it != "Journal" && it != "Saved" }.joinToString())
        repeat(2) { settle() }
        assertEquals("by itself", "closed ", closed)
    }

    /** Friends' phones are wider. */
    @Test
    @Config(qualifiers = "w393dp-h852dp-xhdpi")
    fun onAWiderPhone() {
        list()
        picture("journal-393", typed = "Call the landlord about the heater before Friday.")
    }

    @Test
    @Config(qualifiers = "w412dp-h915dp-xhdpi")
    fun onTheWidestPhone() {
        entries = SampleHistory.journal.dropLast(1)
        list()
        picture("journal-412", typed = "Call the landlord about the heater before Friday.")
    }

    @Test
    @Config(qualifiers = "w360dp-h800dp-xhdpi", fontScale = 1.5f)
    fun largeText() {
        entries = SampleHistory.journal.drop(1)
        list()
        picture("journal-large-text")
        tap("Edit")
        type("Transcript", "Film night was good.")
        back()
        picture("journal-edit-large-text")
        show { RecordingPage(754, List(LEVELS) { 0.3f }, null, on = true, silent = false, onBack = {}, onSave = {}, onDiscard = {}, onWrite = {}) }
        picture("recording-buttons-large-text")
        tap("Discard")
        picture("recording-large-text")
        text = thoughts
        openWriting()
        tap("Back")
        picture("writing-large-text")
    }
}
