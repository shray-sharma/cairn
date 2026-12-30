package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivity
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.consumeWindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.keepScreenOn
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Dp
import app.cairn.android.Clock
import app.cairn.android.history.Found
import app.cairn.android.history.HistoryView
import app.cairn.android.history.date
import app.cairn.android.history.finds
import app.cairn.android.settings.LocalExtras
import app.cairn.android.voice.Recording
import app.cairn.android.voice.Sound
import java.time.LocalDate
import app.cairn.android.ui.CairnTokens as T

/** The longest text of an entry; the same as JournalChanges in packages/shared. */
private const val ENTRY_MAX = 100_000

/** What the journal's search looks through. */
private const val SEARCHED = "Search entries and check-in notes"

/** "Mon, Dec 14 · 9:30 AM" */
private fun moment(day: LocalDate, recordedAt: String, today: LocalDate) = "${longDay(day, today)} · ${Clock.time(recordedAt)}"

/**
 * A recording that's playing pauses once its player is out of view. Turning the phone isn't that, nor
 * is a tab going that a swipe had begun to show.
 */
@Composable
fun PauseWhenLeft(shown: Any?, onLeave: () -> Unit) {
    if (!LocalInFront.current) return
    val activity = LocalActivity.current
    DisposableEffect(shown) { onDispose { if (activity?.isChangingConfigurations != true) onLeave() } }
}

/** The screen stays on while a recording is played. */
@Composable
fun Modifier.onWhileListening(state: JournalState): Modifier {
    val listening by remember(state.heard) { derivedStateOf { state.heard.values.any { it.sound != Sound.STILL } } }
    return if (listening) keepScreenOn() else this
}

/** The journal's tab (SPEC 4.13): every entry, newest first, and a search over what they and the notes from check-ins say. */
@Composable
fun EntriesScreen(
    view: HistoryView,
    state: JournalState,
    /** "Can't reach Cairn. …", or null while it can be reached. */
    sync: String?,
    actions: JournalActions,
    onSettings: () -> Unit,
    /** Opens the page to type an entry. */
    onWrite: () -> Unit,
    /** What the tab bar covers. */
    bottom: Dp,
    /** Fetching them didn't work. */
    failed: Boolean = false,
    /** Opens where voice is turned on. Null where it can't be. */
    onVoice: (() -> Unit)? = null,
) {
    // Kept here, so Back from an entry's text finds everything where it was.
    val search = rememberTextFieldState()
    // What's found starts at its top. Without a search, the entries are where they were before it.
    val entries = rememberLazyListState()
    val found = key(search.text.toString()) { rememberLazyListState() }
    val open = state.correction?.entry?.id
    PauseWhenLeft(open, actions.onLeave)
    AnimatedContent(open, transitionSpec = swap, modifier = Modifier.fillMaxSize().onWhileListening(state), label = "page") { shown ->
        if (shown != null) {
            state.correction?.let { CorrectionPage(it, view.today, state, actions, bottom) }
        } else {
            Column(Modifier.fillMaxSize().statusBarsPadding()) {
                val side = Modifier.padding(horizontal = T.Space4)
                TabHeader("Journal", onSettings, side.padding(bottom = T.Space2)) {
                    // Without voice the button in the tab bar does it.
                    if (LocalExtras.current.voice) QuietIconButton(Icons.Pen, "Write", onWrite)
                }
                sync?.let { Box(side.padding(bottom = T.Space3)) { FieldLabel(it) } }
                JournalList(view, state, actions, failed, search, if (search.text.isBlank()) entries else found, bottom, onVoice)
            }
        }
    }
}

@Composable
private fun JournalList(
    view: HistoryView,
    state: JournalState,
    actions: JournalActions,
    failed: Boolean,
    search: TextFieldState,
    list: LazyListState,
    bottom: Dp,
    onVoice: (() -> Unit)?,
) = Column(Modifier.fillMaxSize()) {
    val side = Modifier.padding(horizontal = T.Space4)
    if (!view.journal.isNullOrEmpty() || !view.notes.isNullOrEmpty() || state.waiting.any { it.text != null } || search.text.isNotEmpty()) {
        SearchField(SEARCHED, search, side.padding(bottom = T.Space3), hint = SEARCHED)
    }
    val words = search.text.toString()
    val found = remember(view.journal, view.notes, words) { view.found(words) }
    // From before this app kept them, until the server says.
    if (words.isNotBlank() && found != null && view.notes == null) {
        Box(side.padding(bottom = T.Space3)) { FieldLabel("Check-in notes aren't on this phone yet") }
    }
    // A recording has no words to find yet.
    val waiting = if (words.isBlank()) state.waiting else state.waiting.filter { it.text != null && finds(words, listOf(it.text)) }
    if (found.isNullOrEmpty() && waiting.isEmpty()) {
        Column(side.padding(top = T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space4)) {
            FieldLabel(
                when {
                    found == null -> if (failed) "Not on this phone" else "Loading…"
                    words.isBlank() -> "No entries"
                    else -> "No matches"
                },
            )
            if (onVoice != null && !LocalExtras.current.voice && found != null && words.isBlank()) SecondaryButton("Turn on voice", onVoice, Modifier.fillMaxWidth())
        }
        return@Column
    }
    LazyColumn(
        state = list,
        modifier = Modifier.fillMaxSize().imePadding(),
        contentPadding = PaddingValues(start = T.Space4, end = T.Space4, bottom = bottom),
        verticalArrangement = Arrangement.spacedBy(T.Space3),
    ) {
        items(waiting, key = { it.id }) { WaitingCard(it, moment(view.dayOf(it), it.recordedAt, view.today), state, actions, Modifier.animateItem()) }
        items(found.orEmpty().filter { one -> waiting.none { it.id == one.id } }, key = { it.id }) {
            when (it) {
                is Found.Entry -> EntryCard(it.entry, moment(it.entry.date, it.entry.recordedAt, view.today), state, actions, Modifier.animateItem())
                is Found.Note -> NoteCard(it.note, view.today, state, actions, Modifier.animateItem())
            }
        }
    }
}

