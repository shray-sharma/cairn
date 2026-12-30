package app.cairn.android.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.LazyListScope
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.state.updateAppWidgetState
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.ContentScale
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.semantics.contentDescription
import androidx.glance.semantics.semantics
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import app.cairn.android.MainActivity
import app.cairn.android.PairingStore
import app.cairn.android.R
import app.cairn.android.api.model.Basic
import app.cairn.android.api.model.ScheduleSlot
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.Task
import app.cairn.android.checkin.AnswerFields
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.checkin.Checkins
import app.cairn.android.checkin.Notifications
import app.cairn.android.settings.extras
import app.cairn.android.today.DaySource
import app.cairn.android.today.DayView
import app.cairn.android.today.TaskActivity
import app.cairn.android.today.Today
import app.cairn.android.today.done
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.ui.MoodWords
import app.cairn.android.widget.Widgets.color
import java.time.Instant

/** What the Today widget draws. */
private data class TodayWidgetView(
    /** Null: nothing has been synced yet. */
    val day: DayView?,
    /** What to say when Cairn hasn't been reached for a while. */
    val unreachable: SyncNote?,
    val voice: Boolean,
    /** Whether the check-in's window is over. */
    val late: Boolean,
)

/**
 * The Today widget (SPEC 4.11): today's picks and the backlog, or the basics, and the faces while a
 * mood check-in waits. A circle ticks a task and its name opens it. The list scrolls.
 */
class TodayWidget(private val clock: () -> Instant = Instant::now) : GlanceAppWidget() {
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val first = load(context)
        provideContent {
            val version = currentState(Widgets.VERSION) ?: 0L
            val view by produceState(first, version) { value = load(context) }
            Content(view, basics = currentState(BASICS) == true)
        }
    }

    private suspend fun load(context: Context): TodayWidgetView {
        val now = clock()
        val source = DaySource.load(context)
        val day = source?.let { DayView.of(it, now) }
        return TodayWidgetView(
            day = day,
            unreachable = Widgets.unreachable(source?.state?.lastReachedAt, now.toEpochMilli(), PairingStore(context).serverUrl()),
            voice = extras(context).voice,
            late = day?.checkin?.let { now.toEpochMilli() >= CheckinEngine.expiryOf(it) } == true,
        )
    }

    @Composable
    private fun Content(view: TodayWidgetView, basics: Boolean) = WidgetCard {
        val context = LocalContext.current
        val day = view.day
        val any = !day?.basics.isNullOrEmpty()
        val onBasics = basics && any
        WidgetHeader(
            titles = {
                WidgetTitle("Today", if (onBasics) showBasics(false) else openApp(context), on = !onBasics)
                if (day != null && any) {
                    val done = day.basics.count { it.id in day.doneBasics }
                    val of = day.basics.size
                    WidgetTitle(
                        "Basics",
                        if (onBasics) openApp(context) else showBasics(true),
                        on = onBasics,
                        count = "$done/$of",
                        label = "Basics, $done of $of",
                    )
                }
            },
        ) {
            // The journal starts recording, or without voice it's a page to type on (SPEC 4.9e).
            HeaderIcon(if (view.voice) R.drawable.ic_mic else R.drawable.ic_pen, "Journal", openApp(context, MainActivity.EXTRA_JOURNAL))
            AddButton(event = false)
        }
        if (view.unreachable != null) UnreachableNote(view.unreachable)
        day?.checkin?.let { Ask(it, view.late) }
        LazyColumn(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
            when {
                day == null || !day.loaded && !onBasics -> item { OpenToLoad("tasks") }
                onBasics -> basics(day)
                else -> tasks(day)
            }
            item { Spacer(GlanceModifier.height(T.Space3)) }
        }
    }

    private fun LazyListScope.tasks(day: DayView) {
        if (day.picks.isEmpty() && day.backlog.isEmpty()) item { Empty("No tasks") }
        items(day.picks, itemId = { it.id.hashCode().toLong() }) { TaskRow(it) }
        if (day.backlog.isNotEmpty()) {
            item { WidgetLabel("Backlog") }
            items(day.backlog, itemId = { it.id.hashCode().toLong() }) { TaskRow(it) }
        }
    }

    /** Side by side, so they all show at once. */
    private fun LazyListScope.basics(day: DayView) = items(day.basics.chunked(2), itemId = { it.first().id.hashCode().toLong() }) { pair ->
        Row(GlanceModifier.fillMaxWidth()) {
            for (basic in pair) BasicCell(basic, basic.id in day.doneBasics, day.date.toString(), GlanceModifier.defaultWeight())
            if (pair.size == 1) Spacer(GlanceModifier.defaultWeight())
        }
    }

    @Composable
    private fun TaskRow(task: Task) {
        val context = LocalContext.current
        val seen = task.scheduledDate?.takeIf { task.repeat != null }.orEmpty()
        val tick = actionRunCallback<TickTaskAction>(
            actionParametersOf(TickTaskAction.TASK to task.id, TickTaskAction.DONE to !task.done, TickTaskAction.SEEN to seen),
        )
        Row(GlanceModifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Box(
                GlanceModifier
                    .clickable(tick)
                    .semantics { contentDescription = "${task.title}, ${if (task.done) "done" else "not done"}" }
                    .padding(start = T.Space4, end = T.Space3, top = T.Space2, bottom = T.Space2),
            ) { Ring(task.done) }
            Box(
                GlanceModifier
                    .defaultWeight()
                    .clickable(actionStartActivity(TaskActivity.intent(context, task.id)))
                    .padding(end = T.Space4, top = T.Space2, bottom = T.Space2),
                contentAlignment = Alignment.CenterStart,
            ) { Name(task.title, task.done) }
        }
    }

    @Composable
    private fun BasicCell(basic: Basic, done: Boolean, date: String, modifier: GlanceModifier) {
        val tick = actionRunCallback<TickBasicAction>(
            actionParametersOf(TickBasicAction.BASIC to basic.id, TickBasicAction.DATE to date, TickBasicAction.DONE to !done),
        )
        Row(
            modifier
                .clickable(tick)
                .semantics { contentDescription = "${basic.label}, ${if (done) "done" else "not done"}" }
                .padding(start = T.Space4, top = T.Space2, bottom = T.Space2),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Ring(done)
            Box(GlanceModifier.defaultWeight().padding(start = 10.dp)) { Name(basic.label, done) }
        }
    }

    /** The mood check-in that waits. A face answers it, as in its notification. */
    @Composable
    private fun Ask(slot: ScheduleSlot, late: Boolean) = Box(GlanceModifier.fillMaxWidth().padding(start = T.Space3, end = T.Space3, top = 2.dp, bottom = 6.dp)) {
        Row(
            GlanceModifier.fillMaxWidth().height(52.dp).background(color(T.SurfaceRaised)).cornerRadius(T.RadiusLg).padding(start = 14.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // Once it's over it asks about then, not now.
            Text(if (late) timeOfDay(slot.slot) else "Mood", style = TextStyle(color = color(T.TextSoft), fontSize = 14.sp), maxLines = 1, modifier = GlanceModifier.padding(end = T.Space2))
            faces.forEachIndexed { index, face ->
                val answer = actionRunCallback<AnswerMoodAction>(
                    actionParametersOf(AnswerMoodAction.SLOT to slot.slot.value, AnswerMoodAction.DATE to slot.logicalDate, AnswerMoodAction.MOOD to index + 1),
                )
                Box(
                    GlanceModifier.defaultWeight().fillMaxHeight().clickable(answer).semantics { contentDescription = MoodWords[index] },
                    contentAlignment = Alignment.Center,
                ) {
                    // Smaller where there's less room.
                    Image(ImageProvider(face), contentDescription = null, contentScale = ContentScale.Fit, modifier = GlanceModifier.fillMaxWidth().height(T.SizeControlSm).padding(horizontal = 2.dp))
                }
            }
        }
    }

    companion object {
        /** Which of its two lists a widget is on. */
        val BASICS = booleanPreferencesKey("basics")

        private val faces = listOf(R.drawable.widget_face_1, R.drawable.widget_face_2, R.drawable.widget_face_3, R.drawable.widget_face_4, R.drawable.widget_face_5)

        private fun timeOfDay(slot: Slot) = when (slot) {
            Slot.MORNING -> "Morning"
            Slot.AFTERNOON -> "Afternoon"
            else -> "Evening"
        }

        private fun showBasics(show: Boolean) = actionRunCallback<ShowBasicsAction>(actionParametersOf(ShowBasicsAction.SHOW to show))
    }
}

