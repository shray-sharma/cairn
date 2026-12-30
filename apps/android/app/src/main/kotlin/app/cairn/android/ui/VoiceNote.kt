package app.cairn.android.ui

import android.Manifest
import android.app.Activity
import android.content.pm.PackageManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import app.cairn.android.ApiException
import app.cairn.android.api.model.VoiceResponse
import app.cairn.android.voice.Recorder
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import app.cairn.android.ui.CairnTokens as T

/** While a recording has been without sound for some time. */
const val NO_SOUND = "No sound from the microphone"

/** What the screen needs from the app for voice: transcribe a clip, keep clips for good. */
class VoiceHooks(
    /** The clip's id stays the same on every try, so the server saves it once. */
    val transcribe: suspend (File, id: String) -> VoiceResponse,
    val keep: (List<String>) -> Unit,
)

/**
 * The mic under the check-in note (SPEC 4.9a). Recording shows a level meter, the time, Stop and
 * Cancel; the transcript goes to [onText] to review before saving. Once a clip is in, Keep
 * recording shows, pre-checked when [keep] says so. If transcribing fails, the clip stays until
 * Try again works or Discard; [onBusy] is true meanwhile, so Save waits.
 */
@Composable
fun VoiceTools(
    hooks: VoiceHooks,
    onText: (VoiceResponse) -> Unit,
    showKeep: Boolean,
    keep: Boolean,
    onKeep: (Boolean) -> Unit,
    onBusy: (Boolean) -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val recorder = remember { Recorder(context) }
    var recording by remember { mutableStateOf(false) }
    var transcribing by remember { mutableStateOf(false) }
    var level by remember { mutableFloatStateOf(0f) }
    var seconds by remember { mutableIntStateOf(0) }
    var silent by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    // The recorded clip, from Stop until its text is in. Saved, so turning the phone keeps it.
    var clipPath by rememberSaveable { mutableStateOf<String?>(null) }
    var clipId by rememberSaveable { mutableStateOf("") }

    fun dropClip() {
        clipPath?.let { File(it).delete() }
        clipPath = null
    }

    DisposableEffect(Unit) {
        onDispose {
            recorder.cancel()
            if ((context as? Activity)?.isChangingConfigurations != true) dropClip()
        }
    }
    LaunchedEffect(recording, clipPath) { onBusy(recording || clipPath != null) }

    fun transcribe() {
        val path = clipPath ?: return
        transcribing = true
        error = null
        scope.launch {
            try {
                val res = hooks.transcribe(File(path), clipId)
                dropClip()
                onText(res)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if ((e as? ApiException)?.code == "not_configured") error = "Voice is off"
            } finally {
                transcribing = false
            }
        }
    }

    fun finish() {
        val clip = recorder.stop()
        recording = false
        if (clip == null) return
        clipId = UUID.randomUUID().toString()
        clipPath = clip.path
        transcribe()
    }

    fun start() {
        error = null
        try {
            level = 0f
            seconds = 0
            silent = false
            recorder.start(
                onMoment = {
                    level = it.level
                    seconds = recorder.seconds()
                    silent = it.silent
                },
                onCap = ::finish,
            )
            recording = true
        } catch (e: Exception) {
            error = "Couldn't use the microphone"
        }
    }

    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        if (granted) start() else error = "Microphone access is off"
    }

    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(T.Space2),
        modifier = Modifier.fillMaxWidth().heightIn(min = T.SizeTouch),
    ) {
        when {
            recording -> {
                Box(
                    Modifier.weight(1f).height(6.dp)
                        .background(T.BgSunken, RoundedCornerShape(50)),
                ) {
                    Box(
                        Modifier.fillMaxHeight().fillMaxWidth(level.coerceAtLeast(0.04f))
                            .background(T.Accent, RoundedCornerShape(50)),
                    )
                }
                Caption("%d:%02d".format(seconds / 60, seconds % 60))
                SecondaryButton("Stop", onClick = ::finish)
                QuietButton("Cancel", onClick = {
                    recorder.cancel()
                    recording = false
                })
            }
            transcribing -> Caption("Transcribing")
            clipPath != null -> {
                SecondaryButton("Try again", onClick = ::transcribe, modifier = Modifier.weight(1f))
                QuietButton("Discard", onClick = {
                    dropClip()
                    error = null
                })
            }
            else -> IconButton(onClick = {
                val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
                    PackageManager.PERMISSION_GRANTED
                if (granted) start() else permission.launch(Manifest.permission.RECORD_AUDIO)
            }) {
                Icon(Icons.Mic, contentDescription = "Record", tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
        }
        if (showKeep && !recording && clipPath == null) {
            Spacer(Modifier.weight(1f))
            Chip(label = "Keep recording", selected = keep, onToggle = onKeep)
        }
    }
    val failed = if (clipPath != null && !transcribing) "Couldn't transcribe the clip" else null
    (error ?: failed ?: NO_SOUND.takeIf { recording && silent })?.let {
        Text(
            it,
            style = MaterialTheme.typography.bodySmall,
            color = CairnTheme.colors.attention,
            modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
    }
}

@Composable
private fun Caption(text: String) =
    Text(text, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
