package app.cairn.android.ui

import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.AudioClip
import app.cairn.android.api.model.CheckinNote
import app.cairn.android.api.model.JournalChanges
import app.cairn.android.api.model.JournalEntry
import app.cairn.android.history.date
import app.cairn.android.history.dotted
import app.cairn.android.journal.WaitingEntry
import app.cairn.android.settings.LocalExtras
import app.cairn.android.voice.Heard
import app.cairn.android.voice.Recording
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import kotlin.math.ceil
import app.cairn.android.ui.CairnTokens as T

/** An entry whose text is being put right, or its key [points] when those are what's shown. */
data class Correction(val entry: JournalEntry, val text: String = entry.text, val points: List<String>? = null, val saving: Boolean = false) {
    /** What the server is told: only the one that's being put right. Blank points go. */
    val changes get() = if (points != null) JournalChanges(keyPoints = said(points)) else JournalChanges(text = text.trim())
    val changed get() = if (points != null) said(points) != said(entry.keyPoints.orEmpty()) else text.trim() != entry.text.trim()

    /** An entry has some text. Without any key points it shows that. */
    val canSave get() = changed && !saving && (points != null || text.isNotBlank())

    private fun said(points: List<String>) = points.map { it.trim() }.filter { it.isNotEmpty() }
}

/** It was typed, so there's no recording. */
val JournalEntry.isTyped get() = typed == true

/** The journal on this phone, besides the server's entries. */
data class JournalState(
    /** Made here and not uploaded yet, newest first. */
    val waiting: List<WaitingEntry> = emptyList(),
    val heard: Map<String, Heard> = emptyMap(),
    /** The ones being deleted on the server, by id. */
    val deleting: Set<String> = emptySet(),
    /** What went wrong with a recording, by its id. */
    val problems: Map<String, String> = emptyMap(),
    val correction: Correction? = null,
)

/** What can be done to recordings: the journal's entries, and the clips under check-ins. */
class JournalActions(
    /** Plays it, or pauses it. */
    val onPlay: (Recording) -> Unit,
    val onSeek: (Recording, Double) -> Unit,
    /** What was playing is out of view. */
    val onLeave: () -> Unit,
    val onRetranscribe: (JournalEntry) -> Unit,
    val onDelete: (JournalEntry) -> Unit,
    val onDeleteWaiting: (WaitingEntry) -> Unit,
    val onKeep: (AudioClip, Boolean) -> Unit,
    val onDeleteClip: (AudioClip) -> Unit,
    /** Opens an entry's text or key points, and follows what's typed in them. Null closes it. */
    val onCorrect: (Correction?) -> Unit,
    val onSave: (Correction) -> Unit,
)

/** The most lines of an entry's text before it's opened. */
private const val LINES = 4

/** A journal entry (SPEC 4.9e): its recording, or none when it was typed, what it says, and what can be done to it. */
@Composable
fun EntryCard(
    entry: JournalEntry,
    /** "Mon, Dec 14 · 9:30 AM", or the time alone on the day's own page. */
    said: String,
    state: JournalState,
    actions: JournalActions,
    modifier: Modifier = Modifier,
) = JournalCard(if (entry.isTyped) null else Recording(entry.id, entry.durationS), state, actions, modifier) {
    val done = entry.status == JournalEntry.Status.DONE
    // One from before still plays when the server has no voice any more.
    val transcribes = LocalExtras.current.voice && !entry.isTyped
    val points = entry.keyPoints.orEmpty()
    // Whether all of its text shows. Edit is for what's showing.
    var opened by rememberSaveable(entry.id) { mutableStateOf(false) }
    when {
        entry.status == JournalEntry.Status.TRANSCRIBING -> FieldLabel("Transcribing…")
        entry.status == JournalEntry.Status.FAILED -> FieldLabel(if (LocalExtras.current.voice) "Couldn't transcribe it" else "Voice is off, so there's no text yet")
        entry.text.isBlank() -> FieldLabel("No words were heard")
        else -> Words(entry.text, opened, { opened = it }, points, whole = if (entry.isTyped) "Show text" else "Show transcript")
    }
    Below(entry.id, said, state, "Delete the entry?", { actions.onDelete(entry) }) { ask ->
        if (transcribes && entry.status == JournalEntry.Status.FAILED) QuietButton("Try again", { actions.onRetranscribe(entry) }, small = true)
        if (done) QuietButton("Edit", { actions.onCorrect(Correction(entry, points = points.takeIf { it.isNotEmpty() && !opened })) }, small = true)
        More { close ->
            // One put right by hand would be lost.
            if (transcribes && done && !entry.edited) {
                MenuItem("Re-transcribe") {
                    close()
                    actions.onRetranscribe(entry)
                }
            }
            MenuItem("Delete") {
                close()
                ask()
            }
        }
    }
}

