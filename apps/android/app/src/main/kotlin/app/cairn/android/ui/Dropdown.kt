package app.cairn.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.DpOffset
import androidx.compose.ui.unit.dp
import app.cairn.android.ui.CairnTokens as T

/** A choice from a short list: the chosen one in a field, and the list in Cairn's own menu under it (Select README). */
@Composable
fun <K> Dropdown(
    /** What's chosen here, for a screen reader. */
    label: String,
    options: List<Pair<K, String>>,
    picked: K,
    onPick: (K) -> Unit,
    modifier: Modifier = Modifier,
) = Box(modifier, propagateMinConstraints = true) {
    var open by remember { mutableStateOf(false) }
    PickField(label, options.first { it.first == picked }.second, { open = true })
    Menu(open, { open = false }) {
        for ((option, text) in options) {
            MenuItem(text, picked = option == picked) {
                open = false
                if (option != picked) onPick(option)
            }
        }
    }
}

/** What's chosen, in a field that opens something to choose from. */
@Composable
fun PickField(
    /** What's chosen here, for a screen reader. */
    label: String,
    chosen: String,
    onOpen: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
    modifier = modifier
        .minimumInteractiveComponentSize()
        .alpha(if (enabled) 1f else 0.45f)
        .clip(MaterialTheme.shapes.small)
        .border(1.dp, MaterialTheme.colorScheme.outline, MaterialTheme.shapes.small)
        .clickable(enabled = enabled, role = Role.DropdownList, onClick = onOpen)
        .semantics {
            contentDescription = label
            stateDescription = chosen
        }
        .heightIn(min = T.SizeControl)
        .padding(start = T.Space3, end = 10.dp),
) {
    Text(
        chosen,
        style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.W500),
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f, fill = false).padding(end = T.Space2),
    )
    Icon(Icons.ChevronDown, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.SizeIcon))
}

/** What opens under a field or a ⋯ button. */
@Composable
fun Menu(open: Boolean, onClose: () -> Unit, items: @Composable () -> Unit) = DropdownMenu(
    expanded = open,
    onDismissRequest = onClose,
    offset = DpOffset(0.dp, T.Space1),
    shape = MaterialTheme.shapes.small,
    containerColor = CairnTheme.colors.surfaceRaised,
    border = BorderStroke(1.dp, CairnTheme.colors.borderStrong),
    tonalElevation = 0.dp,
) { items() }

/** [picked]: null in a menu of things to do. */
@Composable
fun MenuItem(text: String, picked: Boolean? = null, onClick: () -> Unit) = DropdownMenuItem(
    text = { Text(text, style = MaterialTheme.typography.bodyLarge, color = if (picked == true) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurface) },
    trailingIcon = if (picked == true) {
        { Icon(Icons.Check, contentDescription = "Chosen", tint = CairnTheme.colors.accentStrong, modifier = Modifier.size(T.SizeIcon)) }
    } else {
        null
    },
    onClick = onClick,
)
