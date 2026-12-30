package app.cairn.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.CalendarSource
import app.cairn.android.api.model.Task
import app.cairn.android.data.QueuedOp
import app.cairn.android.settings.LocalExtras
import app.cairn.android.today.NewItem
import java.time.LocalDate
import app.cairn.android.ui.CairnTokens as T

enum class Tab(val label: String, val icon: ImageVector) {
    TODAY("Today", Icons.ListChecks),
    CALENDAR("Calendar", Icons.Calendar),
    JOURNAL("Journal", Icons.Journal),
    HISTORY("History", Icons.History),
}

/** What can be done to a task or an event on any tab, and adding a new one. */
class TaskActions(
    val onTick: (Task, Place, Boolean) -> Unit,
    val onOpen: (Task, Place) -> Unit,
    /** The rolled-over question: null keeps the task as a pick. */
    val onRolled: (Task, TaskMove?) -> Unit,
    val onUndo: () -> Unit,
    /** Undo is no longer offered. */
    val onDeleted: () -> Unit,
    val onStartAdding: () -> Unit,
    val onAdd: (NewItem, last: Boolean) -> Unit,
    val onStopAdding: () -> Unit,
    /** Added. is no longer shown. */
    val onAdded: () -> Unit,
    val sheet: SheetActions,
    val onOpenEvent: (CalendarEvent) -> Unit,
    /** Its sheet is closed, with what was changed in it. */
    val onCloseEvent: (QueuedOp?) -> Unit,
)

/**
 * The tabs (SPEC 4.13), the bar under them, and what opens over any of them: the task, event and
 * add sheets, Undo and Added. [content] gets how much of its bottom is covered. A swipe goes to the
 * tab next to it, and the bar to any of them. [news] is over the bar on every tab, and pushes nothing
 * on them down.
 */
@Composable
fun MainScreen(
    tab: Tab,
    onTab: (Tab) -> Unit,
    today: LocalDate,
    calendars: List<CalendarSource>,
    editing: TaskEditing,
    actions: TaskActions,
    /** Opens the recording page, which starts one if none is under way, or the one to type without voice. */
    onJournal: () -> Unit,
    recording: Boolean = false,
    /** A page is open on this tab, so a swipe doesn't leave it. */
    deeper: Boolean = false,
    news: (@Composable () -> Unit)? = null,
    content: @Composable (Tab, bottom: Dp) -> Unit,
) {
    val main = when {
        tab != Tab.JOURNAL -> MainButton("Add", Icons.Plus, actions.onStartAdding)
        recording -> MainButton("Recording", Icons.Mic, onJournal)
        LocalExtras.current.voice -> MainButton("Record", Icons.Mic, onJournal)
        else -> MainButton("Write", Icons.Pen, onJournal)
    }
    val kept = rememberSaveableStateHolder()
    val views = rememberViews(Tab.entries, tab, onTab)
    val moving by remember { derivedStateOf { views.moving } }
    val fade = remember { Animatable(1f) }
    val focus = LocalFocusManager.current
    LaunchedEffect(tab) {
        // What was typed in is left, and the keyboard goes.
        focus.clearFocus()
        if (tab != views.on) {
            // It doesn't slide past the ones between.
            fade.snapTo(0f)
            views.go(tab) { scrollToPage(it) }
        }
        fade.animateTo(1f, tween(T.DurationBase, easing = T.EaseOut))
    }
    BackHandler(enabled = tab != Tab.TODAY) { onTab(Tab.TODAY) }
    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        contentWindowInsets = WindowInsets(0),
        bottomBar = {
            Surface(color = MaterialTheme.colorScheme.surfaceContainer) {
                Column(Modifier.animateContentSize(tween(T.DurationBase, easing = T.EaseOut))) {
                    if (news != null) {
                        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
                        news()
                    }
                    TabBar(tab, recording, onTab, main)
                }
            }
        },
    ) { inner ->
        val bar = inner.calculateBottomPadding()
        Box(Modifier.fillMaxSize()) {
            // The one that was left is gone at once.
            val left = tab != views.on
            // A swipe that's under way still finds its end.
            Swiped(views, Modifier.graphicsLayer { alpha = if (left) 0f else fade.value }, enabled = !deeper || moving) { shown ->
                CompositionLocalProvider(LocalInFront provides (shown == tab)) {
                    kept.SaveableStateProvider(shown) { content(shown, bar + T.Space8) }
                }
            }
            // What scrolls under the bar fades before it.
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = bar)
                    .fillMaxWidth()
                    .height(T.Space6)
                    .background(Brush.verticalGradient(listOf(Color.Transparent, MaterialTheme.colorScheme.background))),
            )
            val toast = Modifier.align(Alignment.BottomCenter).padding(bottom = bar + T.Space4)
            Toast(editing.deleted, editing.deleted?.said.orEmpty(), onGone = actions.onDeleted, modifier = toast, action = "Undo", onAction = actions.onUndo)
            Toast(editing.added, "Added", onGone = actions.onAdded, modifier = toast)
        }
    }
    editing.open?.let { TaskSheet(it, today, actions.sheet) }
    editing.event?.let { EventSheet(it, calendars, today, actions.onCloseEvent) }
    editing.adding?.let { AddSheet(it, today, calendars, actions.onAdd, actions.onStopAdding) }
}

