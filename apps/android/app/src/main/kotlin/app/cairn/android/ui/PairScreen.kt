package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.Removed

/** Connects this phone to a server. [removed]: it was connected before. */
@Composable
fun PairScreen(removed: Removed?, busy: Boolean, error: String?, onPair: (server: String, code: String, name: String) -> Unit) {
    var server by rememberSaveable { mutableStateOf(removed?.address.orEmpty()) }
    var code by rememberSaveable { mutableStateOf("") }
    var name by rememberSaveable { mutableStateOf("Phone") }

    Column(verticalArrangement = Arrangement.spacedBy(T.Space3)) {
        if (removed != null) {
            Text(
                "This phone was removed. Pair it again to use Cairn here." + if (removed.unsent) " What it hasn't sent yet is kept until then." else "",
                style = MaterialTheme.typography.bodyLarge.balanced,
            )
        }
        OutlinedTextField(
            value = server,
            onValueChange = { server = it },
            label = { Text("Server") },
            placeholder = { Text("pc-name.tailnet.ts.net") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = code,
            onValueChange = { code = it },
            label = { Text("Pairing code") },
            placeholder = { Text("XXXX-XXXX") },
            singleLine = true,
            keyboardOptions = KeyboardOptions(
                capitalization = KeyboardCapitalization.Characters,
                autoCorrectEnabled = false,
                imeAction = ImeAction.Next,
            ),
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = name,
            onValueChange = { if (it.length <= 64) name = it },
            label = { Text("Device name") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        if (error != null) Text(error, color = MaterialTheme.colorScheme.error)
        PrimaryButton(
            if (busy) "Pairing…" else "Pair",
            onClick = { onPair(server, code, name) },
            enabled = !busy && server.isNotBlank() && code.isNotBlank() && name.isNotBlank(),
            modifier = Modifier.fillMaxWidth(),
        )
    }
}

/** The plain frame for pairing, and until there's something to show. */
@Composable
fun Framed(content: @Composable () -> Unit) = Column(
    verticalArrangement = Arrangement.spacedBy(T.Space5),
    modifier = Modifier.safeDrawingPadding().verticalScroll(rememberScrollState()).padding(T.Space6),
) {
    Text("Cairn", style = MaterialTheme.typography.titleLarge)
    content()
}
