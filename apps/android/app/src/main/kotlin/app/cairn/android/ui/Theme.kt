package app.cairn.android.ui

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontVariation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.unit.sp
import app.cairn.android.R
import app.cairn.android.ui.CairnTokens as T

// One dark theme, no dynamic color (docs/design-system/platforms.md). Values come only from
// CairnTokens, which is generated from tokens.json.

/** Token roles Material 3 has no slot for, read with `CairnTheme.colors`. */
@Immutable
data class CairnColors(
    val surfaceRaised: Color = T.SurfaceRaised,
    val borderStrong: Color = T.BorderStrong,
    val divider: Color = T.Divider,
    val textSoft: Color = T.TextSoft,
    val textSubtle: Color = T.TextSubtle,
    val accentStrong: Color = T.AccentStrong,
    val accentBorder: Color = T.AccentBorder,
    val night: Color = T.Night,
    val nightBorder: Color = T.NightBorder,
    val nightSurface: Color = T.NightSurface,
    val attention: Color = T.Attention,
)

private val LocalCairnColors = staticCompositionLocalOf { CairnColors() }

private val colorScheme = darkColorScheme(
    background = T.Bg,
    surface = T.Bg,
    surfaceContainerLowest = T.Bg,
    surfaceContainerLow = T.Surface,
    surfaceContainer = T.Surface,
    surfaceContainerHigh = T.SurfaceRaised,
    surfaceContainerHighest = T.SurfaceRaised,
    surfaceVariant = T.SurfaceRaised,
    onBackground = T.Text,
    onSurface = T.Text,
    onSurfaceVariant = T.TextMuted,
    primary = T.Accent,
    onPrimary = T.OnAccent,
    primaryContainer = T.AccentSoft,
    onPrimaryContainer = T.AccentStrong,
    secondary = T.Accent,
    onSecondary = T.OnAccent,
    secondaryContainer = T.Event,
    onSecondaryContainer = T.EventText,
    tertiaryContainer = T.Night,
    onTertiaryContainer = T.Text,
    outline = T.BorderControl,
    outlineVariant = T.Border,
    error = T.Danger,
    onError = T.BgSunken,
)

private fun inter(weight: Int) =
    Font(R.font.inter_variable, FontWeight(weight), variationSettings = FontVariation.Settings(FontVariation.weight(weight)))

val Inter = FontFamily(inter(400), inter(500), inter(600))

private fun TextStyle.inter() = copy(fontFamily = Inter)

/** For the app's own sentences: lines of about the same length, so the last isn't a single word. */
val TextStyle.balanced get() = copy(lineBreak = LineBreak.Heading)

private val typography = Typography(
    headlineSmall = T.TypePageTitle.copy(fontSize = 28.sp, lineHeight = 34.sp).inter(),
    titleLarge = T.TypeTitle.inter(),
    titleMedium = T.TypeItem.inter(),
    bodyLarge = T.TypeBody.copy(fontSize = 15.sp, lineHeight = 22.sp).inter(),
    bodyMedium = T.TypeSecondary.inter(),
    bodySmall = T.TypeCaption.inter(),
    labelLarge = T.TypeItem.inter(),
    labelMedium = T.TypeSecondary.inter(),
    labelSmall = T.TypeOverline.inter(),
)

private val shapes = Shapes(
    extraSmall = RoundedCornerShape(T.RadiusSm),
    small = RoundedCornerShape(T.RadiusMd),
    medium = RoundedCornerShape(T.RadiusLg),
    large = RoundedCornerShape(T.RadiusXl),
)

object CairnTheme {
    val colors: CairnColors
        @Composable get() = LocalCairnColors.current
}

@Composable
fun CairnTheme(content: @Composable () -> Unit) {
    CompositionLocalProvider(LocalCairnColors provides CairnColors()) {
        MaterialTheme(colorScheme = colorScheme, typography = typography, shapes = shapes, content = content)
    }
}
