package app.cairn.android.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.cairn.android.Clock
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.HistoryCheckin
import app.cairn.android.api.model.HistoryDay
import app.cairn.android.api.model.HistoryGame
import app.cairn.android.api.model.ImportedEntry
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.PhoneScreenTimeDay
import app.cairn.android.api.model.ScreenTimeDay
import app.cairn.android.api.model.Slot
import app.cairn.android.api.model.WorthIt
import app.cairn.android.history.GameDay
import app.cairn.android.history.HistoryView
import app.cairn.android.history.count
import app.cairn.android.history.date
import app.cairn.android.history.gamesByName
import app.cairn.android.history.hasWork
import app.cairn.android.history.label
import app.cairn.android.history.minutesText
import app.cairn.android.history.screenMinutes
import app.cairn.android.history.seconds
import app.cairn.android.history.withoutWork
import app.cairn.android.today.timeOn
import java.time.LocalDate
import app.cairn.android.ui.CairnTokens as T

/** Everything recorded on one day (SPEC 4.13). Its moods can be corrected, and a recent day's basics ticked. */
@Composable
fun DayPage(
    day: HistoryDay,
    view: HistoryView,
    journal: JournalState,
    sync: String?,
    actions: HistoryActions,
    bottom: Dp,
    onBack: () -> Unit,
) = Column(Modifier.fillMaxSize().statusBarsPadding()) {
    var correcting by rememberSaveable { mutableStateOf<String?>(null) }
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = T.Space1, vertical = T.Space2)) {
        QuietIconButton(Icons.ArrowLeft, "Back", onBack)
        Text(longDay(day.date, view.today), style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
    }
    Column(
        verticalArrangement = Arrangement.spacedBy(T.Space6),
        modifier = Modifier.verticalScroll(rememberScrollState()).padding(start = T.Space4, end = T.Space4, top = T.Space2, bottom = bottom),
    ) {
        sync?.let { FieldLabel(it) }
        // The one you said yourself comes first.
        val waiting = journal.waiting.filter { entry -> view.dayOf(entry) == day.date && day.journal.none { it.id == entry.id } }.asReversed()
        if (day.journal.isNotEmpty() || waiting.isNotEmpty()) {
            Section("Journal") {
                for (entry in day.journal) key(entry.id) { EntryCard(entry, Clock.time(entry.recordedAt), journal, actions.journal) }
                for (entry in waiting) key(entry.id) { WaitingCard(entry, Clock.time(entry.recordedAt), journal, actions.journal) }
            }
        }
        // A day only imports cover doesn't say "None answered" above them.
        if (day.checkins.isNotEmpty() || day.imported.isEmpty()) {
            Section("Check-ins") {
                if (day.checkins.isEmpty()) FieldLabel("None answered") else Rows { for (checkin in day.checkins) Checkin(checkin, journal, actions.journal) { correcting = checkin.id } }
            }
        }
        for ((source, entries) in day.imported.groupBy { it.source }) {
            Section("From ${source.label}") { Rows { for (entry in entries) Imported(entry) } }
        }
        if (view.tickable(day) && view.basics(day).isNotEmpty()) {
            Section("Basics") { BasicChips(view.basics(day), day.basicIdsDone.toSet()) { id, done -> actions.onBasic(day, id, done) } }
        } else if (day.basicsDone.isNotEmpty()) {
            Section("Basics") { Said(day.basicsDone.joinToString(" · ")) }
        }
        for ((source, goals) in day.importedDone.groupBy { it.source }) {
            Section("From ${source.label}") { Said(goals.joinToString(" · ") { it.label }) }
        }
        if (day.tasksDone.isNotEmpty()) Section("Done") { for (task in day.tasksDone) Said(task) }
        day.screenMinutes?.let { minutes ->
            Section("Screen time · ${minutesText(minutes)}") {
                day.screenTime?.let { Device("PC", it.categories) }
                day.phoneScreenTime?.let { Device("Phone", it.categories) }
            }
        }
        Events(day, view.showWork, actions.onShowWork)
        if (day.games.isNotEmpty()) Section("Games") { Rows { for (game in day.gamesByName) Game(game) } }
        if (day.notes.isNotEmpty()) Section("Notes") { for (note in day.notes) Said(note) }
    }
    day.checkins.firstOrNull { it.id == correcting }?.let { checkin ->
        BottomSheet({ correcting = null }) { leave ->
            SheetTitle(checkin.title, "Cancel") { leave { correcting = null } }
            Box(Modifier.padding(top = T.Space3)) {
                Faces(checkin.mood, { mood ->
                    if (mood != checkin.mood) actions.onMood(day, checkin, mood)
                    leave { correcting = null }
                })
            }
        }
    }
}

@Composable
private fun Section(title: String, end: @Composable () -> Unit = {}, content: @Composable ColumnScope.() -> Unit) = Column(verticalArrangement = Arrangement.spacedBy(T.Space3)) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).semantics { heading() }) { Overline(title) }
        end()
    }
    content()
}

