package app.cairn.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.BasicChanges
import app.cairn.android.settings.moved
import app.cairn.android.ui.CairnTokens as T

/** The same as in packages/shared. */
private const val BASIC_MAX = 64

/** Before a basic's id in its row's key. */
private const val BASIC = "basic-"

/** Every basic in the order check-ins list them, with a switch for each (SPEC 4.5). */
@Composable
fun BasicsSettings(basics: List<Basic>, actions: SettingsActions) {
    val list = rememberLazyListState()
    val ids = basics.map { it.id }
    val reorder = rememberReorder(list, BASIC, ids)
    val shown = reorder.shown(basics) { it.id }
    /** The id of the one whose name is being changed: empty for a new one. */
    var naming by rememberSaveable { mutableStateOf<String?>(null) }

    SettingsList(list) {
        item("about") { Box(Modifier.padding(bottom = T.Space3)) { FieldLabel("A check-in lists the ones you haven't ticked yet.") } }
        items(shown, key = { BASIC + it.id }) { basic ->
            GripRow(basic.id, shown.map { it.id }, reorder, { id, before -> actions.onOrderBasics(ids.moved(id, before)) }, onOpen = { naming = basic.id }) {
                Text(
                    basic.label,
                    style = MaterialTheme.typography.titleMedium,
                    color = if (basic.active) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f).padding(vertical = T.Space2),
                )
                Box(Modifier.padding(end = T.Space3)) { Switch(basic.label, basic.active) { actions.onChangeBasic(basic.id, BasicChanges(active = it)) } }
            }
        }
        item("add") { AddRow("Add a basic", alone = basics.isEmpty()) { naming = "" } }
    }
    naming?.let { id ->
        val name = basics.firstOrNull { it.id == id }?.label.orEmpty()
        BottomSheet({ naming = null }) { leave ->
            NameSheet(if (id.isEmpty()) "Add a basic" else "Basic", name, BASIC_MAX, onClose = { leave { naming = null } }) { typed ->
                leave {
                    if (id.isEmpty()) actions.onAddBasic(typed) else if (typed != name) actions.onChangeBasic(id, BasicChanges(label = typed))
                    naming = null
                }
            }
        }
    }
}

/** What's in a sheet with a name to type. */
@Composable
fun ColumnScope.NameSheet(
    title: String,
    /** The name it has: empty for something new. */
    name: String,
    max: Int,
    /** Names that can't be given twice. */
    taken: List<String> = emptyList(),
    onClose: () -> Unit,
    onSave: (String) -> Unit,
) {
    var text by rememberSaveable { mutableStateOf(name) }
    var asked by rememberSaveable { mutableStateOf(false) }
    val typed = text.trim()
    val ready = typed.isNotEmpty() && typed !in taken
    val keyboard = LocalFocusManager.current
    SheetTitle(title, "Cancel", onClose)
    val focus = rememberFocus(ask = !asked) { asked = true }
    OutlinedTextField(
        value = text,
        onValueChange = { if (it.length <= max) text = it },
        placeholder = { Text("Name", style = MaterialTheme.typography.bodyLarge) },
        textStyle = MaterialTheme.typography.bodyLarge,
        singleLine = true,
        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
        keyboardActions = KeyboardActions(onDone = { if (ready) onSave(typed) else keyboard.clearFocus() }),
        modifier = Modifier.fillMaxWidth().padding(top = T.Space2).focusRequester(focus).semantics { contentDescription = "Name" },
    )
    if (typed in taken) Box(Modifier.padding(top = T.Space2)) { FieldLabel("Already in the list") }
    Footer({}, Modifier.padding(top = T.Space5)) { PrimaryButton(if (name.isEmpty()) "Add" else "Save", { onSave(typed) }, enabled = ready) }
}
