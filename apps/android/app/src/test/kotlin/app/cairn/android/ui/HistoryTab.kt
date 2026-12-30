package app.cairn.android.ui

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.cairn.android.CairnJson
import app.cairn.android.Sample
import app.cairn.android.SampleHistory
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.JournalChanges
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.history.HistorySpot
import app.cairn.android.history.HistoryView
import app.cairn.android.history.PastDays
import app.cairn.android.settings.LocalExtras
import java.time.LocalDate
import kotlin.math.roundToInt

/** The journal's search field. */
const val SEARCH = "Search entries and check-in notes"

/** The History and Journal tabs with made-up days and entries. What's done in them is written down. */
abstract class HistoryTab : ScreenTest() {
    protected val sample = Sample()
    protected val today: LocalDate = LocalDate.parse(sample.date)
    protected val did = mutableListOf<String>()

    /** How often what was playing went out of view. */
    protected var left = 0
    protected var spot by mutableStateOf(HistorySpot())
    protected var source by mutableStateOf(sample.source)
    protected var past by mutableStateOf(PastDays().with(SampleHistory.kept()))
    protected var entries: List<JournalEntry>? by mutableStateOf(SampleHistory.journal)
    protected var notes: List<CheckinNote>? by mutableStateOf(SampleHistory.notes)
    protected var journal by mutableStateOf(JournalState())
    protected var failed by mutableStateOf(false)

    /** Null where voice can't be turned on. */
    protected var onVoice: (() -> Unit)? by mutableStateOf(null)

    private val actions = HistoryActions(
        onGo = { spot = it },
        onShowWork = { source = source.copy(state = source.state.copy(showPastWork = it)) },
        onMood = { day, checkin, mood -> did += "mood ${day.logicalDate} ${checkin.id} $mood" },
        onBasic = { day, id, done -> did += "basic ${day.logicalDate} $id $done" },
        onSettings = { did += "settings" },
        journal = JournalActions(
            onPlay = { did += "play ${it.id}" },
            onSeek = { recording, seconds -> did += "seek ${recording.id} ${seconds.roundToInt()}" },
            onLeave = { left++ },
            onRetranscribe = { did += "retranscribe ${it.id}" },
            onDelete = { did += "delete ${it.id}" },
            onDeleteWaiting = { did += "delete waiting ${it.id}" },
            onKeep = { clip, keep -> did += "keep ${clip.id} $keep" },
            onDeleteClip = { did += "delete clip ${it.id}" },
            onCorrect = { journal = journal.copy(correction = it) },
            onSave = {
                did += "save ${it.entry.id} " + CairnJson.encodeToString(JournalChanges.serializer(), it.changes)
                journal = journal.copy(correction = it.copy(saving = true))
            },
        ),
    )
    private val tasks = TaskActions({ _, _, _ -> }, { _, _ -> }, { _, _ -> }, {}, {}, {}, { _, _ -> }, {}, {}, SheetActions({}, {}, {}), {}, {})

    protected var tab by mutableStateOf(Tab.HISTORY)

    private fun go(to: Tab) {
        did += "tab $to"
        tab = to
    }

    protected fun history(status: TodayStatus = TodayStatus()) = show {
        CompositionLocalProvider(LocalExtras provides source.extras) { Tabs(status) }
    }

    @Composable
    private fun Tabs(status: TodayStatus) {
        val deeper = journal.correction != null || (tab == Tab.HISTORY && spot.open != null)
        MainScreen(tab, ::go, today, emptyList(), TaskEditing(), tasks, onJournal = { did += "record" }, deeper = deeper) { tab, bottom ->
            val view = HistoryView.of(past, entries, source, spot, today, notes)
            when (tab) {
                Tab.JOURNAL -> EntriesScreen(view, journal, status.sync, actions.journal, actions.onSettings, { did += "write" }, bottom, failed, onVoice)
                Tab.HISTORY -> HistoryScreen(view, journal, status, actions, bottom, failed)
                else -> Text("The other tabs")
            }
        }
    }
}
