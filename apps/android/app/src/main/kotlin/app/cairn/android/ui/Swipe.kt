package app.cairn.android.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.MutatePriority
import androidx.compose.foundation.gestures.FlingBehavior
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.ScrollScope
import androidx.compose.foundation.gestures.ScrollableDefaults
import androidx.compose.foundation.gestures.scrollable
import androidx.compose.foundation.gestures.stopScroll
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.unit.dp
import kotlin.math.abs
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import app.cairn.android.ui.CairnTokens as T

// Swiping sideways: from tab to tab, and from part to part within one. What a part has no use for goes
// on to the tabs, so the last part of a tab is followed by the next tab.

/** False on a tab that a swipe is only bringing into view: Back and the player aren't its own yet. */
val LocalInFront = compositionLocalOf { true }

/** Views side by side, and the one that's open. A swipe that passes halfway opens the next. */
class Views<V : Any>(open: V, all: State<List<V>>) {
    val all by all
    val pager = PagerState(all.value.indexOf(open)) { all.value.size }

    /** The one it shows, or is on its way to. */
    var on by mutableStateOf(open)
        private set
    private var going by mutableStateOf(false)

    /** Between two of them. */
    val moving get() = pager.isScrollInProgress || pager.currentPageOffsetFraction != 0f

    /** Goes to one that was opened in another way, as [how] does it. */
    suspend fun go(to: V, how: suspend PagerState.(Int) -> Unit) {
        if (to == on) return
        on = to
        going = true
        try {
            // Also from under a finger.
            pager.stopScroll(MutatePriority.PreventUserInput)
            pager.how(all.indexOf(to))
        } catch (_: CancellationException) {
            // A finger stopped it, and says where it ends.
            currentCoroutineContext().ensureActive()
        } finally {
            going = false
        }
    }

    /** Tells [onSwipe] which one a swipe opens. */
    suspend fun follow(onSwipe: (V) -> Unit) = snapshotFlow {
        // By its key: right after the list has changed, the page's number is still the old one.
        if (going || on !in all) null else pager.layoutInfo.visiblePagesInfo.firstOrNull { it.index == pager.currentPage }?.key
    }.collect { key ->
        val open = all.firstOrNull { it == key }
        if (open != null && open != on) {
            on = open
            onSwipe(open)
        }
    }
}

@Composable
fun <V : Any> rememberViews(all: List<V>, open: V, onSwipe: (V) -> Unit): Views<V> {
    val list = rememberUpdatedState(all)
    val swiped by rememberUpdatedState(onSwipe)
    val views = remember { Views(open, list) }
    LaunchedEffect(views) { views.follow { swiped(it) } }
    return views
}

/** [views] to swipe through. Only what's on the screen is composed. */
@Composable
fun <V : Any> Swiped(views: Views<V>, modifier: Modifier = Modifier, enabled: Boolean = true, page: @Composable (V) -> Unit) {
    val pager = views.pager
    val fling = PagerDefaults.flingBehavior(pager)
    val nested = PagerDefaults.pageNestedScrollConnection(pager, Orientation.Horizontal)
    val direction = LocalLayoutDirection.current
    HorizontalPager(
        pager,
        modifier = modifier.fillMaxSize(),
        verticalAlignment = Alignment.Top,
        flingBehavior = fling,
        userScrollEnabled = enabled,
        key = { views.all[it] },
        pageNestedScrollConnection = remember(pager, fling, nested, direction) { HandedOn(pager, fling, direction, nested) },
    ) { n ->
        // The pager gets the next one ready while a finger still moves this one.
        val seen by remember(n) { derivedStateOf { abs(n - pager.currentPage - pager.currentPageOffsetFraction) < 1 } }
        Column(Modifier.fillMaxSize()) { if (seen) page(views.all[n]) }
    }
}

/** A swipe that began on something inside [pager] and has moved it: it's [pager]'s to finish, at the speed it was let go with. */
private class HandedOn(
    private val pager: PagerState,
    private val fling: FlingBehavior,
    private val direction: LayoutDirection,
    nested: NestedScrollConnection,
) : NestedScrollConnection by nested {
    override suspend fun onPreFling(available: Velocity): Velocity {
        if (pager.currentPageOffsetFraction == 0f) return Velocity.Zero
        val ahead = if (direction == LayoutDirection.Ltr) -available.x else available.x
        pager.scroll { with(fling) { performFling(ahead) } }
        return Velocity(available.x, 0f)
    }
}

/** The parts of a tab under its [Segments]. A tap on one of those slides there. */
@Composable
fun <V : Any> Parts(all: List<V>, open: V, onGo: (V) -> Unit, page: @Composable (V) -> Unit) {
    val views = rememberViews(all, open, onGo)
    LaunchedEffect(open) { views.go(open) { animateScrollToPage(it, animationSpec = tween(T.DurationSlow, easing = T.EaseOut)) } }
    Swiped(views, page = page)
}

/** Slower than this when it's let go, a page goes to the nearest. This and the spring are the same as in Compose's pager. */
private val FLUNG = 400.dp
private val SETTLE = spring(stiffness = Spring.StiffnessMediumLow, visibilityThreshold = 1f)

/** A swipe anywhere on this turns [pager], which is a part of it. */
@Composable
fun Modifier.turns(pager: PagerState): Modifier {
    val flung = with(LocalDensity.current) { FLUNG.toPx() }
    // The pager's own only knows which way a finger goes that's on the pager itself.
    val fling = remember(pager, flung) { ToAPage(pager, flung) }
    val reverse = ScrollableDefaults.reverseDirection(LocalLayoutDirection.current, Orientation.Horizontal, reverseScrolling = false)
    return scrollable(pager, Orientation.Horizontal, reverseDirection = reverse, flingBehavior = fling)
}

private class ToAPage(private val pager: PagerState, private val flung: Float) : FlingBehavior {
    override suspend fun ScrollScope.performFling(initialVelocity: Float): Float {
        // From half a page before the nearest one to half a page past it.
        val past = pager.currentPageOffsetFraction
        val pages = when {
            initialVelocity > flung && past > 0 -> 1 - past
            initialVelocity < -flung && past < 0 -> -1 - past
            else -> -past
        }
        var gone = 0f
        animate(0f, pages * pager.layoutInfo.run { pageSize + pageSpacing }, initialVelocity, SETTLE) { to, _ -> gone += scrollBy(to - gone) }
        return 0f
    }
}
