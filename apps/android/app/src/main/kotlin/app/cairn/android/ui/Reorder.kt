package app.cairn.android.ui

import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.PointerInputChange
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import app.cairn.android.ui.CairnTokens as T

/**
 * Dragging rows of a list into another order, after a long press. A row's key in the list is
 * [prefix] and its id. The new order shows from here until the data has it ([shown]).
 */
class Reorder(private val list: LazyListState, private val scope: CoroutineScope, private val prefix: String) {
    /** The row under the finger. */
    var lifted: String? by mutableStateOf(null)
        private set
    private var order: List<String>? by mutableStateOf(null)

    /** The order in the data, and what it was when a row was put down. */
    private var saved = emptyList<String>()
    private var droppedOn = emptyList<String>()

    /** Where the lifted row's top is, in the list's own coordinates. */
    private var top by mutableFloatStateOf(0f)
    private var landing: Job? = null

    private fun row(id: String) = list.layoutInfo.visibleItemsInfo.firstOrNull { it.key == prefix + id }

    /** [rows] in the order being dragged; ones that can't be dragged stay below. */
    fun <R> shown(rows: List<R>, id: (R) -> String): List<R> {
        val ids = order ?: return rows
        return rows.sortedBy { row -> ids.indexOf(id(row)).let { if (it < 0) ids.size else it } }
    }

    /** The data's order. Once it has changed since a row was put down, it's the one to show. */
    fun update(ids: List<String>) {
        saved = ids
        if (lifted == null && ids != droppedOn) order = null
    }

    fun lift(id: String, ids: List<String>) {
        val row = row(id) ?: return
        landing?.cancel()
        order = ids
        top = row.offset.toFloat()
        lifted = id
    }

    /** How far the row is drawn from its place in the list. */
    fun shift(id: String): Float = if (id == lifted) row(id)?.let { top - it.offset } ?: 0f else 0f

    fun drag(by: Float) {
        top += by
        makeRoom()
    }

    /** Past the middle of a neighbor, they change places. */
    private fun makeRoom() {
        val id = lifted ?: return
        val ids = order ?: return
        val own = row(id) ?: return
        val others = list.layoutInfo.visibleItemsInfo.filter { info -> info.key != own.key && ids.any { prefix + it == info.key } }
        val below = others.lastOrNull { it.offset > own.offset && top + own.size > it.offset + it.size / 2 }
        val above = others.firstOrNull { it.offset < own.offset && top < it.offset + it.size / 2 }
        val passed = (below ?: above)?.key?.toString()?.removePrefix(prefix) ?: return
        val rest = ids - id
        val at = rest.indexOf(passed) + if (below != null) 1 else 0
        val next = rest.take(at) + id + rest.drop(at)
        if (next == ids) return
        // The list would otherwise scroll along with its first row as that one moves.
        list.requestScrollToItem(list.firstVisibleItemIndex, list.firstVisibleItemScrollOffset)
        order = next
    }

    /** Puts the row down. Tells [onMove] which row it's now before (null: last), if it moved. */
    fun drop(was: List<String>, onMove: (id: String, before: String?) -> Unit) {
        val id = lifted ?: return
        landing = scope.launch {
            row(id)?.let { animate(top, it.offset.toFloat(), animationSpec = tween(T.DurationFast, easing = T.EaseOut)) { y, _ -> top = y } }
            lifted = null
        }
        droppedOn = saved
        val now = order.orEmpty()
        if (now == was) order = null else onMove(id, now.getOrNull(now.indexOf(id) + 1))
    }

    /** Scrolls while the lifted row is held past the top or bottom edge. */
    suspend fun scrollAtEdges() {
        while (true) {
            withFrameNanos {}
            val row = lifted?.let(::row) ?: continue
            val view = list.layoutInfo
            val past = minOf(top - view.viewportStartOffset, 0f) + maxOf(top + row.size - view.viewportEndOffset, 0f)
            if (past != 0f) {
                list.scrollBy(past / 5)
                makeRoom()
            }
        }
    }
}

/** [ids]: the rows that can be moved, in the data's order. */
@Composable
fun rememberReorder(list: LazyListState, prefix: String, ids: List<String>): Reorder {
    val scope = rememberCoroutineScope()
    val reorder = remember(list, prefix) { Reorder(list, scope, prefix) }
    LaunchedEffect(ids, reorder.lifted) { reorder.update(ids) }
    if (reorder.lifted != null) LaunchedEffect(reorder) { reorder.scrollAtEdges() }
    return reorder
}

