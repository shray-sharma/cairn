package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cairn.android.Clock
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.checkin.Notifications
import app.cairn.android.settings.LocalExtras
import app.cairn.android.ui.CairnTokens as T

/** A mood check-in on Today: waiting for a face, or answered and still open until Done. */
data class OpenCard(
    val slot: ScheduleSlot,
    /** Its window is over: it asks about then, quietly. */
    val past: Boolean,
    /** The basics it asks about: they stay listed, ticked, until it closes. */
    val basics: List<Basic>,
    val mood: Int? = null,
    val energy: Int? = null,
    /** Null until Add a note. */
    val note: String? = null,
    val audioIds: List<String> = emptyList(),
    val suggestKeep: Boolean = false,
    /** Keep recording: null follows [suggestKeep]. */
    val keepPicked: Boolean? = null,
    /** Recording, or a recording's text isn't in yet: Done waits. */
    val voiceBusy: Boolean = false,
) {
    val keep get() = keepPicked ?: suggestKeep
}

class CardActions(
    val onMood: (Int) -> Unit,
    val onEnergy: (Int) -> Unit,
    val onSkip: () -> Unit,
    /** Changes the note or its recordings, which are saved on Done or when the app is left. */
    val onNote: ((OpenCard) -> OpenCard) -> Unit,
    val onDone: () -> Unit,
    /** Opens the journal (the evening's "Talk about it", or "Write about it"). */
    val onTalk: () -> Unit,
    val voice: VoiceHooks,
)

/**
 * A mood check-in (SPEC 4.4). One tap on a face saves it; energy, basics and a note then join the
 * same answer, and another face changes the mood.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun CheckinCard(card: OpenCard, doneBasics: Set<String>, onBasic: (String, Boolean) -> Unit, actions: CardActions) {
    val shape = MaterialTheme.shapes.medium
    val voice = LocalExtras.current.voice
    val talk = (if (voice) "Talk about it" else "Write about it").takeIf { card.slot.slot == Slot.EVENING }
    Column(
        verticalArrangement = Arrangement.spacedBy(T.Space3),
        modifier = Modifier
            .fillMaxWidth()
            .background(if (card.past) MaterialTheme.colorScheme.surfaceContainer else CairnTheme.colors.surfaceRaised, shape)
            .border(1.dp, if (card.past) MaterialTheme.colorScheme.outlineVariant else CairnTheme.colors.borderStrong, shape)
            .padding(T.Space4),
    ) {
        // As tall without Skip, so the faces stay under the finger that picked one.
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.heightIn(min = 48.dp)) {
            Column(modifier = Modifier.weight(1f)) {
                Text(Notifications.question(card.slot.slot, card.past), style = MaterialTheme.typography.titleLarge)
                FieldLabel(listOfNotNull(Clock.time(card.slot.at), card.mood?.let { MoodWords[it - 1] }).joinToString(" · "))
            }
            // The label's own padding would leave it short of the card's edge.
            if (card.mood == null) QuietButton("Skip", onClick = actions.onSkip, modifier = Modifier.offset(x = T.Space3))
        }
        Faces(card.mood, actions.onMood)

        if (card.mood == null) {
            if (talk != null) QuietButton(talk, onClick = actions.onTalk, modifier = Modifier.fillMaxWidth())
            return@Column
        }

        Labeled("Energy (optional)") {
            ChoiceChips(EnergyWords.mapIndexed { i, word -> i + 1 to word }, card.energy, actions.onEnergy)
        }
        if (card.basics.isNotEmpty()) {
            Labeled("Basics") { BasicChips(card.basics, doneBasics, onBasic) }
        }
        if (card.note != null) {
            Labeled("Note") {
                OutlinedTextField(
                    value = card.note,
                    onValueChange = { text -> if (text.length <= NOTE_MAX) actions.onNote { it.copy(note = text) } },
                    textStyle = MaterialTheme.typography.bodyLarge,
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
                // What was said already stays.
                if (voice || card.voiceBusy || card.audioIds.isNotEmpty()) {
                    VoiceTools(
                        hooks = actions.voice,
                        onText = { said ->
                            actions.onNote {
                                it.copy(
                                    note = listOf(it.note.orEmpty().trimEnd(), said.text).filter(String::isNotEmpty).joinToString(" ").take(NOTE_MAX),
                                    audioIds = it.audioIds + said.audioId,
                                    suggestKeep = it.suggestKeep || said.suggestedKeep,
                                )
                            }
                        },
                        showKeep = card.audioIds.isNotEmpty(),
                        keep = card.keep,
                        onKeep = { keep -> actions.onNote { it.copy(keepPicked = keep) } },
                        onBusy = { busy -> actions.onNote { it.copy(voiceBusy = busy) } },
                    )
                }
            }
        }
        FlowRow(
            horizontalArrangement = Arrangement.SpaceBetween,
            modifier = Modifier.fillMaxWidth(),
        ) {
            Row(modifier = Modifier.offset(x = -T.Space3)) {
                if (card.note == null) QuietButton("Add a note", onClick = { actions.onNote { it.copy(note = "") } }, tight = true)
                if (talk != null) QuietButton(talk, onClick = actions.onTalk, enabled = !card.voiceBusy, tight = true)
            }
            SecondaryButton("Done", onClick = actions.onDone, enabled = !card.voiceBusy)
        }
    }
}

/** A group in a card or section: its overline label, then its content. */
@Composable
fun Labeled(label: String, content: @Composable () -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        Overline(label)
        content()
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun BasicChips(basics: List<Basic>, done: Set<String>, onToggle: (String, Boolean) -> Unit) {
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
        for (basic in basics) Chip(basic.label, basic.id in done) { onToggle(basic.id, it) }
    }
}