/** The button in the middle of the tab bar, for what the tab is about. */
private class MainButton(val label: String, val icon: ImageVector, val onClick: () -> Unit)

@Composable
private fun TabBar(tab: Tab, recording: Boolean, onTab: (Tab) -> Unit, main: MainButton) =
    Column {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant)
        BoxWithConstraints(Modifier.navigationBarsPadding().padding(horizontal = T.Space2, vertical = T.Space1)) {
            val names = nameStyle(Tab.entries.map { it.label } + main.label, maxWidth / (Tab.entries.size + 1) - T.Space1)
            Row(Modifier.selectableGroup()) {
                for (t in Tab.entries) {
                    TabItem(t, t == tab, recording = recording && t == Tab.JOURNAL, names, Modifier.weight(1f)) { onTab(t) }
                    if (t == Tab.CALENDAR) {
                        BarItem(
                            main.icon,
                            main.label,
                            fill = MaterialTheme.colorScheme.primary,
                            tint = MaterialTheme.colorScheme.onPrimary,
                            color = MaterialTheme.colorScheme.onSurface,
                            names,
                            Modifier.weight(1f).clip(MaterialTheme.shapes.medium).clickable(role = Role.Button, onClick = main.onClick),
                        )
                    }
                }
            }
        }
    }

/** For the names under the icons: as large as the phone's text, or all a little smaller so the longest fits in [width]. */
@Composable
private fun nameStyle(names: List<String>, width: Dp): TextStyle {
    val style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.W500)
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    return remember(names, width, style, measurer, density) {
        val longest = names.maxOf { measurer.measure(it, style, softWrap = false).size.width }
        with(density) {
            val fits = width.toPx() / longest
            if (fits >= 1f) style else style.copy(fontSize = (style.fontSize.toDp() * fits).toSp())
        }
    }
}

@Composable
private fun TabItem(tab: Tab, chosen: Boolean, recording: Boolean, name: TextStyle, modifier: Modifier, onClick: () -> Unit) {
    val color = if (chosen) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurfaceVariant
    BarItem(
        tab.icon,
        tab.label,
        fill = if (chosen) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
        tint = color,
        color = color,
        name,
        modifier.clip(MaterialTheme.shapes.medium).selectable(selected = chosen, role = Role.Tab, onClick = onClick),
        recording,
    )
}

/** An icon in a pill of [fill], over its name. */
@Composable
private fun BarItem(icon: ImageVector, label: String, fill: Color, tint: Color, color: Color, name: TextStyle, modifier: Modifier, recording: Boolean = false) = Column(
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(3.dp),
    modifier = modifier.padding(vertical = T.Space1),
) {
    Box(contentAlignment = Alignment.Center, modifier = Modifier.size(width = 56.dp, height = 30.dp).background(fill, CircleShape)) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(T.Space5))
        // The same as on the recording page.
        if (recording) Box(Modifier.offset(x = 14.dp, y = (-8).dp).size(T.Space2).background(T.Lantern, CircleShape))
    }
    Text(label, style = name, color = color, maxLines = 1, softWrap = false, modifier = if (recording) Modifier.clearAndSetSemantics { contentDescription = "$label, recording" } else Modifier)
}
