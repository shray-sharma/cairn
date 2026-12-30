package app.cairn.android.widget

import android.appwidget.AppWidgetManager
import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.Dp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.ImageProvider
import androidx.glance.LocalContext
import androidx.glance.action.Action
import androidx.glance.action.ActionParameters
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.ActionCallback
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.cornerRadius
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.background
import androidx.glance.currentState
import androidx.glance.state.GlanceStateDefinition
import androidx.glance.state.PreferencesGlanceStateDefinition
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextStyle
import app.cairn.android.Clock
import app.cairn.android.MainActivity
import app.cairn.android.PairingStore
import app.cairn.android.R
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.checkin.CheckinEngine
import app.cairn.android.data.LocalState
import app.cairn.android.data.LocalStore
import app.cairn.android.settings.extras
import app.cairn.android.today.AgendaDay
import app.cairn.android.today.DaySource
import app.cairn.android.today.EventActivity
import app.cairn.android.today.Today
import app.cairn.android.today.timeOn
import app.cairn.android.ui.opens
import app.cairn.android.ui.CairnTokens as T
import app.cairn.android.widget.Widgets.color
import java.time.Instant
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

/** What the Agenda widget draws. */
private data class UpcomingView(
    val today: LocalDate,
    /** Null: there are no events on this phone yet. */
    val agenda: List<AgendaDay>?,
    /** Whether Hide work / Show work has anything to do. */
    val anyWork: Boolean,
    val hideWork: Boolean,
    /** What to say when Cairn hasn't been reached for a while. */
    val unreachable: SyncNote?,
    val calendar: Boolean,
)

/**
 * The Agenda widget (SPEC 4.11): the next 14 days of events by day, a line for each. The briefcase
 * leaves out the calendars marked as work, remembered on the phone. An event opens its sheet. The
 * list scrolls. The class keeps its first name (it was called Upcoming), so a widget that's already
 * on the home screen stays there.
 */
class UpcomingWidget(private val clock: () -> Instant = Instant::now) : GlanceAppWidget() {
    override val stateDefinition: GlanceStateDefinition<*> = PreferencesGlanceStateDefinition

    override suspend fun provideGlance(context: Context, id: GlanceId) {
        val first = load(context)
        provideContent {
            val version = currentState(Widgets.VERSION) ?: 0L
            val view by produceState(first, version) { value = load(context) }
            Content(view)
        }
    }

    private suspend fun load(context: Context): UpcomingView {
        val now = clock()
        val source = DaySource.load(context)
        val logical = source
            ?.let { CheckinEngine.currentLogicalDate(it.schedule, now.toEpochMilli()) }
            ?: LocalDate.now().toString()
        val state = source?.state ?: LocalState()
        val extras = extras(context)
        val days = source?.upcoming(logical)
        return UpcomingView(
            today = LocalDate.parse(logical),
            agenda = days?.let { Today.agenda(it, logical, now, state.hideWork) },
            anyWork = days?.days.orEmpty().any { d -> d.events.any { it.work } },
            hideWork = state.hideWork && extras.calendar,
            unreachable = Widgets.unreachable(state.lastReachedAt, now.toEpochMilli(), PairingStore(context).serverUrl()),
            calendar = extras.calendar,
        )
    }

    @Composable
    private fun Content(view: UpcomingView) = WidgetCard {
        val context = LocalContext.current
        val agenda = openApp(context, MainActivity.EXTRA_AGENDA)
        WidgetHeader(titles = { WidgetTitle("Agenda", agenda) }) {
            if (view.anyWork || view.hideWork) {
                HeaderIcon(
                    if (view.hideWork) R.drawable.ic_briefcase_off else R.drawable.ic_briefcase,
                    if (view.hideWork) "Show work" else "Hide work",
                    actionRunCallback<ToggleWorkAction>(),
                    tint = if (view.hideWork) T.AccentStrong else T.TextMuted,
                )
            }
            if (view.calendar) AddButton(event = true)
        }
        if (view.unreachable != null) UnreachableNote(view.unreachable)
        LazyColumn(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
            when {
                !view.calendar -> item { Empty("No calendar connected") }
                view.agenda == null -> item { OpenToLoad("events") }
                view.agenda.isEmpty() -> item { Empty("Nothing scheduled") }
            }
            for (day in view.agenda.orEmpty()) {
                // The one that's on or comes next.
                val next = day.events.firstOrNull { !it.allDay }.takeIf { day.date == view.today }
                // Each its own item: a row of the list can only hold ten.
                items(day.events) { event ->
                    Line(day, event, first = event === day.events.first(), last = event === day.events.last(), isToday = day.date == view.today, next = event === next, agenda)
                }
            }
            item { Spacer(GlanceModifier.height(T.Space2)) }
        }
    }