/** A page for an entry's text, with Save at its top. */
@Composable
private fun TextPage(title: String, onBack: () -> Unit, onSave: () -> Unit, canSave: Boolean, modifier: Modifier, content: @Composable ColumnScope.() -> Unit) = Column(modifier.fillMaxSize()) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(start = T.Space1, end = T.Space4, top = T.Space2, bottom = T.Space2)) {
        QuietIconButton(Icons.ArrowLeft, "Back", onBack)
        Text(title, style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).semantics { heading() })
        PrimaryButton("Save", onSave, Modifier.padding(start = T.Space2), enabled = canSave)
    }
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(horizontal = T.Space4), content = content)
}

/** An entry's text, in what's left of the page above the keyboard. */
@Composable
private fun ColumnScope.TextField(text: String, onText: (String) -> Unit, label: String, modifier: Modifier = Modifier, readOnly: Boolean = false, atEnd: Boolean = false) {
    // The text itself is kept elsewhere: it can be too long for what Android saves of a screen.
    var field by remember { mutableStateOf(TextFieldValue(text, TextRange(if (atEnd) text.length else 0))) }
    OutlinedTextField(
        value = field.copy(text = text),
        onValueChange = {
            if (it.text.length > ENTRY_MAX) return@OutlinedTextField
            field = it
            if (it.text != text) onText(it.text)
        },
        readOnly = readOnly,
        textStyle = MaterialTheme.typography.bodyLarge,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
        modifier = modifier.fillMaxWidth().weight(1f).semantics { contentDescription = label },
    )
}

/** Typing an entry (SPEC 4.9e). [text] is null until what was typed before is here. */
@Composable
fun WritingPage(text: String?, onText: (String) -> Unit, onSave: () -> Unit, onDiscard: () -> Unit) {
    var leaving by rememberSaveable { mutableStateOf(false) }
    fun leave() {
        if (text.isNullOrBlank()) onDiscard() else leaving = true
    }
    BackHandler { if (leaving) leaving = false else leave() }
    TextPage("Journal", ::leave, onSave, canSave = !text.isNullOrBlank(), Modifier.safeDrawingPadding().padding(bottom = T.Space4)) {
        if (leaving) Ask("Discard the entry?", onDiscard, { leaving = false })
        if (text != null) TextField(text, onText, "Journal entry", Modifier.focusRequester(rememberFocus(ask = true, onFocused = {})), atEnd = true)
    }
}

/** An entry's text or key points, to put right what was misheard, typed or picked out. Its recording can be played beside it. */
@Composable
fun CorrectionPage(correction: Correction, today: LocalDate, state: JournalState, actions: JournalActions, bottom: Dp) {
    val entry = correction.entry
    var leaving by rememberSaveable { mutableStateOf(false) }
    fun leave() {
        if (correction.changed) leaving = true else actions.onCorrect(null)
    }
    BackHandler(enabled = LocalInFront.current) { if (leaving) leaving = false else leave() }
    TextPage(
        moment(entry.date, entry.recordedAt, today),
        ::leave,
        onSave = { actions.onSave(correction) },
        correction.canSave,
        Modifier.statusBarsPadding().padding(bottom = bottom).consumeWindowInsets(PaddingValues(bottom = bottom)).imePadding(),
    ) {
        if (leaving) Ask("Discard the changes?", { actions.onCorrect(null) }, { leaving = false })
        if (!entry.isTyped) Player(Recording(entry.id, entry.durationS), state, actions)
        state.problems[entry.id]?.let { Problem(it) }
        if (correction.points != null) {
            PointsField(correction.points, { actions.onCorrect(correction.copy(points = it)) }, Modifier.weight(1f), readOnly = correction.saving)
        } else TextField(
            correction.text,
            { actions.onCorrect(correction.copy(text = it)) },
            if (entry.isTyped) "Entry" else "Transcript",
            // What's typed while it's being saved would be lost.
            readOnly = correction.saving,
        )
    }
}