/** Switches a widget between tasks and basics. */
class ShowBasicsAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        updateAppWidgetState(context, glanceId) { it[TodayWidget.BASICS] = parameters[SHOW] == true }
        TodayWidget().update(context, glanceId)
    }

    companion object {
        val SHOW = ActionParameters.Key<Boolean>("show")
    }
}

/** Ticks or unticks a pick or backlog task. */
class TickTaskAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[TASK] ?: return
        val done = parameters[DONE] ?: return
        Today.setDone(context, id, done, parameters[SEEN]?.ifEmpty { null })
    }

    companion object {
        val TASK = ActionParameters.Key<String>("task")
        val DONE = ActionParameters.Key<Boolean>("done")

        /** The day a repeating task had, else empty. */
        val SEEN = ActionParameters.Key<String>("seen")
    }
}

/** Ticks or unticks a basic, for the day the widget showed. */
class TickBasicAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val id = parameters[BASIC] ?: return
        val date = parameters[DATE] ?: return
        val done = parameters[DONE] ?: return
        Checkins.setBasic(context, id, date, done)
    }

    companion object {
        val BASIC = ActionParameters.Key<String>("basic")
        val DATE = ActionParameters.Key<String>("date")
        val DONE = ActionParameters.Key<Boolean>("done")
    }
}

/** A face: answers the check-in and takes its notification down. */
class AnswerMoodAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        val slot = Slot.decode(parameters[SLOT]) ?: return
        val date = parameters[DATE] ?: return
        val mood = parameters[MOOD] ?: return
        Checkins.answer(context, slot, date, AnswerFields(mood = mood))
        Notifications.cancel(context, slot.value, date)
    }

    companion object {
        val SLOT = ActionParameters.Key<String>("slot")
        val DATE = ActionParameters.Key<String>("date")
        val MOOD = ActionParameters.Key<Int>("mood")
    }
}

class TodayWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = TodayWidget()

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        super.onUpdate(context, appWidgetManager, appWidgetIds)
        WidgetSyncWorker.schedule(context)
        WidgetSyncWorker.kick(context)
    }

    override fun onDisabled(context: Context) {
        super.onDisabled(context)
        WidgetSyncWorker.unscheduleIfUnused(context)
    }
}
