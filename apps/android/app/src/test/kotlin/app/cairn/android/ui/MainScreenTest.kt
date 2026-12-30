package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import app.cairn.android.Sample
import app.cairn.android.settings.EVERYTHING
import app.cairn.android.settings.LocalExtras
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.robolectric.RuntimeEnvironment

/** The tab bar, and going from tab to tab. */
class MainScreenTest : ScreenTest() {
    private val sample = Sample()
    private val did = mutableListOf<String>()
    private var tab by mutableStateOf(Tab.TODAY)
    private var extras by mutableStateOf(EVERYTHING)
    private var recording by mutableStateOf(false)
    private val tasks = TaskActions({ _, _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, { did += "add" }, { _, _ -> }, {}, {}, SheetActions({}, {}, {}), {}, {})

    private var deeper by mutableStateOf(false)

    /** The tabs that are composed, and the ones that were opened. */
    private val composed = mutableListOf<Tab>()
    private val opened = mutableListOf<Tab>()

    private fun tabs(content: @Composable (Tab) -> Unit = {}) = show {
        CompositionLocalProvider(LocalExtras provides extras) {
            MainScreen(tab, { opened += it; tab = it }, LocalDate.parse(sample.date), emptyList(), TaskEditing(), tasks, { did += "journal" }, recording, deeper) { tab, _ -> content(tab) }
        }
    }

    /** Each tab with a page that Back closes, a field, and a list. */
    private fun fullTabs() = tabs { tab ->
        DisposableEffect(tab) {
            composed += tab
            onDispose { composed -= tab }
        }
        var typed by rememberSaveable { mutableStateOf("") }
        Column(Modifier.statusBarsPadding()) {
            TabHeader("On ${tab.label}", { did += "gear" })
            OutlinedTextField(typed, { typed = it }, Modifier.semantics { contentDescription = "Field of ${tab.label}" })
            LazyColumn { items(60) { Text("${tab.label} $it", Modifier.height(40.dp)) } }
        }
        BackHandler(enabled = deeper && LocalInFront.current) { did += "back on $tab" }
    }

    @Test
    fun theMiddleButton() {
        tabs()
        for (to in listOf("Today", "Calendar", "History")) {
            tap(to)
            assertTrue(selected(to) && !shows("Record"))
            tap("Add")
        }
        assertEquals(List(3) { "add" }, did)
        assertFalse("not a tab", selected("Add"))
        did.clear()
        tap("Journal")
        assertFalse(shows("Add"))
        tap("Record")
        assertEquals("one tap", listOf("journal"), did)
        assertTrue("and it stays there", selected("Journal"))
        back()
        assertEquals(Tab.TODAY, tab)
    }

    @Test
    fun oneThatsRecording() {
        recording = true
        tabs()
        picture("tabs-recording")
        assertTrue("Add is still there", shows("Add"))
        tap("Journal, recording")
        picture("tabs-recording-journal")
        tap("Recording")
        assertEquals(listOf("journal"), did)
        recording = false
        settle()
        assertTrue(shows("Journal") && shows("Record"))
    }

    /** The same five without voice on the server. */
    @Test
    fun withoutVoice() {
        val five = listOf("Today", "Calendar", "Add", "Journal", "History")
        fullTabs()
        assertEquals(five, texts().takeLast(5))
        extras = sample.noExtras
        settle()
        assertEquals(five, texts().takeLast(5))
        for (to in listOf("Calendar", "Journal", "History", "Today")) {
            tap(to)
            tap("Settings")
        }
        assertEquals("the gear is on every one", List(4) { "gear" }, did)
        did.clear()
        tap("Journal")
        picture("tabs-write")
        assertFalse(shows("Add") || shows("Record"))
        tap("Write")
        assertEquals(listOf("journal"), did)
        // One that began before the server's voice went.
        recording = true
        settle()
        tap("Recording")
        assertEquals("the way back to it", listOf("journal", "journal"), did)
    }

    @Test
    fun swiping() {
        fullTabs()
        for (to in listOf(Tab.CALENDAR, Tab.JOURNAL, Tab.HISTORY)) {
            slide("On ${tab.label}", dp = -250)
            assertEquals(to, tab)
            assertTrue(selected(to.label) && inView("On ${to.label}"))
            assertEquals("only what's in view", listOf(to), composed)
        }
        slide("On History", dp = -250)
        assertEquals("the last one", Tab.HISTORY, tab)
        slide("On History", dp = 100, slowly = true)
        assertEquals("not far enough", Tab.HISTORY, tab)
        slide("On History", dp = 100)
        assertEquals("but fast", Tab.JOURNAL, tab)
        opened.clear()
        slide("On Journal", dp = 250) {
            assertEquals("past half", listOf(Tab.CALENDAR), opened)
            assertTrue(selected("Calendar") && shows("Add") && shows("On Journal"))
            assertEquals(setOf(Tab.CALENDAR, Tab.JOURNAL), composed.toSet())
            picture("tabs-swiping")
        }
        assertEquals("once", listOf(Tab.CALENDAR), opened)
        slide("Calendar 3", dp = 250)
        assertEquals(Tab.TODAY, tab)
        slide("On Today", dp = 250)
        assertEquals("the first one", Tab.TODAY, tab)
    }

    /** One that's tapped comes at once, wherever it is, and nothing between is shown. */
    @Test
    fun tappingAfterSwiping() {
        fullTabs()
        slide("On Today", dp = -250)
        opened.clear()
        tap("History")
        assertEquals(listOf(Tab.HISTORY), opened)
        assertTrue(inView("On History") && composed == listOf(Tab.HISTORY))
        tap("Today")
        assertTrue(inView("On Today") && composed == listOf(Tab.TODAY))
        // While a finger holds two of them.
        slide("On Today", dp = -150) {
            tab = Tab.HISTORY
            settle()
            assertTrue(selected("History") && inView("On History"))
        }
        assertTrue(selected("History") && inView("On History") && composed == listOf(Tab.HISTORY))
    }

    @Test
    fun whatIsKeptOnATab() {
        fullTabs()
        type("Field of Today", "typed")
        scroll("Today 8", dp = 200)
        assertFalse(inView("Today 0"))
        slide("On Today", dp = -250)
        assertFalse(shows("typed"))
        slide("On Calendar", dp = -250)
        tap("Today")
        assertTrue(shows("typed") && !inView("Today 0"))
    }

    @Test
    fun aFieldIsLeftWithItsTab() {
        fullTabs()
        tap("Field of Today")
        assertTrue(focused("Field of Today"))
        slide("On Today", dp = -100, slowly = true)
        assertTrue("it wasn't left", focused("Field of Today"))
        slide("On Today", dp = -250)
        assertEquals("not even kept out of view", listOf(Tab.CALENDAR), composed)
        tap("Field of Calendar")
        tap("History")
        assertEquals(listOf(Tab.HISTORY), composed)
        tap("Calendar")
        assertFalse(focused("Field of Calendar"))
    }

    @Test
    fun withAPageOpen() {
        tab = Tab.HISTORY
        deeper = true
        fullTabs()
        slide("On History", dp = 250)
        assertTrue(opened.isEmpty() && inView("On History") && !inView("On Journal"))
        back()
        assertEquals("its own", listOf("back on HISTORY"), did)
        tap("Today")
        assertEquals("the bar still works", Tab.TODAY, tab)
        deeper = false
        settle()
        slide("On Today", dp = -100) {
            deeper = true
            settle()
            back()
            assertEquals("Today's, not the one that's half in view", "back on TODAY", did.last())
        }
        assertEquals(Tab.TODAY, tab)
        deeper = false
        settle()
        slide("On Today", dp = -250) {
            deeper = true
            settle()
        }
        assertEquals("a swipe that's under way ends where it would", Tab.CALENDAR, tab)
        assertTrue(inView("On Calendar"))
    }

    @Test
    fun largeText() {
        RuntimeEnvironment.setFontScale(1.3f)
        tabs()
        picture("tabs-large-text")
        RuntimeEnvironment.setFontScale(2f)
        recording = true
        tab = Tab.JOURNAL
        tabs()
        picture("tabs-largest-text")
    }
}
