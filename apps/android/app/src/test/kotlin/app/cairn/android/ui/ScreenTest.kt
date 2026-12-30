package app.cairn.android.ui

import android.appwidget.AppWidgetHostView
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inspector.WindowInspector
import android.widget.AdapterView
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.ComponentDialog
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.LocalRippleConfiguration
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.BroadcastFrameClock
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Recomposer
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.InternalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.SemanticsPropertyKey
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.platform.WindowRecomposerPolicy
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.emptyPreferences
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.compose
import com.dropbox.differ.SimpleImageComparator
import com.github.takahirom.roborazzi.ExperimentalRoborazziApi
import com.github.takahirom.roborazzi.RoborazziOptions
import com.github.takahirom.roborazzi.captureScreenRoboImage
import java.time.Duration
import java.util.TimeZone
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.android.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/**
 * Runs a screen without a phone: shows it, taps it by its text, and compares it with a saved
 * picture in src/test/screenshots. After an intended change, save new ones with
 * `gradlew testDebugUnitTest -PupdateScreenshots` and look at each. The screen is as large as the
 * owner's phone, a Galaxy S24.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [31, 37], qualifiers = "w360dp-h780dp-xhdpi", application = android.app.Application::class)
abstract class ScreenTest {
    private val zone = TimeZone.getDefault()
    private var controller: ActivityController<out ComponentActivity>? = null

    private val screen: View get() = checkNotNull(controller).get().window.decorView

    /** The sheet, while one is open. */
    private val sheet get() = ShadowDialog.getLatestDialog()?.takeIf { it.isShowing } as? ComponentDialog

    /** What takes a tap: an open menu, the sheet, or else the screen. */
    private val window: View get() = menu ?: sheet?.window?.decorView ?: screen

    private val menu
        get() = WindowInspector.getGlobalWindowViews().lastOrNull {
            (it.layoutParams as WindowManager.LayoutParams).type in WindowManager.LayoutParams.FIRST_SUB_WINDOW..WindowManager.LayoutParams.LAST_SUB_WINDOW
        }

    /** Compose's own frame clock is made once and stops with the first test, so each test has its own. */
    private val frames = BroadcastFrameClock()
    private var frameTime = 0L
    private val composing = Handler(Looper.getMainLooper()).asCoroutineDispatcher() + frames + Job()

    @OptIn(InternalComposeUiApi::class)
    private fun <T> withClock(block: () -> T): T = WindowRecomposerPolicy.withFactory({
        Recomposer(composing).also { r ->
            CoroutineScope(composing).launch(start = CoroutineStart.UNDISPATCHED) { r.runRecomposeAndApplyChanges() }
        }
    }, block)

    @Before
    fun newYork() = TimeZone.setDefault(TimeZone.getTimeZone("America/New_York"))

    @After
    fun close() {
        controller?.pause()?.stop()?.destroy()
        composing.cancel()
        TimeZone.setDefault(zone)
    }

    fun <T : ComponentActivity> open(activity: Class<T>, intent: Intent? = null): ActivityController<T> =
        withClock { Robolectric.buildActivity(activity, intent).also { controller = it }.setup() }

    /** What a window has on a phone once it's in front. A field that opens the keyboard waits for it. */
    fun focusWindow() {
        checkNotNull(controller).windowFocusChanged(true)
        settle()
    }

    /** Home, and back again. */
    fun pauseAndResume() {
        leave()
        comeBack()
    }

    /** Home. */
    fun leave() {
        checkNotNull(controller).pause().stop()
        settle()
    }

    fun comeBack() {
        checkNotNull(controller).start().resume()
        settle()
    }

    /** Android closes the app, and it's opened again. */
    fun reopen() {
        val closed = checkNotNull(controller).pause().stop().destroy().get()
        open(closed.javaClass)
    }

    @OptIn(ExperimentalMaterial3Api::class)
    fun show(screen: @Composable () -> Unit) {
        val activity = open(ComponentActivity::class.java).get()
        withClock {
            activity.setContent {
                CairnTheme {
                    // A ripple still fading would make two pictures of the same screen differ.
                    CompositionLocalProvider(LocalRippleConfiguration provides null) {
                        Surface(color = MaterialTheme.colorScheme.background, content = screen)
                    }
                }
            }
        }
        settle()
    }

    /** A widget as the home screen draws it, for [picture] [name]: its list needs its host. Gives what can be tapped, as it's read out. */
    fun widget(widget: GlanceAppWidget, name: String, state: Preferences = emptyPreferences(), width: Int = 316, height: Int = 250): List<String> {
        val app = RuntimeEnvironment.getApplication()
        val size = DpSize(width.dp, height.dp)
        val views = runBlocking { widget.compose(app, size = size, state = state) }
        lateinit var host: AppWidgetHostView
        show { Box(Modifier.fillMaxSize().padding(16.dp)) { AndroidView({ host = AppWidgetHostView(it).apply { addView(views.apply(it, this)) }; host }, Modifier.size(size)) } }
        picture(name)
        fun under(view: View): List<View> = listOf(view) + (view as? ViewGroup)?.let { group -> List(group.childCount) { under(group.getChildAt(it)) }.flatten() }.orEmpty()
        fun said(view: View): List<CharSequence> = view.contentDescription?.let(::listOf)
            ?: (view as? TextView)?.let { listOf(it.text) }
            ?: (view as? ViewGroup)?.let { group -> List(group.childCount) { said(group.getChildAt(it)) }.flatten() }.orEmpty()
        return under(host).filter { it.isClickable && it !is AdapterView<*> }.map { said(it).joinToString(" ") }
    }

    /** Runs half a second of frames, and up to another while something still moves. */
    fun settle() {
        for (n in 1..60) {
            if (n > 30 && !frames.hasAwaiters) return
            Snapshot.sendApplyNotifications()
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16))
            frameTime += 16_000_000
            frames.sendFrame(frameTime)
            shadowOf(Looper.getMainLooper()).idle()
            // A phone does this as it draws. Android 12 without a phone only draws for a picture.
            WindowInspector.getGlobalWindowViews().forEach { root(it)?.measureAndLayoutForTest() }
        }
    }

    private fun root(view: View): RootForTest? = view as? RootForTest
        ?: (view as? ViewGroup)?.let { g -> (0 until g.childCount).firstNotNullOfOrNull { root(g.getChildAt(it)) } }

    private fun nodes(merged: Boolean = true): List<SemanticsNode> =
        root(window)?.semanticsOwner?.getAllSemanticsNodes(mergingEnabled = merged).orEmpty()

    /** Spaces that keep words on one line read as spaces. */
    private fun labels(node: SemanticsNode) =
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text.replace('\u00A0', ' ') } +
            node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()

    /** Everything on screen, what's typed in fields included, for messages and checks. */
    fun texts(): List<String> = nodes().flatMap { labels(it) + listOfNotNull(it.config.getOrNull(SemanticsProperties.EditableText)?.text) }

    fun shows(label: String) = label in texts()

    /** Not on a page that's out of view: the one before this month has some of the same days. */
    private fun SemanticsNode.inView() = boundsInWindow.width > 0

    /** Like [shows], but not for what's scrolled away. */
    fun inView(label: String) = nodes().any { label in labels(it) && it.inView() }

    private fun node(label: String, what: String, fits: (SemanticsNode) -> Boolean) =
        checkNotNull(nodes().filter { label in labels(it) && fits(it) }.let { all -> all.firstOrNull { it.inView() } ?: all.firstOrNull() }) { "Nothing to $what called \"$label\". On screen: ${texts()}" }

    private fun SemanticsNode.has(key: SemanticsPropertyKey<*>) = config.getOrNull(key) != null

    /** A tap opens these: a task's row, not its circle, which has the same name. */
    private fun row(title: String, does: String = "Edit") = node(title, "open") { it.config.getOrNull(SemanticsActions.OnClick)?.label == does }

    private fun touch(action: Int, down: Long, time: Long, at: Offset) = MotionEvent.obtain(down, time, action, at.x, at.y, 0).run {
        window.dispatchTouchEvent(this)
        recycle()
    }

    private fun tap(node: SemanticsNode) = tap(node.boundsInWindow.center)

    private fun tap(at: Offset) {
        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, down, down, at)
        touch(MotionEvent.ACTION_UP, down, down + 50, at)
        settle()
    }

    /** Touches the middle of the button, chip or circle with this label, as a finger would. */
    fun tap(label: String) = tap(node(label, "tap") { it.has(SemanticsActions.OnClick) })

    /** The one furthest down, where there are more. */
    fun tapLast(label: String) = tap(nodes().last { label in labels(it) && it.has(SemanticsActions.OnClick) })

    /** Taps the switch with this label, in a row that opens something itself. */
    fun flip(label: String) = tap(node(label, "turn on or off") { it.has(SemanticsProperties.ToggleableState) })

    fun openTask(title: String) = tap(row(title))

    fun openEvent(title: String) = tap(row(title, "Open"))

    /** Taps the row with this on it, for what a tap [does]. */
    fun openRow(title: String, does: String) = tap(row(title, does))

    /** Where a button or field is, in dp. */
    fun bounds(label: String) = node(label, "measure") { it.has(SemanticsActions.OnClick) }.boundsInWindow.run {
        val density = window.resources.displayMetrics.density
        Rect(left / density, top / density, right / density, bottom / density)
    }

    fun opensAs(title: String, does: String) = nodes().any { title in labels(it) && it.config.getOrNull(SemanticsActions.OnClick)?.label == does }

    fun opens(title: String) = nodes().any { title in labels(it) && it.has(SemanticsActions.OnClick) }

    /** Whether the button with this label works now. */
    fun canTap(label: String) = !node(label, "tap") { it.has(SemanticsActions.OnClick) }.has(SemanticsProperties.Disabled)

    /** Holds a row until it lifts, or takes it by its [grip], moves it by [dp] and [across], and lets go. [held] runs before that. */
    fun drag(title: String, dp: Int, grip: Boolean = false, across: Int = 0, held: () -> Unit = {}) {
        val density = window.resources.displayMetrics.density
        val from = row(title).boundsInWindow.run { if (grip) centerLeft + Offset(22 * density, 0f) else center }
        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, down, down, from)
        if (!grip) repeat(2) { settle() }
        for (step in 1..10) {
            touch(MotionEvent.ACTION_MOVE, down, SystemClock.uptimeMillis(), from + Offset(across.toFloat(), dp.toFloat()) * (density * step / 10))
            settle()
        }
        held()
        touch(MotionEvent.ACTION_UP, down, SystemClock.uptimeMillis(), from + Offset(across.toFloat(), dp.toFloat()) * density)
        settle()
    }

    fun canType(field: String) = nodes().any { field in labels(it) && it.has(SemanticsActions.SetText) }

    /** Replaces what's in a field. */
    fun type(field: String, text: String) {
        node(field, "type in") { it.has(SemanticsActions.SetText) }.config[SemanticsActions.SetText].action!!(AnnotatedString(text))
        settle()
    }

    /** Enter, as a keyboard gives it to a field, with the cursor [at] this place. */
    fun enter(field: String, at: Int) {
        val into = node(field, "type in") { it.has(SemanticsActions.SetSelection) }.config
        into[SemanticsActions.SetSelection].action!!(at, at, true)
        settle()
        into[SemanticsActions.InsertTextAtCursor].action!!(AnnotatedString("\n"))
        repeat(2) { settle() }
    }

    /** Backspace, in the field that's typed in. */
    fun backspace() {
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) window.dispatchKeyEvent(KeyEvent(action, KeyEvent.KEYCODE_DEL))
        settle()
    }

    fun cursor(field: String) = node(field, "type in") { it.has(SemanticsActions.SetText) }.config[SemanticsProperties.TextSelectionRange].run { check(collapsed); end }

    private fun wheel(label: String) = node(label, "turn") { it.has(SemanticsActions.SetProgress) }

    /** What a wheel stands on. */
    fun picked(wheel: String) = wheel(wheel).config[SemanticsProperties.StateDescription]

    /** Turns a wheel to a row, counted from its first, as a screen reader does. */
    fun turn(wheel: String, to: Int) {
        wheel(wheel).config[SemanticsActions.SetProgress].action!!(to.toFloat())
        settle()
    }

    /** A finger over a wheel: up moves it on. */
    fun swipe(wheel: String, dp: Int) {
        val from = wheel(wheel).boundsInWindow.center
        val down = SystemClock.uptimeMillis()
        val density = window.resources.displayMetrics.density
        touch(MotionEvent.ACTION_DOWN, down, down, from)
        for (step in 1..10) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(40))
            touch(MotionEvent.ACTION_MOVE, down, SystemClock.uptimeMillis(), from + Offset(0f, dp * density * step / 10))
        }
        // Held still before letting go, so it doesn't fly on.
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200))
        touch(MotionEvent.ACTION_MOVE, down, SystemClock.uptimeMillis(), from + Offset(0f, dp * density))
        touch(MotionEvent.ACTION_UP, down, SystemClock.uptimeMillis(), from + Offset(0f, dp * density))
        repeat(2) { settle() }
    }

    /** Touches a chart [part] of the way across. */
    fun tap(chart: String, part: Float) {
        val at = node(chart, "tap") { it.has(SemanticsActions.SetProgress) }.boundsInWindow
        tap(Offset(at.left + at.width * part, at.center.y))
    }

    /** A finger across a chart, from one part of it to another. */
    fun scrub(chart: String, from: Float, to: Float, held: () -> Unit = {}) {
        val on = node(chart, "touch") { it.has(SemanticsActions.SetProgress) }.boundsInWindow
        fun at(step: Int) = Offset(on.left + on.width * (from + (to - from) * step / 10), on.center.y)
        val down = SystemClock.uptimeMillis()
        touch(MotionEvent.ACTION_DOWN, down, down, at(0))
        for (step in 1..10) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(16))
            touch(MotionEvent.ACTION_MOVE, down, SystemClock.uptimeMillis(), at(step))
        }
        settle()
        held()
        touch(MotionEvent.ACTION_UP, down, SystemClock.uptimeMillis(), at(10))
        settle()
    }

    /**
     * A finger across what has this label: left goes to what comes next. [slowly]: it's still before it
     * lets go, and [held] runs before that.
     */
    fun slide(label: String, dp: Int, slowly: Boolean = false, held: (() -> Unit)? = null) = slide(label, Offset(dp.toFloat(), 0f), stops = slowly || held != null, held)

    /** A finger up a list, from what has this label: that shows what's further down. It stops there, and the list with it. */
    fun scroll(label: String, dp: Int) = slide(label, Offset(0f, -dp.toFloat()), stops = true)

    private fun slide(label: String, dp: Offset, stops: Boolean = false, held: (() -> Unit)? = null) {
        val from = node(label, "slide") { true }.boundsInWindow.center
        val to = dp * window.resources.displayMetrics.density
        val down = SystemClock.uptimeMillis()
        // Steps of 16 ms for the finger, however long the screen takes over each.
        var time = down
        fun move(ms: Long, at: Offset) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
            time += ms
            touch(MotionEvent.ACTION_MOVE, down, time, from + at)
        }
        touch(MotionEvent.ACTION_DOWN, down, down, from)
        for (step in 1..10) move(16, to * (step / 10f))
        if (stops) move(200, to)
        if (held != null) {
            settle()
            held()
        }
        touch(MotionEvent.ACTION_UP, down, time, from + to)
        repeat(2) { settle() }
    }

    /** Whether the switch, box or chip with this label is on. */
    fun isOn(label: String) = node(label, "read") { it.has(SemanticsProperties.ToggleableState) }.config[SemanticsProperties.ToggleableState] == ToggleableState.On

    fun selected(label: String) = nodes().any { label in labels(it) && it.inView() && it.config.getOrNull(SemanticsProperties.Selected) == true }

    /** Whether typing goes to this field. */
    fun focused(field: String) = node(field, "type in") { it.has(SemanticsActions.SetText) }.config.getOrNull(SemanticsProperties.Focused) == true

    /** What a screen reader offers on a row besides opening it. */
    fun act(title: String, action: String) {
        val found = nodes().flatMap { it.config.getOrNull(SemanticsActions.CustomActions).orEmpty().map { a -> it to a } }
            .firstOrNull { (node, a) -> a.label == action && title in node.children.flatMap(::labels) + labels(node) }
        checkNotNull(found) { "No \"$action\" on \"$title\"" }.second.action()
        settle()
    }

    fun back() {
        val menu = menu
        if (menu != null) {
            for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) menu.dispatchKeyEvent(KeyEvent(action, KeyEvent.KEYCODE_BACK))
        } else {
            (sheet?.onBackPressedDispatcher ?: checkNotNull(controller).get().onBackPressedDispatcher).onBackPressed()
        }
        settle()
    }

    /** Texts that wrap with a single word on their last line. Those want other words (SPEC §9), but large text can't always avoid it. */
    private fun endOnOneWord() = if (window.resources.configuration.fontScale > 1) emptyList() else nodes(merged = false).mapNotNull { node ->
        val got = mutableListOf<TextLayoutResult>()
        node.config.getOrNull(SemanticsActions.GetTextLayoutResult)?.action?.invoke(got)
        val lines = got.firstOrNull()?.takeIf { it.lineCount > 1 } ?: return@mapNotNull null
        val text = lines.layoutInput.text.text
        text.takeIf { text.substring(lines.getLineStart(lines.lineCount - 1)).trim().none(Char::isWhitespace) }
    }

    /**
     * The whole screen, a sheet over it included. [typed]: a long text of the user's own, which may end
     * anyhow. [androids]: Android draws or names some of it, so only the newest is compared.
     */
    @OptIn(ExperimentalRoborazziApi::class)
    fun picture(name: String, typed: String? = null, androids: Boolean = false) {
        // The renderer sometimes drops the last frame of a slide, so everything is drawn again first.
        repeat(2) {
            screen.invalidate()
            window.invalidate()
            settle()
        }
        val newest = Build.VERSION.SDK_INT == NEWEST
        if (newest || !androids) {
            captureScreenRoboImage("src/test/screenshots/$name.png", RoborazziOptions(compareOptions = if (newest) RoborazziOptions.CompareOptions() else smoothedEdges))
        }
        assertEquals("A last line of one word", emptyList<String>(), endOnOneWord() - typed)
    }
}

private const val NEWEST = 37

/** The pictures are from the newest Android. The oldest smooths edges a little differently. */
@OptIn(ExperimentalRoborazziApi::class)
private val smoothedEdges = RoborazziOptions.CompareOptions(changeThreshold = 0.002f, imageComparator = SimpleImageComparator(maxDistance = 0.1f, hShift = 1, vShift = 1))
