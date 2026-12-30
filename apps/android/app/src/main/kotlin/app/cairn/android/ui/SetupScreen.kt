package app.cairn.android.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import app.cairn.android.Pairing
import app.cairn.android.PhoneState
import app.cairn.android.ui.CairnTokens as T

/** Right after pairing: what Android has to allow, and the widgets (SPEC §6). */
@Composable
fun SetupScreen(phone: PhoneState, server: Pairing, actions: PhoneActions, onDone: () -> Unit) = Column(Modifier.fillMaxSize().safeDrawingPadding()) {
    Column(
        verticalArrangement = Arrangement.spacedBy(T.Space5),
        modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = T.Space4, vertical = T.Space6),
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(T.Space1)) {
            Text("This phone", style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
            FieldLabel("You can change these later in Settings.")
        }
        PhoneSetup(phone, server, actions)
    }
    PrimaryButton("Done", onDone, Modifier.fillMaxWidth().padding(start = T.Space4, end = T.Space4, top = T.Space3, bottom = T.Space4))
}