/** A row that comes, goes, or slides to another place. The lifted one follows the finger instead. */
fun LazyItemScope.slides(lifted: Boolean) = Modifier.animateItem(
    fadeInSpec = tween(T.DurationBase, easing = T.EaseOut),
    placementSpec = if (lifted) null else tween(T.DurationSlow, easing = T.EaseOut),
    fadeOutSpec = tween(T.DurationFast, easing = T.EaseIn),
)

/** Lets a long press lift the row [id] of [ids] and drag it. */
fun Modifier.reorders(reorder: Reorder, id: String, ids: List<String>, onMove: (id: String, before: String?) -> Unit) =
    drags(reorder, id, ids, onMove, atOnce = false)
        .zIndex(if (reorder.lifted == id) 1f else 0f)
        .graphicsLayer { translationY = reorder.shift(id) }

/** [atOnce]: a grip lifts its row as soon as it's dragged. */
private fun Modifier.drags(reorder: Reorder, id: String, ids: List<String>, onMove: (id: String, before: String?) -> Unit, atOnce: Boolean) = composed {
    val haptics = LocalHapticFeedback.current
    val order by rememberUpdatedState(ids)
    val move by rememberUpdatedState(onMove)
    var was by remember { mutableStateOf(emptyList<String>()) }
    pointerInput(reorder, id) {
        val lift = { _: Offset ->
            was = order
            reorder.lift(id, order)
            haptics.performHapticFeedback(HapticFeedbackType.LongPress)
        }
        val drag = { change: PointerInputChange, by: Offset ->
            change.consume()
            reorder.drag(by.y)
        }
        val drop = { reorder.drop(was, move) }
        if (atOnce) detectDragGestures(lift, drop, drop, drag) else detectDragGesturesAfterLongPress(lift, drop, drop, drag)
    }
}

/**
 * A row of a list in a bordered panel, whose order is changed by its grip. A tap on the rest of it
 * opens it. The row after the last one is an [AddRow].
 */
@Composable
fun LazyItemScope.GripRow(
    id: String,
    ids: List<String>,
    reorder: Reorder,
    onMove: (id: String, before: String?) -> Unit,
    onOpen: () -> Unit,
    content: @Composable RowScope.() -> Unit,
) {
    val lifted = reorder.lifted == id
    val shape = MaterialTheme.shapes.medium
    // The panel stays where it is, and what's on it moves.
    Box(slides(lifted).zIndex(if (lifted) 1f else 0f).panelPart(first = id == ids.first())) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .graphicsLayer { translationY = reorder.shift(id) }
                .then(if (lifted) Modifier.background(CairnTheme.colors.surfaceRaised, shape).border(1.dp, CairnTheme.colors.borderStrong, shape) else Modifier)
                .fillMaxWidth()
                .clickable(onClickLabel = "Edit", role = Role.Button) { if (reorder.lifted == null) onOpen() }
                .moves(id, ids, onMove)
                .heightIn(min = 52.dp),
        ) {
            Box(Modifier.size(T.SizeTouch, 48.dp).drags(reorder, id, ids, onMove, atOnce = true), contentAlignment = Alignment.Center) {
                Icon(Icons.Grip, contentDescription = null, tint = CairnTheme.colors.textSubtle, modifier = Modifier.size(18.dp))
            }
            content()
        }
    }
}

/** The last row of a panel of [GripRow]s. */
@Composable
fun LazyItemScope.AddRow(label: String, alone: Boolean, onAdd: () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    modifier = slides(lifted = false).panelPart(first = alone, last = true).fillMaxWidth().clickable(role = Role.Button, onClick = onAdd).heightIn(min = 52.dp),
) {
    Box(Modifier.size(T.SizeTouch, 48.dp), contentAlignment = Alignment.Center) {
        Icon(Icons.Plus, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
    }
    Text(label, style = MaterialTheme.typography.titleMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
}

/** Dragging, for a screen reader: Move up and Move down. */
fun Modifier.moves(id: String, order: List<String>, onMove: (id: String, before: String?) -> Unit) = semantics {
    val at = order.indexOf(id)
    customActions = listOfNotNull(
        CustomAccessibilityAction("Move up") { onMove(id, order[at - 1]); true }.takeIf { at > 0 },
        CustomAccessibilityAction("Move down") { onMove(id, order.getOrNull(at + 2)); true }.takeIf { at in 0 until order.lastIndex },
    )
}
