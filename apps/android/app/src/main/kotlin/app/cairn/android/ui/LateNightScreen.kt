package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.checkin.AnswerFields
import app.cairn.android.ui.CairnTokens as T

/**
 * The late-night check-in (SPEC 4.4), over the whole screen. Yes leads to "What are you up to?";
 * No ends it.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun LateNightScreen(
    /** The time now, e.g. "2:10 AM". */
    time: String,
    /** Yes was given: it asks what they're up to. */
    answeredYes: Boolean,
    /** Stored on the answer as their text. */
    reasons: List<String>,
    onAnswer: (AnswerFields, finished: Boolean) -> Unit,
) {
    var tags by rememberSaveable { mutableStateOf(listOf<String>()) }
    var mood by rememberSaveable { mutableStateOf<Int?>(null) }

    BoxWithConstraints(
        Modifier.fillMaxSize().background(CairnTheme.colors.nightSurface).safeDrawingPadding(),
        // A little above the middle, within reach of a thumb.
        contentAlignment = BiasAlignment(0f, -0.25f),
    ) {
        Column(
            verticalArrangement = Arrangement.spacedBy(T.Space6),
            modifier = Modifier.heightIn(max = maxHeight).verticalScroll(rememberScrollState()).padding(T.Space6),
        ) {
            if (!answeredYes) {
                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    FieldLabel(time)
                    Text("Do you actually want to be up?", style = MaterialTheme.typography.headlineSmall)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(T.Space3), verticalAlignment = Alignment.CenterVertically) {
                    val half = Modifier.weight(1f).heightIn(min = 56.dp)
                    SecondaryButton(
                        "Yes",
                        onClick = { onAnswer(AnswerFields(lateNight = LateNightAnswer.INTENTIONAL), false) },
                        modifier = half,
                    )
                    SecondaryButton(
                        "No",
                        onClick = { onAnswer(AnswerFields(lateNight = LateNightAnswer.AUTOPILOT), true) },
                        fill = CairnTheme.colors.night,
                        border = CairnTheme.colors.nightBorder,
                        modifier = half,
                    )
                }
            } else {
                Text("What are you up to?", style = MaterialTheme.typography.headlineSmall)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space2), verticalArrangement = Arrangement.spacedBy(T.Space2)) {
                    for (reason in reasons) {
                        Chip(reason, reason in tags) { on -> tags = if (on) tags + reason else tags - reason }
                    }
                }
                Column(verticalArrangement = Arrangement.spacedBy(T.Space3)) {
                    FieldLabel("How are you feeling? (optional)")
                    Faces(mood, { mood = if (mood == it) null else it })
                }
                SecondaryButton(
                    "Done",
                    onClick = { onAnswer(AnswerFields(tags = tags.ifEmpty { null }, mood = mood), true) },
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        }
    }
}
