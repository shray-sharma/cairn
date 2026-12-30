package app.cairn.android.ui

import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.ContentTransform
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlexBox
import androidx.compose.foundation.layout.FlexWrap
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.wrapContentHeight
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.TextAutoSize
import androidx.compose.foundation.text.input.TextFieldLineLimits
import androidx.compose.foundation.text.input.TextFieldState
import androidx.compose.foundation.text.input.clearText
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalAccessibilityManager
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.ProgressBarRangeInfo
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.progressBarRangeInfo
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import app.cairn.android.ui.CairnTokens as T

// Components from docs/design-system/components. Sizes and colors come only from tokens.

/** From one page to another in the same place. */
val swap: AnimatedContentTransitionScope<*>.() -> ContentTransform =
    { fadeIn(tween(T.DurationBase, easing = T.EaseOut)) togetherWith fadeOut(snap()) }

private val buttonShape = RoundedCornerShape(T.RadiusMd)
private val buttonPadding = PaddingValues(horizontal = T.Space4)

/** Primary: the one accent action on a screen. */
@Composable
fun PrimaryButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    Button(
        onClick = onClick,
        enabled = enabled,
        shape = buttonShape,
        contentPadding = buttonPadding,
        colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.primary,
            contentColor = MaterialTheme.colorScheme.onPrimary,
            // Disabled is 50% opacity of the same button (Button README), not M3's grey.
            disabledContainerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.5f),
            disabledContentColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.5f),
        ),
        modifier = modifier.heightIn(min = T.SizeTouch),
    ) { Text(label, style = MaterialTheme.typography.labelLarge.copy(fontWeight = T.TypeTitle.fontWeight)) }
}

/** Secondary: any other real choice. [fill] and [border] are for the 2am "No". */
@Composable
fun SecondaryButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    fill: Color = CairnTheme.colors.surfaceRaised,
    border: Color = CairnTheme.colors.borderStrong,
    enabled: Boolean = true,
    icon: ImageVector? = null,
) {
    OutlinedButton(
        onClick = onClick,
        enabled = enabled,
        shape = buttonShape,
        contentPadding = buttonPadding,
        border = BorderStroke(1.dp, border),
        colors = ButtonDefaults.outlinedButtonColors(
            containerColor = fill,
            contentColor = MaterialTheme.colorScheme.onSurface,
            disabledContainerColor = fill.copy(alpha = 0.5f),
            disabledContentColor = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.5f),
        ),
        modifier = modifier.heightIn(min = T.SizeTouch),
    ) {
        if (icon != null) LabelIcon(icon)
        Text(label, style = MaterialTheme.typography.labelLarge, maxLines = 1, softWrap = false)
    }
}

/** Quiet: ways out (Skip, Done). */
@Composable
fun QuietButton(
    label: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
    /** Tighter padding, for two side by side. */
    tight: Boolean = false,
    /** Smaller words, inside a card. */
    small: Boolean = false,
    icon: ImageVector? = null,
) {
    TextButton(
        onClick = onClick,
        enabled = enabled,
        shape = buttonShape,
        contentPadding = if (small) PaddingValues(horizontal = T.Space2) else if (tight) PaddingValues(horizontal = T.Space3) else buttonPadding,
        colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurfaceVariant),
        modifier = modifier.heightIn(min = T.SizeTouch),
    ) {
        if (icon != null) LabelIcon(icon)
        Text(label, style = if (small) MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.W500) else MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun LabelIcon(icon: ImageVector) = Icon(icon, contentDescription = null, modifier = Modifier.padding(end = T.Space2).size(18.dp))

/** What's on the left, and buttons on the right. Where the text is large, they go on a line of their own. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun Footer(left: @Composable () -> Unit, modifier: Modifier = Modifier, gap: Dp = T.Space2, right: @Composable () -> Unit = {}) = FlowRow(
    itemVerticalAlignment = Alignment.CenterVertically,
    modifier = modifier.fillMaxWidth(),
) {
    left()
    Row(
        horizontalArrangement = Arrangement.spacedBy(gap, Alignment.End),
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.weight(1f),
    ) { right() }
}

/** Asks before something that can't be undone. */
@Composable
fun Ask(question: String, onYes: () -> Unit, onNo: () -> Unit, modifier: Modifier = Modifier) =
    Footer({ Text(question, style = MaterialTheme.typography.bodyLarge.balanced) }, modifier) {
        SecondaryButton("Yes", onYes)
        QuietButton("No", onNo, tight = true)
    }

/** What went wrong with the thing it's under. */
@Composable
fun Problem(text: String) =
    Text(text, style = MaterialTheme.typography.bodyMedium.balanced, color = CairnTheme.colors.attention, modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })

/** A field to search with, and a way to empty it. */
@Composable
fun SearchField(
    /** What's searched, for a screen reader. */
    label: String,
    text: TextFieldState,
    modifier: Modifier = Modifier,
    /** What it says while it's empty. */
    hint: String = "Search",
) {
    val focus = LocalFocusManager.current
    val style = MaterialTheme.typography.bodyLarge
    val shape = MaterialTheme.shapes.extraSmall
    BasicTextField(
        text,
        lineLimits = TextFieldLineLimits.SingleLine,
        textStyle = style.copy(color = MaterialTheme.colorScheme.onSurface),
        cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        onKeyboardAction = { focus.clearFocus() },
        decorator = { field ->
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(T.Space2),
                modifier = Modifier
                    .background(CairnTheme.colors.surfaceRaised, shape)
                    .border(1.dp, MaterialTheme.colorScheme.outline, shape)
                    .heightIn(min = T.SizeTouch)
                    .padding(start = T.Space3),
            ) {
                Icon(Icons.Search, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.Space5))
                Box(Modifier.weight(1f)) {
                    if (text.text.isEmpty()) Text(hint, style = style, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.clearAndSetSemantics {})
                    field()
                }
                // As tall as the field, which stays the same.
                if (text.text.isNotEmpty()) Box(Modifier.size(T.SizeTouch)) { QuietIconButton(Icons.X, "Clear", { text.clearText() }) }
            }
        },
        modifier = modifier.fillMaxWidth().semantics { contentDescription = label },
    )
}

/** An icon on its own, in a full touch target: the header's Settings, and Back. */
@Composable
fun QuietIconButton(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    tint: Color = MaterialTheme.colorScheme.onSurfaceVariant,
    enabled: Boolean = true,
) {
    IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.alpha(if (enabled) 1f else 0.5f)) {
        Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(T.Space5))
    }
}

/** An icon that turns something on or off, in a box while it's on. [label] is what a tap does, and [state] how it is now, for a screen reader. */
@Composable
fun IconToggle(icon: ImageVector, label: String, state: String, on: Boolean, onChange: (Boolean) -> Unit) {
    val colors = CairnTheme.colors
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(48.dp)
            .clip(buttonShape)
            .toggleable(value = on, role = Role.Switch, onValueChange = onChange)
            .semantics {
                contentDescription = label
                stateDescription = state
            },
    ) {
        Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
                .size(T.SizeTouch)
                .background(if (on) MaterialTheme.colorScheme.primaryContainer else Color.Transparent, buttonShape)
                .border(1.dp, if (on) colors.accentBorder else Color.Transparent, buttonShape),
        ) { Icon(icon, contentDescription = null, tint = if (on) colors.accentStrong else MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.Space5)) }
    }
}

/** A toggle pill for basics and tags: open, or ticked with a leading ✓. */
@Composable
fun Chip(label: String, selected: Boolean, modifier: Modifier = Modifier, sides: Dp = 14.dp, onToggle: (Boolean) -> Unit) {
    val colors = CairnTheme.colors
    Box(
        contentAlignment = Alignment.Center,
        modifier = modifier
            .heightIn(min = T.SizeTouch)
            .clip(CircleShape)
            .background(if (selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
            .border(1.dp, if (selected) colors.accentBorder else colors.borderStrong, CircleShape)
            .toggleable(value = selected, role = Role.Checkbox, onValueChange = onToggle)
            .padding(horizontal = sides),
    ) {
        Text(
            if (selected) "✓ $label" else label,
            style = MaterialTheme.typography.labelMedium,
            color = if (selected) colors.accentStrong else colors.textSoft,
        )
    }
}

/** One of a few, as chips that fill a line. Where the text is too large for that, they wrap at their own width. */
@Composable
fun <K> ChoiceChips(options: List<Pair<K, String>>, picked: K?, onPick: (K) -> Unit) {
    val fill = LocalDensity.current.fontScale <= 1.2f
    FlexBox(
        config = {
            wrap(FlexWrap.Wrap)
            gap(if (fill) 6.dp else T.Space2)
        },
        modifier = Modifier.fillMaxWidth(),
    ) {
        for ((option, label) in options) {
            Chip(label, option == picked, if (fill) Modifier.flex { grow(1f) } else Modifier, sides = if (fill) T.Space1 else 14.dp) { on -> if (on) onPick(option) }
        }
    }
}

/** The chip that opens a picker for a value that isn't in the row yet. */
@Composable
fun IconChip(icon: ImageVector, label: String, onClick: () -> Unit) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(T.SizeTouch)
            .clip(CircleShape)
            .border(1.dp, CairnTheme.colors.borderStrong, CircleShape)
            .clickable(role = Role.Button, onClick = onClick),
    ) { Icon(icon, contentDescription = label, tint = CairnTheme.colors.textSoft, modifier = Modifier.size(18.dp)) }
}