/** Rows as tall as a finger needs, whose own space above and below stands in for the section's. */
@Composable
private fun Rows(rows: @Composable ColumnScope.() -> Unit) = Column(Modifier.padding(vertical = T.Space1).layout { measurable, constraints ->
    val placeable = measurable.measure(constraints)
    val extra = rowSpace.roundToPx()
    layout(placeable.width, maxOf(placeable.height - 2 * extra, 0)) { placeable.place(0, -extra) }
}, content = rows)

/** Above and below a row's text. */
private val rowSpace = 11.dp

/** Between a mood's face and what's said beside it. */
private val faceGap = 14.dp

@Composable
private fun Said(text: String) = Text(text, style = MaterialTheme.typography.bodyLarge)

val Slot.label get() = when (this) {
    Slot.MORNING -> "Morning"
    Slot.AFTERNOON -> "Afternoon"
    Slot.EVENING -> "Evening"
    Slot.LATE_NIGHT -> "Late night"
}

/** "Morning · 11:05 AM" */
private val HistoryCheckin.title get() = listOfNotNull(slot.label, respondedAt?.let(Clock::time)).joinToString(" · ")

/** "Energy: Good · On autopilot · Gaming, Scrolling" */
private val HistoryCheckin.details
    get() = listOfNotNull(
        energy?.let { "Energy: ${EnergyWords[it - 1]}" },
        when (lateNight) {
            LateNightAnswer.INTENTIONAL -> "Up on purpose"
            LateNightAnswer.AUTOPILOT -> "On autopilot"
            null -> null
        },
        tags.takeIf { it.isNotEmpty() }?.joinToString(", "),
    ).joinToString(" · ")

/** One with a mood opens its faces: a wrong tap can be put right. The recordings its note came from are under it. */
@Composable
private fun Checkin(checkin: HistoryCheckin, journal: JournalState, actions: JournalActions, onCorrect: () -> Unit) {
    Entry(
        checkin.mood,
        checkin.slot.label,
        listOfNotNull(checkin.respondedAt?.let(Clock::time), checkin.mood?.let { MoodWords[it - 1] }).joinToString(" · "),
        checkin.details,
        checkin.note,
        if (checkin.mood == null) null else onCorrect,
    )
    for (clip in checkin.clips) key(clip.id) { ClipCard(clip, journal, actions, Modifier.padding(start = T.Space6 + faceGap, bottom = rowSpace)) }
}

@Composable
private fun Imported(entry: ImportedEntry) =
    Entry(entry.mood, Clock.time(entry.at), entry.mood?.let { MoodWords[it - 1] }.orEmpty(), entry.tags.joinToString(", "), entry.note, null)

@Composable
private fun Entry(mood: Int?, title: String, beside: String, details: String, note: String?, onClick: (() -> Unit)?) = Row(
    horizontalArrangement = Arrangement.spacedBy(faceGap),
    modifier = Modifier
        .fillMaxWidth()
        .clip(MaterialTheme.shapes.small)
        .then(if (onClick == null) Modifier else Modifier.clickable(onClickLabel = "Change mood", role = Role.Button, onClick = onClick))
        .padding(vertical = rowSpace),
) {
    // Level with the title, which says the mood too.
    val line = with(LocalDensity.current) { MaterialTheme.typography.titleMedium.lineHeight.toDp() }
    Box(Modifier.size(T.Space6, line).clearAndSetSemantics {}, contentAlignment = Alignment.Center) { if (mood != null) MoodFace(mood, T.Space6) }
    Column(Modifier.weight(1f)) {
        Row(horizontalArrangement = Arrangement.spacedBy(T.Space2)) {
            Text(title, style = MaterialTheme.typography.titleMedium, modifier = Modifier.alignByBaseline())
            Text(beside, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.alignByBaseline())
        }
        if (details.isNotEmpty()) FieldLabel(details)
        note?.takeIf { it.isNotBlank() }?.let { Text(it, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(top = T.Space1)) }
    }
}

/** Something counted in seconds. */
private data class Category(val name: String, val color: Color, val seconds: Int)

private val ScreenTimeDay.categories
    get() = listOf(Category("Games", T.CatGames, games), Category("YouTube", T.CatYoutube, youtube), Category("Reddit", T.CatReddit, reddit), Category("Other", T.CatOther, other))

private val PhoneScreenTimeDay.categories
    get() = listOf(
        Category("Games", T.CatGames, games ?: 0),
        Category("YouTube", T.CatYoutube, youtube ?: 0),
        Category("Twitch", T.CatTwitch, twitch ?: 0),
        // Mostly Reddit, whose color it shares on the desktop too.
        Category("Browser", T.CatReddit, browser ?: 0),
        Category("Social", T.CatSocial, social ?: 0),
        Category("Video", T.CatVideo, video ?: 0),
        Category("Other", T.CatOther, other ?: 0),
    )