/** An entry that's still on the phone. */
@Composable
fun WaitingCard(entry: WaitingEntry, said: String, state: JournalState, actions: JournalActions, modifier: Modifier = Modifier) =
    JournalCard(if (entry.text != null) null else Recording(entry.id, entry.durationS, waiting = true), state, actions, modifier) {
        var opened by rememberSaveable(entry.id) { mutableStateOf(false) }
        entry.text?.let { Words(it, opened, { opened = it }) }
        FieldLabel("Waiting to upload")
        Below(entry.id, said, state, "Delete the entry?", { actions.onDeleteWaiting(entry) }) { ask ->
            More { close ->
                MenuItem("Delete") {
                    close()
                    ask()
                }
            }
        }
    }

/** "Goes in 5 days" for a clip that isn't kept. */
fun keepText(clip: AudioClip, now: Instant): String? {
    val until = clip.deleteAfter?.takeIf { !clip.kept } ?: return null
    val days = ceil(Duration.between(now, Instant.parse(until)).toMillis() / Duration.ofDays(1).toMillis().toDouble()).toInt()
    return if (days <= 1) "Goes tomorrow" else "Goes in $days days"
}

/** A clip under its check-in, whose note says what it says (ClipItem README). */
@Composable
fun ClipCard(clip: AudioClip, state: JournalState, actions: JournalActions, modifier: Modifier = Modifier) = Column(
    modifier.fillMaxWidth().background(CairnTheme.colors.surfaceRaised, MaterialTheme.shapes.small).padding(horizontal = T.Space3, vertical = T.Space1),
) {
    Player(Recording(clip.id, clip.durationS), state, actions)
    BelowClip(clip, state, actions)
}

/** How long a check-in's recording stays, and what can be done to it. */
@Composable
private fun BelowClip(clip: AudioClip, state: JournalState, actions: JournalActions) =
    Below(clip.id, keepText(clip, Instant.now()).orEmpty(), state, "Delete the recording?", { actions.onDeleteClip(clip) }) { ask ->
        Chip("Keep", clip.kept) { actions.onKeep(clip, it) }
        Box(Modifier.offset(x = T.Space3)) { QuietIconButton(Icons.Trash, "Delete", ask) }
    }

