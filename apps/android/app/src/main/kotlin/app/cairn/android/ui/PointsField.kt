package app.cairn.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.input.InputTransformation
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import kotlinx.coroutines.flow.drop
import app.cairn.android.ui.CairnTokens as T

/** The most key points, and the longest one; the same as JournalChanges in packages/shared. */
private const val POINTS_MAX = 50
private const val POINT_MAX = 500

/** A key point being changed. */
@Stable
private class PointRow(text: String, cursor: Int = 0) {
    val state = TextFieldState(text, TextRange(cursor))
    val focus = FocusRequester()
}

@Stable
private class PointRows(points: List<String>) {
    val rows = mutableStateListOf<PointRow>().apply { points.forEach { add(PointRow(it)) } }

    /** The one to go on typing in, once it's drawn. */
    var next by mutableStateOf<PointRow?>(null)

    val points get() = rows.map { it.state.text.toString() }

    /** Typed into [row], or pasted: each line is a point. More than fits isn't taken. */
    fun lines(row: PointRow) = InputTransformation {
        val typed = asCharSequence().toString()
        val lines = typed.lines()
        // One that's too long already can still be made shorter.
        if (rows.size + lines.size - 1 > POINTS_MAX || lines.any { it.length > POINT_MAX && it.length > originalText.length }) {
            revertAllChanges()
            return@InputTransformation
        }
        if (lines.size == 1) return@InputTransformation
        val before = typed.take(selection.end).lines()
        val added = lines.drop(1).mapIndexed { n, line -> PointRow(line, cursor = if (n + 1 == before.lastIndex) before.last().length else 0) }
        replace(0, length, lines.first())
        rows.addAll(rows.indexOf(row) + 1, added)
        next = added.getOrNull(before.lastIndex - 1)
    }

    /** Backspace at the start of a point makes one of it and the one before. False if there's none, or they don't fit in one. */
    fun join(row: PointRow): Boolean {
        val before = rows.getOrNull(rows.indexOf(row) - 1) ?: return false
        val at = before.state.text.length
        if (at + row.state.text.length > POINT_MAX) return false
        before.state.edit {
            append(row.state.text)
            selection = TextRange(at)
        }
        // Before the other one goes, so the keyboard stays.
        before.focus.requestFocus()
        rows.remove(row)
        return true
    }
}

/**
 * An entry's key points being changed (SPEC 4.9e): a field for each, in a list that looks like the one
 * that's read. It works like a list in a text editor: Enter splits a point in two, and Backspace at its
 * start joins it to the one before, where the keyboard says so.
 */
@Composable
fun PointsField(points: List<String>, onPoints: (List<String>) -> Unit, modifier: Modifier = Modifier, readOnly: Boolean = false) {
    val list = remember { PointRows(points) }
    val changed by rememberUpdatedState(onPoints)
    LaunchedEffect(list) { snapshotFlow { list.points }.drop(1).collect { changed(it) } }
    val next = list.next
    LaunchedEffect(next) {
        if (next == null) return@LaunchedEffect
        // Drawn by then, so the page can scroll to it.
        withFrameNanos {}
        next.focus.requestFocus()
        list.next = null
    }
    Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(bottom = T.Space4)) {
        list.rows.forEachIndexed { n, row ->
            key(row) {
                Point {
                    BasicTextField(
                        row.state,
                        inputTransformation = remember { list.lines(row) },
                        readOnly = readOnly,
                        textStyle = MaterialTheme.typography.bodyLarge.copy(color = LocalContentColor.current),
                        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        // The room between the points is theirs, so a tap there finds one.
                        decorator = { field -> Box(Modifier.padding(vertical = T.Space1)) { field() } },
                        modifier = Modifier
                            .weight(1f)
                            .alignByBaseline()
                            .focusRequester(row.focus)
                            .onPreviewKeyEvent {
                                val atStart = it.type == KeyEventType.KeyDown && it.key == Key.Backspace && row.state.selection == TextRange.Zero
                                atStart && !readOnly && list.join(row)
                            }
                            .semantics { contentDescription = "Key point ${n + 1} of ${list.rows.size}" },
                    )
                }
            }
        }
    }
}