/** One device's bar, split by what it was used for, then the parts by name. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Device(name: String, categories: List<Category>) = Column(verticalArrangement = Arrangement.spacedBy(T.Space2)) {
    val used = categories.filter { it.seconds >= 60 }
    val total = minutesText(categories.sumOf { it.seconds } / 60)
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(T.Space3), modifier = Modifier.semantics(mergeDescendants = true) {}) {
        Box(Modifier.widthIn(min = T.SizeTouch)) { FieldLabel(name) }
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp), modifier = Modifier.weight(1f).height(T.Space2).clip(CircleShape).background(MaterialTheme.colorScheme.outlineVariant)) {
            for (part in used) Box(Modifier.weight(part.seconds.toFloat()).fillMaxHeight().background(part.color))
        }
        Text(total, style = MaterialTheme.typography.bodyMedium)
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(T.Space3), verticalArrangement = Arrangement.spacedBy(T.Space1)) {
        for (part in used) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Box(Modifier.size(T.Space2).background(part.color, RoundedCornerShape(2.dp)))
                Text("${part.name} ${minutesText(part.seconds / 60)}", style = MaterialTheme.typography.bodySmall, color = CairnTheme.colors.textSoft)
            }
        }
    }
}

/** The day's calendar. Work events are left out unless asked for, as in the days' counts. */
@Composable
private fun Events(day: HistoryDay, showWork: Boolean, onShowWork: (Boolean) -> Unit) {
    val shown = if (showWork) day else day.withoutWork()
    val total = shown.events?.count ?: 0
    val work = day.hasWork == true
    if (total == 0 && !work) return
    val toggle = @Composable {
        if (work) Box(Modifier.height(T.SizeIcon).offset(x = T.Space3), contentAlignment = Alignment.Center) { QuietButton(if (showWork) "Hide work" else "Show work", { onShowWork(!showWork) }, tight = true) }
    }
    Section("Events", toggle) {
        val list = shown.eventList.orEmpty()
        for (event in list) Event(event, LocalDate.parse(day.logicalDate))
        // Days from before events were kept have only a count.
        if (list.isEmpty() && total > 0) Said(count(total, "event"))
    }
}

@Composable
private fun Event(event: CalendarEvent, date: LocalDate) = Row(horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
    Box(Modifier.widthIn(min = 68.dp).alignByBaseline()) { FieldLabel(event.timeOn(date)) }
    Text(event.title, style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f).alignByBaseline())
}

private val HistoryGame.verdict
    get() = when (worthIt) {
        WorthIt.YES -> "Worth it: Yes"
        WorthIt.MEH -> "Worth it: Meh"
        WorthIt.NO -> "Worth it: No"
        null -> null
    }

/** A game's time that day. More than one session folds open to list them. */
@Composable
private fun Game(game: GameDay) {
    val only = game.sessions.singleOrNull()
    var open by rememberSaveable(game.name) { mutableStateOf(false) }
    Column {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(T.Space2),
            modifier = Modifier
                .clip(MaterialTheme.shapes.small)
                .then(if (only != null) Modifier else Modifier.clickable(role = Role.Button) { open = !open }.semantics { stateDescription = if (open) "Open" else "Closed" })
                .padding(vertical = rowSpace),
        ) {
            Row(horizontalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.weight(1f, fill = false)) {
                Text("${game.name} ${minutesText(game.minutes)}", style = MaterialTheme.typography.bodyLarge, modifier = Modifier.weight(1f, fill = false).alignByBaseline())
                (if (only == null) count(game.sessions.size, "session") else only.verdict)?.let { Box(Modifier.alignByBaseline()) { FieldLabel(it) } }
            }
            if (only == null) {
                Icon(
                    if (open) Icons.ChevronDown else Icons.ChevronRight,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(T.SizeIcon),
                )
            }
        }
        AnimatedVisibility(
            open,
            enter = expandVertically(tween(T.DurationSlow, easing = T.EaseOut)) + fadeIn(tween(T.DurationBase, easing = T.EaseOut)),
            exit = shrinkVertically(tween(T.DurationSlow, easing = T.EaseOut)) + fadeOut(tween(T.DurationFast, easing = T.EaseIn)),
        ) {
            Column(verticalArrangement = Arrangement.spacedBy(T.Space2), modifier = Modifier.padding(bottom = rowSpace)) {
                for (session in game.sessions) {
                    Row(horizontalArrangement = Arrangement.spacedBy(T.Space3)) {
                        Box(Modifier.widthIn(min = 68.dp)) { FieldLabel(Clock.time(session.startedAt)) }
                        FieldLabel(listOfNotNull(minutesText(session.minutes), session.verdict).joinToString(" · "))
                    }
                }
            }
        }
    }
}
