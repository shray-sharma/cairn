// Generated from docs/design-system/tokens.json by scripts/design-tokens.ts. Do not edit.
package app.cairn.android.ui

import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp

/** Raw design tokens. Screens use [CairnColors], MaterialTheme and these sizes; never hex values. */
object CairnTokens {
    val Bg = Color(0xFF15171A)
    val BgSunken = Color(0xFF0F1113)
    val Surface = Color(0xFF1A1D20)
    val SurfaceRaised = Color(0xFF212428)
    val Border = Color(0xFF2A2E33)
    val BorderStrong = Color(0xFF33383E)
    val BorderControl = Color(0xFF6D757E)
    val Divider = Color(0xFF25292D)
    val Text = Color(0xFFE8EAED)
    val TextMuted = Color(0xFF9AA3AD)
    val TextSubtle = Color(0xFF81898F)
    val TextSoft = Color(0xFFC9CED4)
    val Accent = Color(0xFF6CC4B4)
    val AccentStrong = Color(0xFF9FDCCF)
    val AccentSoft = Color(0xFF223D38)
    val AccentBorder = Color(0xFF2F5A52)
    val OnAccent = Color(0xFF0F1113)
    val Event = Color(0xFF22324A)
    val EventText = Color(0xFF9CC3F5)
    val Lantern = Color(0xFFD9485A)
    val Night = Color(0xFF2D1A24)
    val NightBorder = Color(0xFF7A3A4F)
    val NightSurface = Color(0xFF1C1719)
    val Attention = Color(0xFFE3B48A)
    val Danger = Color(0xFFE0A3A3)
    val CatGames = Color(0xFFA99AD8)
    val CatYoutube = Color(0xFFE3B48A)
    val CatReddit = Color(0xFFD9485A)
    val CatTwitch = Color(0xFF8FB4EF)
    val CatSocial = Color(0xFF86BD8A)
    val CatVideo = Color(0xFFC48BB4)
    val CatOther = Color(0xFF5F666E)
    val Mood1 = Color(0xFFF07F3C)
    val Mood2 = Color(0xFFECC56D)
    val Mood3 = Color(0xFF959EA8)
    val Mood4 = Color(0xFF7FB3F0)
    val Mood5 = Color(0xFF3B8EF2)

    val Space1 = 4.dp
    val Space2 = 8.dp
    val Space3 = 12.dp
    val Space4 = 16.dp
    val Space5 = 20.dp
    val Space6 = 24.dp
    val Space8 = 32.dp
    val RadiusSm = 6.dp
    val RadiusMd = 8.dp
    val RadiusLg = 12.dp
    val RadiusXl = 14.dp
    val RadiusFull = 999.dp
    val SizeTouch = 44.dp
    val SizeControl = 36.dp
    val SizeControlSm = 32.dp
    val SizeFace = 52.dp
    val SizeFacePopup = 56.dp
    val SizeFacePhone = 62.dp
    val SizeIcon = 16.dp

    /** Motion (docs/design-system/motion.md): durations in ms and easing curves. */
    const val DurationFast = 120
    const val DurationBase = 180
    const val DurationSlow = 240
    val EaseOut = CubicBezierEasing(0.2f, 0f, 0f, 1f)
    val EaseIn = CubicBezierEasing(0.4f, 0f, 1f, 1f)
    val EaseStandard = CubicBezierEasing(0.4f, 0f, 0.2f, 1f)

    /** Type styles without a font family; the theme adds Inter. */
    val TypePageTitle = TextStyle(fontSize = 26.sp, lineHeight = 32.sp, fontWeight = FontWeight.W600)
    val TypeTitle = TextStyle(fontSize = 18.sp, lineHeight = 24.sp, fontWeight = FontWeight.W600)
    val TypeItem = TextStyle(fontSize = 15.sp, lineHeight = 22.sp, fontWeight = FontWeight.W500)
    val TypeBody = TextStyle(fontSize = 14.sp, lineHeight = 20.sp, fontWeight = FontWeight.W400)
    val TypeSecondary = TextStyle(fontSize = 13.sp, lineHeight = 18.sp, fontWeight = FontWeight.W400)
    val TypeCaption = TextStyle(fontSize = 12.sp, lineHeight = 16.sp, fontWeight = FontWeight.W400)
    val TypeOverline = TextStyle(fontSize = 11.sp, lineHeight = 14.sp, fontWeight = FontWeight.W500, letterSpacing = 0.08.em)
    val TypeNumeric = TextStyle(fontSize = 22.sp, lineHeight = 28.sp, fontWeight = FontWeight.W600)
}
