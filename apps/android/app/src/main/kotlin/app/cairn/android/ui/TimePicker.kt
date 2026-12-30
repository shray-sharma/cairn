package app.cairn.android.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.snapping.rememberSnapFlingBehavior
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.setProgress
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.Clock
import java.time.LocalTime
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

private const val MINUTE_STEP = 5

/** Rows of a wheel in view, the picked one in the middle. */
private const val ROWS = 5

/** How often a wheel that goes round repeats: more than anyone scrolls. */
private const val ROUNDS = 200

/** A time on wheels, minutes in fives. The phone's 24-hour clock has no AM and PM. */
@Composable
fun TimePicker(title: String, time: LocalTime, onSet: (LocalTime) -> Unit, onCancel: () -> Unit) {
    val hours = if (Clock.is24Hour) 24 else 12
    val hour = key(hours) { rememberWheel(hours, time.hour % hours) }
    val minute = rememberWheel(60 / MINUTE_STEP, time.minute / MINUTE_STEP)
    val half = rememberWheel(2, time.hour / 12, rounds = 1)
    // A row holds its number at any text size.
    val row = with(LocalDensity.current) { maxOf(T.SizeTouch, 32.sp.toDp()) }

    SheetTitle(title, "Cancel", onCancel)
    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(top = T.Space1, bottom = T.Space4)) {
        val shape = RoundedCornerShape(T.RadiusMd)
        Box(Modifier.fillMaxWidth().height(row).background(CairnTheme.colors.surfaceRaised, shape).border(1.dp, CairnTheme.colors.borderStrong, shape))
        Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
            fun padded(n: Int) = "$n".padStart(2, '0')
            // 12 comes first, before 1.
            Wheel(hour, "Hour", row) { if (hours == 24) padded(it) else if (it == 0) "12" else "$it" }
            Wheel(minute, "Minute", row) { padded(it * MINUTE_STEP) }
            if (hours == 12) Wheel(half, "AM or PM", row) { if (it == 0) "AM" else "PM" }
        }
    }
    PrimaryButton(
        "Set",
        { onSet(LocalTime.of((if (hours == 12) half.picked * 12 else 0) + hour.picked, minute.picked * MINUTE_STEP)) },
        modifier = Modifier.fillMaxWidth(),
    )
}

private class WheelState(val list: LazyListState, val count: Int, val rounds: Int) {
    /** The row in the middle, also while it's still moving. */
    val row by derivedStateOf {
        val layout = list.layoutInfo
        val middle = (layout.viewportStartOffset + layout.viewportEndOffset) / 2
        layout.visibleItemsInfo.minByOrNull { abs(it.offset + it.size / 2 - middle) }?.index ?: list.firstVisibleItemIndex
    }
    val picked get() = row % count
}

@Composable
private fun rememberWheel(count: Int, start: Int, rounds: Int = ROUNDS): WheelState {
    val list = rememberLazyListState(rounds / 2 * count + start)
    return remember(list) { WheelState(list, count, rounds) }
}

/** Keeps what a wheel doesn't scroll from dragging the sheet it's on. */
private object KeepScroll : NestedScrollConnection {
    override fun onPostScroll(consumed: Offset, available: Offset, source: NestedScrollSource) = available
    override suspend fun onPostFling(consumed: Velocity, available: Velocity) = available
}

@Composable
private fun Wheel(state: WheelState, label: String, rowHeight: Dp, text: (Int) -> String) {
    val scope = rememberCoroutineScope()
    val list = state.list
    LazyColumn(
        state = list,
        flingBehavior = rememberSnapFlingBehavior(list),
        contentPadding = PaddingValues(vertical = rowHeight * (ROWS / 2)),
        horizontalAlignment = Alignment.CenterHorizontally,
        modifier = Modifier
            .nestedScroll(KeepScroll)
            .width(72.dp)
            .height(rowHeight * ROWS)
            // One thing to adjust, not a list of numbers.
            .clearAndSetSemantics {
                contentDescription = label
                stateDescription = text(state.picked)
                progressBarRangeInfo = ProgressBarRangeInfo(state.picked.toFloat(), 0f..(state.count - 1f), state.count - 2)
                setProgress { to ->
                    val near = to.roundToInt()
                    // A screen reader's step can be less than one row.
                    val next = if (near == state.picked && to != near.toFloat()) near + (if (to > near) 1 else -1) else near
                    scope.launch { list.scrollToItem(state.row - state.picked + next.coerceIn(0, state.count - 1)) }
                    true
                }
            },
    ) {
        items(state.count * state.rounds) { index ->
            val away = abs(index - state.row)
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(rowHeight)
                    .clickable(interactionSource = null, indication = null) { scope.launch { list.animateScrollToItem(index) } },
            ) {
                Text(
                    text(index % state.count),
                    style = MaterialTheme.typography.titleLarge.copy(
                        fontSize = if (away == 0) 22.sp else 18.sp,
                        fontWeight = if (away == 0) FontWeight.W600 else FontWeight.W400,
                        fontFeatureSettings = "tnum",
                    ),
                    color = when (away) {
                        0 -> MaterialTheme.colorScheme.onSurface
                        1 -> MaterialTheme.colorScheme.onSurfaceVariant
                        else -> CairnTheme.colors.textSubtle
                    },
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}
