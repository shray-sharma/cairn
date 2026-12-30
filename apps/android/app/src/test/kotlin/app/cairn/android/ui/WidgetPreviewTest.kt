package app.cairn.android.ui

import android.appwidget.AppWidgetHostView
import android.appwidget.AppWidgetManager
import android.content.pm.PackageManager.GET_META_DATA
import android.content.pm.PackageManager.GET_RECEIVERS
import android.content.res.XmlResourceParser
import android.widget.RemoteViews
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Test
import org.robolectric.RuntimeEnvironment
import org.xmlpull.v1.XmlPullParser

private const val ANDROID = "http://schemas.android.com/apk/res/android"

/** What the home screen shows when a widget is added. Without a layout for it, it says that it can't load the widget. */
class WidgetPreviewTest : ScreenTest() {
    private val app = RuntimeEnvironment.getApplication()

    /** Every widget in the manifest by its name, with what [read] finds in its description. */
    private fun <T> widgets(read: (XmlResourceParser) -> T): Map<String, T> {
        val receivers = app.packageManager.getPackageInfo(app.packageName, GET_RECEIVERS or GET_META_DATA).receivers.orEmpty()
        return receivers.mapNotNull { receiver ->
            val about = receiver.metaData?.getInt(AppWidgetManager.META_DATA_APPWIDGET_PROVIDER)?.takeIf { it != 0 } ?: return@mapNotNull null
            val xml = app.resources.getXml(about)
            while (xml.next() != XmlPullParser.START_TAG) Unit
            receiver.nonLocalizedLabel.toString() to read(xml)
        }.toMap()
    }

    private fun previews() = widgets { it.getAttributeResourceValue(ANDROID, "previewLayout", 0) }

    /** RemoteViews, as only some views may be in a widget, and the home screen refuses the others. */
    private fun preview(name: String) {
        val layout = previews().getValue(name)
        assertNotEquals(0, layout)
        show {
            Box(Modifier.fillMaxSize().padding(16.dp)) {
                AndroidView({ AppWidgetHostView(it).apply { addView(RemoteViews(app.packageName, layout).apply(it, this)) } }, Modifier.size(316.dp, 250.dp))
            }
        }
        picture("widget-preview-" + name.lowercase())
    }

    @Test
    fun everyWidget() = assertEquals(setOf("Today", "Agenda"), previews().keys)

    /** Three rows each: a page has six on most phones, and a home screen gives a widget that doesn't fit a page of its own. */
    @Test
    fun bothFitOnOnePage() = assertEquals(mapOf("Today" to 3, "Agenda" to 3), widgets { it.getAttributeIntValue(ANDROID, "targetCellHeight", 0) })

    @Test
    fun today() = preview("Today")

    @Test
    fun agenda() = preview("Agenda")
}
