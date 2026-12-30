package app.cairn.android.widget

import android.content.Context
import android.content.Intent
import androidx.annotation.DrawableRes
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.actionStartActivity
import androidx.glance.action.clickable
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.background
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.ColumnScope
import androidx.glance.layout.Row
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextDecoration
import androidx.glance.text.TextStyle
import app.cairn.android.MainActivity
import app.cairn.android.R
import app.cairn.android.today.AddActivity
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.widget.Widgets.color
import java.util.Locale

// Pieces both widgets draw, so they look like one family.

@Composable
internal fun WidgetCard(content: @Composable ColumnScope.() -> Unit) = Column(
    modifier = GlanceModifier
        .fillMaxSize()
        .background(color(T.Surface))
        .cornerRadius(android.R.dimen.system_app_widget_background_radius)
        .padding(top = T.Space2),
    content = content,
)

/** The titles on the left and what goes on the right. */
@Composable
internal fun WidgetHeader(titles: @Composable () -> Unit, end: @Composable () -> Unit) {
    Row(
        modifier = GlanceModifier.fillMaxWidth().height(T.SizeTouch).padding(start = T.Space2, end = T.Space3),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(GlanceModifier.defaultWeight().fillMaxHeight(), verticalAlignment = Alignment.CenterVertically) { titles() }
        end()
    }
}

/** A widget's title, or one of two that switch what it lists: then only the one that's [on] is bright. */
@Composable
internal fun WidgetTitle(text: String, action: Action, on: Boolean = true, count: String? = null, label: String = text) {
    val ink = color(if (on) T.Text else T.TextMuted)
    Row(
        modifier = GlanceModifier
            .fillMaxHeight()
            .clickable(action)
            .semantics { contentDescription = label }
            .padding(horizontal = T.Space2),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, style = TextStyle(color = ink, fontSize = 16.sp, fontWeight = FontWeight.Medium), maxLines = 1)
        if (count != null) {
            Text(
                count,
                style = TextStyle(color = color(if (on) T.TextSoft else T.TextMuted), fontSize = 13.sp, fontWeight = FontWeight.Medium),
                maxLines = 1,
                // Down to the title's baseline.
                modifier = GlanceModifier.padding(start = 5.dp, top = 2.dp),
            )
        }
    }
}

/** An icon in the header. [label] is what a tap does. */
@Composable
internal fun HeaderIcon(@DrawableRes icon: Int, label: String, action: Action, tint: Color = T.TextMuted) {
    Box(
        modifier = GlanceModifier.width(ICON_WIDTH).height(T.SizeTouch).clickable(action).semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, 20.dp, tint)
    }
}

/** The +. It adds an [event] where the widget lists events. */
@Composable
internal fun AddButton(event: Boolean) {
    val context = LocalContext.current
    Box(
        modifier = GlanceModifier
            .width(ICON_WIDTH)
            .height(T.SizeTouch)
            .clickable(actionStartActivity(AddActivity.intent(context, event)))
            .semantics { contentDescription = "Add" },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            modifier = GlanceModifier.size(T.SizeControlSm).background(color(T.AccentSoft)).cornerRadius(T.SizeControlSm / 2),
            contentAlignment = Alignment.Center,
        ) { Icon(R.drawable.ic_plus, 18.dp, T.AccentStrong) }
    }
}

@Composable
private fun Icon(@DrawableRes icon: Int, size: Dp, tint: Color) =
    Image(ImageProvider(icon), contentDescription = null, colorFilter = ColorFilter.tint(color(tint)), modifier = GlanceModifier.size(size))

/** The circle that finishes something, as in the app. */
@Composable
internal fun Ring(done: Boolean) =
    Image(ImageProvider(if (done) R.drawable.widget_ring_done else R.drawable.widget_ring), contentDescription = null, modifier = GlanceModifier.size(T.Space5))

/** The name beside a [Ring]. */
@Composable
internal fun Name(text: String, done: Boolean) = Text(
    text,
    style = TextStyle(
        color = color(if (done) T.TextSubtle else T.Text),
        fontSize = 14.sp,
        textDecoration = if (done) TextDecoration.LineThrough else null,
    ),
    maxLines = 1,
)

@Composable
internal fun WidgetLabel(text: String) {
    Text(
        text.uppercase(Locale.US),
        style = TextStyle(color = color(T.TextMuted), fontSize = 11.sp, fontWeight = FontWeight.Medium),
        modifier = GlanceModifier.padding(start = T.Space4, top = T.Space2, bottom = 2.dp),
    )
}

/** What a list with nothing in it says. */
@Composable
internal fun Empty(text: String, modifier: GlanceModifier = GlanceModifier) = Text(
    text,
    style = TextStyle(color = color(T.TextMuted), fontSize = 14.sp),
    modifier = modifier.padding(horizontal = T.Space4, vertical = T.Space2),
)

/** Nothing has been synced yet. */
@Composable
internal fun OpenToLoad(what: String) = Empty("Open Cairn to load your $what.", GlanceModifier.clickable(actionStartActivity<MainActivity>()))

/** What [Widgets.unreachable] says. */
@Composable
internal fun UnreachableNote(note: SyncNote) {
    Text(
        note.text,
        style = TextStyle(color = color(if (note.quiet) T.TextMuted else T.Attention), fontSize = 13.sp),
        modifier = GlanceModifier.padding(start = T.Space4, end = T.Space4, bottom = T.Space1),
    )
}

/** Cairn itself, with what it should show ([extra] of [MainActivity]). */
internal fun openApp(context: Context, extra: String? = null): Action = actionStartActivity(
    Intent(context, MainActivity::class.java)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .apply { if (extra != null) putExtra(extra, true) },
)

/** Wide enough to hit, and close enough together for the two titles beside them. */
private val ICON_WIDTH = 40.dp