    /** An event, with its day on the left if it's the day's [first]. */
    @Composable
    private fun Line(day: AgendaDay, event: CalendarEvent, first: Boolean, last: Boolean, isToday: Boolean, next: Boolean, agenda: Action) {
        // Where the phone's text is large, what's measured to fit it is too.
        val large = LocalContext.current.resources.configuration.fontScale.coerceIn(1f, 1.5f)
        Row(
            GlanceModifier.fillMaxWidth().padding(start = T.Space4, end = T.Space3),
            verticalAlignment = Alignment.Top,
        ) {
            Column(GlanceModifier.width(DATE_WIDTH * large)) {
                if (first) {
                    Text(
                        day.date.dayOfMonth.toString(),
                        style = TextStyle(color = color(if (isToday) T.AccentStrong else T.Text), fontSize = 16.sp, fontWeight = FontWeight.Medium),
                        maxLines = 1,
                    )
                    Text(
                        if (isToday) "Today" else weekday.format(day.date),
                        style = TextStyle(color = color(if (isToday) T.AccentStrong else T.TextMuted), fontSize = 11.sp),
                        maxLines = 1,
                    )
                }
            }
            // Only below the event: the date is a little taller than one.
            Box(GlanceModifier.defaultWeight().padding(bottom = if (last) 6.dp else T.Space1)) {
                Event(event, event.timeOn(day.date), next, (if (Clock.is24Hour) TIME_WIDTH_24 else TIME_WIDTH) * large, agenda)
            }
        }
    }

    @Composable
    private fun Event(event: CalendarEvent, time: String, next: Boolean, timeWidth: Dp, agenda: Action) {
        val context = LocalContext.current
        val small = TextStyle(color = color(T.EventText), fontSize = 12.sp)
        Row(
            GlanceModifier
                .fillMaxWidth()
                .background(ImageProvider(if (next) R.drawable.widget_event_next else R.drawable.widget_event))
                .cornerRadius(T.RadiusMd)
                .clickable(if (event.opens) actionStartActivity(EventActivity.intent(context, event)) else agenda)
                .padding(horizontal = 10.dp, vertical = T.Space2),
            verticalAlignment = Alignment.Top,
        ) {
            Text(time, style = small, maxLines = 1, modifier = GlanceModifier.width(timeWidth).padding(top = 1.dp))
            Column(GlanceModifier.defaultWeight()) {
                Text(
                    if (event.busyOnly) "Busy" else event.title,
                    style = TextStyle(color = color(T.Text), fontSize = 13.sp, fontWeight = FontWeight.Medium),
                    maxLines = 1,
                )
                // One since yesterday says it already.
                if (next && !time.startsWith("to ")) Text("until ${Clock.time(event.end)}", style = small, maxLines = 2)
            }
        }
    }
}

private val DATE_WIDTH = 42.dp
private val TIME_WIDTH = 74.dp
private val TIME_WIDTH_24 = 56.dp
private val weekday = DateTimeFormatter.ofPattern("EEE", Locale.US)

/** Hide work / Show work: flips the setting and redraws. */
class ToggleWorkAction : ActionCallback {
    override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
        LocalStore.updateState(context) { it.copy(hideWork = !it.hideWork) }
        Widgets.reload(context, UpcomingWidget())
    }
}

class UpcomingWidgetReceiver : GlanceAppWidgetReceiver() {
    override val glanceAppWidget: GlanceAppWidget = UpcomingWidget()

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
