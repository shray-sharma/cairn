package app.cairn.android.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.unit.dp

/** Lucide icons (ISC license, lucide.dev), tinted by Icon. */
object Icons {
    val Mic by lucide("mic", "M12 19v3", "M19 10v2a7 7 0 0 1-14 0v-2", "M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z")
    val Pen by lucide(
        "square-pen",
        "M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7",
        "M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z",
    )
    val Play by lucide("play", "M6 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L7.5 3.64A1 1 0 0 0 6 4.5z")
    val Pause by lucide(
        "pause",
        "M7 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z",
        "M15 4h2a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z",
    )
    val Search by lucide("search", "M19 11a8 8 0 1 1-16 0a8 8 0 0 1 16 0Z", "m21 21-4.3-4.3")
    val More by lucide("ellipsis", "M6 12a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M13 12a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M20 12a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z")
    val Grip by lucide(
        "grip-vertical",
        "M10 5a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M10 12a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M10 19a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z",
        "M16 5a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M16 12a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z", "M16 19a1 1 0 1 1-2 0a1 1 0 0 1 2 0Z",
    )
    val Settings by lucide(
        "settings",
        "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 " +
            "2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 " +
            "2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 " +
            "0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22" +
            "-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
        "M15 12a3 3 0 1 1-6 0a3 3 0 0 1 6 0Z",
    )
    val Check by lucide("check", "M20 6 9 17l-5-5", stroke = 3f)
    val ChevronDown by lucide("chevron-down", "m6 9 6 6 6-6")
    val ChevronLeft by lucide("chevron-left", "m15 18-6-6 6-6")
    val ChevronRight by lucide("chevron-right", "m9 18 6-6-6-6")
    val ArrowLeft by lucide("arrow-left", "m12 19-7-7 7-7", "M19 12H5")
    val X by lucide("x", "M18 6 6 18", "m6 6 12 12")
    val Plus by lucide("plus", "M5 12h14", "M12 5v14", stroke = 2f)
    val List by lucide("list", "M3 5h.01", "M3 12h.01", "M3 19h.01", "M8 5h13", "M8 12h13", "M8 19h13")
    val ListChecks by lucide("list-checks", "m3 17 2 2 4-4", "m3 7 2 2 4-4", "M13 6h8", "M13 12h8", "M13 18h8")
    val Calendar by lucide("calendar", "M8 2v4", "M16 2v4", "M5 4h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z", "M3 10h18")
    val Journal by lucide(
        "book-open",
        "M12 7v14",
        "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z",
    )
    val Briefcase by lucide("briefcase", "M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2", "M4 6h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2Z")
    val BriefcaseOff by lucide(
        "briefcase-off",
        "M16 6V4a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2",
        "M10 6h10a2 2 0 0 1 2 2v10",
        "M18 20H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h2",
        "m2 2 20 20",
    )
    val Clock by lucide("clock", "M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0Z", "M12 7v5l3 2")
    val CheckSquare by lucide("square-check", "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z", "m8 12 3 3 5-6")
    val Phone by lucide("smartphone", "M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z", "M12 18h.01")
    val Devices by lucide(
        "monitor-smartphone",
        "M18 8V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h8", "M10 19v-4", "M7 19h5",
        "M18 12h2a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2Z",
    )
    val Server by lucide(
        "server",
        "M4 2h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z", "M4 14h16a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2Z",
        "M6 6h.01", "M6 18h.01",
    )
    val Monitor by lucide("monitor", "M4 3h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z", "M8 21h8", "M12 17v4")
    val WifiOff by lucide(
        "wifi-off",
        "M12 20h.01", "M8.5 16.43a5 5 0 0 1 7 0", "M5 12.86a10 10 0 0 1 5.17-2.69", "M19 12.86a10 10 0 0 0-2-1.52",
        "M2 8.82a15 15 0 0 1 4.18-2.64", "M22 8.82a15 15 0 0 0-11.29-3.76", "m2 2 20 20",
    )
    val Shield by lucide(
        "shield",
        "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
    )
    val Info by lucide("info", "M21 12a9 9 0 1 1-18 0a9 9 0 0 1 18 0Z", "M12 16v-4", "M12 8h.01")
    val History by lucide("history", "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2")
    val ListPlus by lucide("list-plus", "M11 12H3", "M16 6H3", "M16 18H3", "M18 9v6", "M21 12h-6")
    val Pin by lucide(
        "pin",
        "M12 17v5",
        "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79" +
            "l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z",
    )
    val PinOff by lucide(
        "pin-off",
        "M12 17v5",
        "M15 9.34V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H7.89",
        "m2 2 20 20",
        "M9 9v1.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h11",
    )
    val ExternalLink by lucide("external-link", "M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6")
    val Repeat by lucide("repeat", "m17 2 4 4-4 4", "M3 11v-1a4 4 0 0 1 4-4h14", "m7 22-4-4 4-4", "M21 13v1a4 4 0 0 1-4 4H3")
    val SkipForward by lucide("skip-forward", "M5 4l10 8-10 8Z", "M19 5v14")
    val Minus by lucide("minus", "M5 12h14", stroke = 2f)
    val Undo by lucide("undo-2", "M9 14 4 9l5-5", "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11")
    val Flag by lucide("flag", "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z", "M4 22v-7")
    val Trash by lucide(
        "trash-2",
        "M3 6h18",
        "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6",
        "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2",
        "M10 11v6",
        "M14 11v6",
    )

    private fun lucide(name: String, vararg paths: String, stroke: Float = 1.75f) = lazy {
        ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
            for (d in paths) {
                addPath(
                    PathParser().parsePathString(d).toNodes(),
                    stroke = SolidColor(Color.White),
                    strokeLineWidth = stroke,
                    strokeLineCap = StrokeCap.Round,
                    strokeLineJoin = StrokeJoin.Round,
                )
            }
        }.build()
    }
}
