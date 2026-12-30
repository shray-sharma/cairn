package app.cairn.android.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import app.cairn.android.Clock
import app.cairn.android.api.model.Settings
import app.cairn.android.api.model.SettingsChanges
import app.cairn.android.api.model.Slot
import app.cairn.android.settings.CHECKINS
import app.cairn.android.settings.SettingsPage
import app.cairn.android.settings.TimeZones
import app.cairn.android.settings.Zone
import app.cairn.android.settings.asks
import app.cairn.android.settings.dayEnds
import app.cairn.android.settings.move
import app.cairn.android.settings.moved
import app.cairn.android.settings.time
import app.cairn.android.settings.turn
import java.time.Instant
import java.time.LocalTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import app.cairn.android.ui.CairnTokens as T

/** The same as in packages/shared: the longest reason, and the most of them. */
private const val REASON_MAX = 32
private const val REASONS_MAX = 12

/** The hours a day can end at: midnight to noon. */
private val dayEndHours = 0..12

private val weekday = DateTimeFormatter.ofPattern("EEE", Locale.US)

/** As wide as the longest time of day needs. Every field on the page is, so they line up. */
private val fieldWidth: Dp @Composable get() = 46.dp + 62.dp * LocalDensity.current.fontScale

/** When the day ends, the time zone, the check-ins, and the way to what the late-night one asks. */
@Composable
fun DaySettings(settings: Settings, actions: SettingsActions) {
    /** The check-in whose time is being set. */
    var setting by rememberSaveable { mutableStateOf<Slot?>(null) }

    SettingsList {
        item {
            Day(settings, actions)
            Group("Check-ins") {
                Panel {
                    for ((slot, label) in CHECKINS) {
                        ControlRow(label) {
                            PickField("$label time", settings.time(slot).format(Clock.format), { setting = slot }, Modifier.width(fieldWidth), enabled = settings.asks(slot))
                            Switch(label, settings.asks(slot)) { actions.onChange(turn(slot, it)) }
                        }
                        RowDivider()
                    }
                    PageRow("Late-night reasons", "${settings.lateNightReasons.orEmpty().size} to choose from", { actions.onGo(SettingsPage.REASONS) })
                }
            }
        }
    }

    setting?.let { slot ->
        BottomSheet({ setting = null }) { leave ->
            TimePicker(CHECKINS.first { it.first == slot }.second, settings.time(slot), { time ->
                leave {
                    if (time != settings.time(slot)) actions.onChange(move(slot, time))
                    setting = null
                }
            }) { leave { setting = null } }
        }
    }
}

/** Before a reason in its row's key. */
private const val REASON = "reason-"

/** What the late-night check-in asks after Yes: at least one, in the order it lists them. */
@Composable
fun ReasonsPage(reasons: List<String>, onChange: (SettingsChanges) -> Unit) {
    val list = rememberLazyListState()
    val reorder = rememberReorder(list, REASON, reasons)
    val shown = reorder.shown(reasons) { it }
    /** The reason whose name is being changed: empty for a new one. */
    var naming by rememberSaveable { mutableStateOf<String?>(null) }
    fun save(reasons: List<String>) = onChange(SettingsChanges(lateNightReasons = reasons))

    SettingsList(list) {
        item("about") { Box(Modifier.padding(bottom = T.Space3)) { FieldLabel("The choices after Yes at the late-night check-in.") } }
        items(shown, key = { REASON + it }) { reason ->
            GripRow(reason, shown, reorder, { id, before -> save(reasons.moved(id, before)) }, onOpen = { naming = reason }) {
                Text(reason, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).padding(vertical = T.Space2))
                if (reasons.size > 1) QuietIconButton(Icons.Trash, "Delete $reason", { save(reasons - reason) })
            }
        }
        if (reasons.size < REASONS_MAX) item("add") { AddRow("Add a reason", alone = reasons.isEmpty()) { naming = "" } }
    }

    naming?.let { reason ->
        BottomSheet({ naming = null }) { leave ->
            NameSheet("Add a reason".takeIf { reason.isEmpty() } ?: "Reason", reason, REASON_MAX, taken = reasons - reason, onClose = { leave { naming = null } }) { name ->
                leave {
                    if (reason.isEmpty()) save(reasons + name) else if (name != reason) save(reasons.map { if (it == reason) name else it })
                    naming = null
                }
            }
        }
    }
}