/** One of a few kinds or views, side by side in equal parts of the row. */
@Composable
fun <K> Segments(options: List<Pair<K, String>>, picked: K, modifier: Modifier = Modifier, onPick: (K) -> Unit) {
    val colors = CairnTheme.colors
    val style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.W500)
    Row(horizontalArrangement = Arrangement.spacedBy(T.Space1), modifier = modifier.fillMaxWidth().selectableGroup()) {
        for ((option, label) in options) {
            val on = option == picked
            Box(
                contentAlignment = Alignment.Center,
                modifier = Modifier
                    .weight(1f)
                    .minimumInteractiveComponentSize()
                    .heightIn(min = T.SizeControl)
                    .clip(buttonShape)
                    .background(if (on) MaterialTheme.colorScheme.primaryContainer else colors.surfaceRaised)
                    .border(1.dp, if (on) colors.accentBorder else colors.borderStrong, buttonShape)
                    .selectable(selected = on, role = Role.RadioButton) { onPick(option) }
                    .padding(horizontal = T.Space1),
            ) {
                Text(
                    label,
                    style = style,
                    // The phone's largest text gives way a little where a word wouldn't fit.
                    autoSize = TextAutoSize.StepBased(minFontSize = 12.sp, maxFontSize = style.fontSize),
                    color = if (on) colors.accentStrong else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    softWrap = false,
                )
            }
        }
    }
}

/** A setting that's on or off. The whole row turns it. */
@Composable
fun SwitchRow(label: String, on: Boolean, onChange: (Boolean) -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    modifier = Modifier.fillMaxWidth().toggleable(value = on, role = Role.Switch, onValueChange = onChange).heightIn(min = 48.dp),
) {
    Text(label, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.weight(1f))
    SwitchTrack(on)
}

/** On or off, in a row with something else that can be tapped. */
@Composable
fun Switch(label: String, on: Boolean, onChange: (Boolean) -> Unit) = Box(
    contentAlignment = Alignment.CenterEnd,
    modifier = Modifier.size(48.dp).toggleable(value = on, role = Role.Switch, onValueChange = onChange).semantics { contentDescription = label },
) { SwitchTrack(on) }

@Composable
private fun SwitchTrack(on: Boolean) {
    val color = if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline
    Box(
        contentAlignment = if (on) Alignment.CenterEnd else Alignment.CenterStart,
        modifier = Modifier
            .size(T.SizeTouch, 26.dp)
            .background(if (on) MaterialTheme.colorScheme.primaryContainer else Color.Transparent, CircleShape)
            .border(1.5.dp, color, CircleShape)
            .padding(horizontal = 4.5.dp),
    ) { Box(Modifier.size(17.dp).background(color, CircleShape)) }
}

/** The square box of something that's ticked, whose row or label does the ticking. */
@Composable
fun Tickbox(on: Boolean) {
    val shape = MaterialTheme.shapes.extraSmall
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier
            .size(T.Space5)
            .background(if (on) MaterialTheme.colorScheme.primary else Color.Transparent, shape)
            .border(1.5.dp, if (on) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outline, shape),
    ) { if (on) Icon(Icons.Check, contentDescription = null, tint = MaterialTheme.colorScheme.onPrimary, modifier = Modifier.size(14.dp)) }
}

/** How long a [Toast] stays, before the phone's own accessibility setting for it. */
private const val TOAST_MS = 6000L

/**
 * A short line at the bottom about something that isn't on the screen ([about]): it was deleted, with
 * the way back as the [action], or it was added somewhere else.
 */