/** What was typed or said at a check-in, as the journal's search finds it (SPEC 4.9e): its recording if there's one, its words, and where it's from. */
@Composable
fun NoteCard(note: CheckinNote, today: LocalDate, state: JournalState, actions: JournalActions, modifier: Modifier = Modifier) {
    val only = note.clips.singleOrNull()
    JournalCard(only?.let { Recording(it.id, it.durationS) }, state, actions, modifier) {
        var opened by rememberSaveable(note.id) { mutableStateOf(false) }
        Words(note.text, opened, { opened = it })
        // Buttons under it bring room of their own.
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(T.Space2),
            modifier = Modifier.padding(top = T.Space1, bottom = if (note.clips.isEmpty()) T.Space2 else 0.dp),
        ) {
            note.mood?.let { MoodFace(it, 20.dp) }
            val from = note.slot?.let { "${it.label} check-in" } ?: "Not saved to a check-in"
            Text(listOf(from, longDay(note.date, today)).dotted(), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (only != null) {
            BelowClip(only, state, actions)
        } else if (note.clips.isNotEmpty()) {
            Column(Modifier.padding(top = 2.dp, bottom = T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                for (clip in note.clips) key(clip.id) { ClipCard(clip, state, actions) }
            }
        }
    }
}

@Composable
private fun JournalCard(recording: Recording?, state: JournalState, actions: JournalActions, modifier: Modifier, content: @Composable () -> Unit) = Panel(modifier) {
    // The player brings room of its own above it.
    val top = if (recording == null) T.Space3 else T.Space1
    Column(Modifier.padding(start = T.Space4, end = T.Space4, top = top, bottom = T.Space1), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (recording != null) Player(recording, state, actions)
        content()
    }
}

/** The key [points], or else the start of the text, until it's [opened]. [whole] is what the button to all of it says under key points. */
@Composable
private fun Words(
    text: String,
    opened: Boolean,
    onOpen: (Boolean) -> Unit,
    points: List<String> = emptyList(),
    whole: String = "",
) = BoxWithConstraints(Modifier.animateContentSize(tween(T.DurationSlow, easing = T.EaseOut))) {
    val style = MaterialTheme.typography.bodyLarge
    val measurer = rememberTextMeasurer(cacheSize = 1)
    // Known before it's drawn, so nothing under it moves a moment later.
    val long = points.isEmpty() && remember(text, constraints.maxWidth, measurer) {
        measurer.measure(text, style, TextOverflow.Ellipsis, maxLines = LINES, constraints = Constraints(maxWidth = constraints.maxWidth)).hasVisualOverflow
    }
    Column {
        if (points.isNotEmpty() && !opened) {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                for (point in points) Point { Text(point, style = style, modifier = Modifier.alignByBaseline()) }
            }
        } else {
            Text(text, style = style, maxLines = if (opened) Int.MAX_VALUE else LINES, overflow = TextOverflow.Ellipsis)
        }
        val label = when {
            points.isNotEmpty() -> if (opened) "Show key points" else whole
            long -> if (opened) "Show less" else "Show all"
            else -> null
        }
        if (label != null) QuietButton(label, { onOpen(!opened) }, Modifier.offset(x = -T.Space2), small = true)
    }
}

/** A key point: its bullet, and [text] beside it. */
@Composable
fun Point(text: @Composable RowScope.() -> Unit) = Row {
    Text("•", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.width(18.dp).alignByBaseline().clearAndSetSemantics {})
    text()
}

/**
 * The line under a recording: when it was made, and what can be done to it. Deleting asks first, in
 * its place. [tools] gets a way to ask.
 */
@Composable
private fun Below(id: String, said: String, state: JournalState, question: String, onDelete: () -> Unit, tools: @Composable (ask: () -> Unit) -> Unit) {
    var asking by rememberSaveable { mutableStateOf(false) }
    state.problems[id]?.let { Problem(it) }
    if (asking) {
        Ask(
            question,
            onYes = {
                asking = false
                onDelete()
            },
            onNo = { asking = false },
        )
        return
    }
    val deleting = id in state.deleting
    Footer({ Text(if (deleting) "Deleting…" else said, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }, gap = 0.dp) {
        if (!deleting) tools { asking = true }
    }
}

/** What isn't needed often, behind ⋯. */
@Composable
private fun More(items: @Composable (close: () -> Unit) -> Unit) = Box(Modifier.offset(x = T.Space3)) {
    var open by remember { mutableStateOf(false) }
    QuietIconButton(Icons.More, "More", { open = true })
    Menu(open, { open = false }) { items { open = false } }
}