@Composable
private fun Day(settings: Settings, actions: SettingsActions) = Group("Day") {
    Panel {
        ControlRow("Day ends at") {
            Dropdown(
                "Day ends at",
                dayEndHours.map { it to LocalTime.of(it, 0).format(Clock.format) },
                settings.dayEnds.hour,
                { actions.onChange(SettingsChanges(dayBoundaryHour = it)) },
                Modifier.width(fieldWidth),
            )
        }
        RowDivider()
        ControlRow("Time zone") {
            // A long city makes its field wider, up to where the name beside it still fits.
            PickField("Time zone", TimeZones.city(settings.timezone), { actions.onGo(SettingsPage.TIME_ZONE) }, Modifier.widthIn(min = fieldWidth, max = 180.dp))
        }
    }
    settings.dayBoundaryNext?.let { next ->
        val from = Instant.parse(next.from).atZone(ZoneId.systemDefault())
        FieldLabel("Starts ${from.format(weekday)} ${from.format(Clock.format)}. Days so far keep their dates.")
    }
    val here = ZoneId.systemDefault().id
    val away = remember(settings.timezone, here) { !TimeZones.sameClock(settings.timezone, here, Instant.now()) }
    if (away) {
        val city = TimeZones.city(here)
        Footer({ FieldLabel("This phone's time zone is $city.") }) {
            QuietButton("Use $city", { actions.onChange(SettingsChanges(timezone = here)) }, small = true)
        }
    }
}

/** Every time zone, with a search over the cities and names. */
@Composable
fun TimeZonePage(chosen: String, zones: List<Zone>?, onPick: (String) -> Unit) = Column {
    val side = Modifier.padding(horizontal = T.Space4)
    val search = rememberTextFieldState()
    SearchField("Search time zones", search, side)
    if (zones == null) {
        Box(side.padding(top = T.Space3)) { FieldLabel("Loading…") }
        return@Column
    }
    val here = ZoneId.systemDefault().id
    val text = search.text.toString()
    val found = remember(zones, text, chosen, here) {
        // The chosen one and the phone's own come first, until something is typed.
        if (text.isBlank()) zones.sortedBy { if (TimeZones.same(it.id, chosen)) 0 else if (TimeZones.same(it.id, here)) 1 else 2 } else TimeZones.find(zones, text)
    }
    if (found.isEmpty()) Box(side.padding(top = T.Space3)) { FieldLabel("No time zones match") }
    val list = rememberLazyListState()
    LaunchedEffect(text) { list.scrollToItem(0) }
    SettingsList(list) {
        itemsIndexed(found, key = { _, zone -> zone.id }) { n, zone ->
            val picked = TimeZones.same(zone.id, chosen)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .panelPart(first = n == 0, last = n == found.lastIndex)
                    .fillMaxWidth()
                    .selectable(selected = picked, role = Role.RadioButton) { onPick(if (picked) chosen else zone.id) }
                    .heightIn(min = 56.dp)
                    .padding(horizontal = T.Space4, vertical = T.Space2),
            ) {
                Column(Modifier.weight(1f)) {
                    Text(zone.city, style = MaterialTheme.typography.titleMedium, color = if (picked) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurface)
                    FieldLabel(if (TimeZones.same(zone.id, here)) "${zone.name} · This phone" else zone.name)
                }
                if (picked) Icon(Icons.Check, contentDescription = null, tint = CairnTheme.colors.accentStrong, modifier = Modifier.size(18.dp))
            }
        }
    }
}