@Composable
fun Toast(about: Any?, text: String, onGone: () -> Unit, modifier: Modifier = Modifier, action: String? = null, onAction: () -> Unit = {}) {
    val accessibility = LocalAccessibilityManager.current
    // It says the same while it goes away.
    var said by remember { mutableStateOf(text) }
    var offered by remember { mutableStateOf(action) }
    if (about != null) {
        said = text
        offered = action
        LaunchedEffect(about) {
            delay(accessibility?.calculateRecommendedTimeoutMillis(TOAST_MS, containsText = true, containsControls = action != null) ?: TOAST_MS)
            onGone()
        }
    }
    AnimatedVisibility(
        about != null,
        enter = fadeIn(tween(T.DurationBase, easing = T.EaseOut)),
        exit = fadeOut(tween(T.DurationFast, easing = T.EaseIn)),
        modifier = modifier,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier
                .background(CairnTheme.colors.surfaceRaised, buttonShape)
                .border(1.dp, CairnTheme.colors.borderStrong, buttonShape)
                .heightIn(min = T.SizeTouch)
                .padding(start = T.Space4, end = if (offered == null) T.Space4 else T.Space1)
                .semantics { liveRegion = LiveRegionMode.Polite },
        ) {
            Text(said, style = MaterialTheme.typography.bodyMedium.balanced, modifier = Modifier.weight(1f, fill = false).padding(vertical = T.Space2))
            offered?.let { QuietButton(it, onAction, tight = true) }
        }
    }
}

/** A bordered card. */
@Composable
fun Panel(modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val shape = MaterialTheme.shapes.large
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, shape),
        content = content,
    )
}

/** One row of a [Panel] that's made of a list's own rows, with the line between it and the one before. */
@Composable
fun Modifier.panelPart(first: Boolean = false, last: Boolean = false): Modifier {
    val fill = MaterialTheme.colorScheme.surfaceContainer
    val line = MaterialTheme.colorScheme.outlineVariant
    val divider = CairnTheme.colors.divider
    return drawBehind {
        val width = 1.dp.toPx()
        val radius = T.RadiusXl.toPx()
        // It goes on past the row where the panel does, so only the panel's own edges show.
        val top = if (first) 0f else -radius * 2
        val bottom = size.height + if (last) 0f else radius * 2
        clipRect {
            drawRoundRect(fill, Offset(0f, top), Size(size.width, bottom - top), CornerRadius(radius))
            if (!first) drawRect(divider, size = Size(size.width, width))
            drawRoundRect(line, Offset(width / 2, top + width / 2), Size(size.width - width, bottom - top - width), CornerRadius(radius - width / 2), Stroke(width))
        }
    }
}

/** Between two rows of a [Panel]. */
@Composable
fun RowDivider() = HorizontalDivider(color = CairnTheme.colors.divider)

/** A row of a [Panel]: what it is, a line under that, and what's done with it at the end. */
@Composable
fun PanelRow(title: String, below: String, modifier: Modifier = Modifier, icon: ImageVector? = null, end: @Composable () -> Unit = {}) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
    modifier = modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = T.Space4, end = T.Space3, top = T.Space2, bottom = T.Space2),
) {
    if (icon != null) RowIcon(icon)
    TitleAndLine(title, below, Modifier.weight(1f))
    end()
}

/** A row of a [Panel] with only a name and its control, which goes under it where the text is large. */
@Composable
fun ControlRow(title: String, modifier: Modifier = Modifier, end: @Composable () -> Unit) = Footer(
    { Text(title, style = MaterialTheme.typography.titleMedium) },
    modifier.heightIn(min = 48.dp).wrapContentHeight().padding(start = T.Space4, end = T.Space3, top = T.Space1, bottom = T.Space1),
    gap = T.Space3,
    right = end,
)

/** A row of a [Panel] that only says something: what it is, and at the end what's true of it, which wraps if it's long. */
@Composable
fun FactRow(title: String, value: String) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space3),
    modifier = Modifier
        .fillMaxWidth()
        .semantics(mergeDescendants = true) {}
        .heightIn(min = 48.dp)
        .padding(horizontal = T.Space4, vertical = T.Space2),
) {
    Text(title, style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(value, style = MaterialTheme.typography.bodyLarge.balanced, textAlign = TextAlign.End, modifier = Modifier.weight(1f))
}

/** A row of a [Panel] that opens a page: its name, and a line on how it stands. */
@Composable
fun PageRow(title: String, about: String?, onOpen: () -> Unit, icon: ImageVector? = null) = OpenRow(onOpen, Modifier.heightIn(min = 64.dp)) {
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        if (icon != null) RowIcon(icon)
        TitleAndLine(title, about)
    }
}

@Composable
private fun RowIcon(icon: ImageVector) = Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(T.Space5))

@Composable
private fun TitleAndLine(title: String, line: String?, modifier: Modifier = Modifier) = Column(modifier.padding(vertical = 2.dp), Arrangement.spacedBy(1.dp)) {
    Text(title, style = MaterialTheme.typography.titleMedium)
    if (line != null) FieldLabel(line)
}

/** A row that opens something, with its ›. */
@Composable
fun OpenRow(onOpen: () -> Unit, modifier: Modifier = Modifier, content: @Composable () -> Unit) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space2),
    modifier = modifier
        .fillMaxWidth()
        .clickable(onClickLabel = "Open", role = Role.Button, onClick = onOpen)
        .heightIn(min = 56.dp)
        .padding(start = T.Space4, end = T.Space3, top = T.Space2, bottom = T.Space2),
) {
    Column(Modifier.weight(1f)) { content() }
    Icon(Icons.ChevronRight, contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.size(18.dp))
}

/** How far something is, from 0 to 1. [label] is what, for a screen reader. */
@Composable
fun ProgressBar(label: String, part: Float) {
    val shown by animateFloatAsState(part.coerceIn(0f, 1f), tween(T.DurationSlow, easing = T.EaseOut), label = "progress")
    Box(
        Modifier
            .fillMaxWidth()
            .height(6.dp)
            .background(T.BgSunken, CircleShape)
            .semantics {
                contentDescription = label
                progressBarRangeInfo = ProgressBarRangeInfo(part.coerceIn(0f, 1f), 0f..1f)
            },
    ) { Box(Modifier.fillMaxHeight().fillMaxWidth(shown).background(MaterialTheme.colorScheme.primary, CircleShape)) }
}

/** Section label: uppercase overline in text-muted. */
@Composable
fun Overline(text: String) =
    Text(text.uppercase(), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)

/** Supporting label above a field or group, e.g. "Energy (optional)". */
@Composable
fun FieldLabel(text: String) =
    Text(text, style = MaterialTheme.typography.bodyMedium.balanced, color = MaterialTheme.colorScheme.onSurfaceVariant)

/**
 * The top of a card about one thing (the server, Google Calendar): its icon in a box, its name, and
 * how it stands under that, in [StatusLine]s. For what can be turned on, that's a [pill] beside the name.
 */
@Composable
fun StatusHead(
    icon: ImageVector,
    name: String,
    accent: Boolean,
    modifier: Modifier = Modifier,
    pill: String? = null,
    state: @Composable ColumnScope.() -> Unit = {},
) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp),
    modifier = Modifier.padding(T.Space4),
) {
    Box(
        contentAlignment = Alignment.Center,
        modifier = Modifier.size(T.SizeTouch).background(if (accent) MaterialTheme.colorScheme.primaryContainer else CairnTheme.colors.surfaceRaised, MaterialTheme.shapes.medium),
    ) {
        val tint = if (accent) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurfaceVariant
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(T.Space5))
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(2.dp)) {
        // The pill goes under the name where large text leaves no room.
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(T.Space2),
            verticalArrangement = Arrangement.spacedBy(2.dp),
            itemVerticalAlignment = Alignment.CenterVertically,
        ) {
            Text(name, style = MaterialTheme.typography.titleLarge)
            if (pill != null) StatusPill(pill, accent)
        }
        state()
    }
}

/** So many dp at the normal text size, and more with larger text. */
@Composable
private fun withText(size: Int) = with(LocalDensity.current) { size.sp.toDp() }

/** How something stands, in a word or two; with a check once it's [on]. Not a chip: nothing happens when it's tapped. */
@Composable
private fun StatusPill(text: String, on: Boolean) = Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(T.Space1),
    modifier = Modifier
        .background(if (on) MaterialTheme.colorScheme.primaryContainer else CairnTheme.colors.surfaceRaised, CircleShape)
        .heightIn(min = withText(22))
        .padding(start = if (on) 7.dp else T.Space2, end = T.Space2),
) {
    val color = if (on) CairnTheme.colors.accentStrong else MaterialTheme.colorScheme.onSurfaceVariant
    if (on) Icon(Icons.Check, contentDescription = null, tint = color, modifier = Modifier.size(withText(12)))
    Text(text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.W600, color = color)
}

@Composable
fun StatusLine(text: String, modifier: Modifier = Modifier, color: Color = MaterialTheme.colorScheme.onSurfaceVariant) =
    Text(text, style = MaterialTheme.typography.bodyMedium.balanced, color = color, modifier = modifier)
