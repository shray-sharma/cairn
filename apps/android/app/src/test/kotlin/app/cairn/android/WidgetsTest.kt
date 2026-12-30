package app.cairn.android

import app.cairn.android.api.model.CalendarDay
import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.api.model.DaysResponse
import app.cairn.android.api.model.TaskSource
import app.cairn.android.today.Today
import app.cairn.android.widget.Widgets
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WidgetsTest {
    private fun event(id: String, start: String, end: String, allDay: Boolean = false) =
        CalendarEvent(id, "c", id, allDay, busyOnly = false, work = false, start, end, null, editable = false, recurring = false)

    private val nyc = ZoneId.of("America/New_York")
    private val today = LocalDate.parse("2027-01-11")

    @Test
    fun hideWorkLeavesOutBusyOnlyEvents() {
        val busy = CalendarEvent("work", "w", "Busy", allDay = false, busyOnly = true, work = true, "2027-01-12T15:00:00.000Z", "2027-01-12T16:00:00.000Z", null, editable = false, recurring = false)
        val days = DaysResponse(
            today = "2027-01-11",
            days = listOf(
                CalendarDay("2027-01-12", listOf(busy), emptyList()),
                CalendarDay("2027-01-13", listOf(busy.copy(id = "w2"), event("lunch", "2027-01-13T17:00:00.000Z", "2027-01-13T18:00:00.000Z")), emptyList()),
            ),
        )
        val now = Instant.parse("2027-01-11T12:00:00Z")
        assertEquals(listOf("work", "w2", "lunch"), Today.agenda(days, "2027-01-11", now).flatMap { d -> d.events.map { it.id } })
        // A day with only work events drops out entirely.
        val hidden = Today.agenda(days, "2027-01-11", now, hideWork = true)
        assertEquals(listOf(LocalDate.parse("2027-01-13")), hidden.map { it.date })
        assertEquals(listOf("lunch"), hidden.single().events.map { it.id })
    }

    @Test
    fun cantReachCairnOnlyAfterAnHourWithoutContact() {
        val now = 10_000_000_000L
        fun said(minutes: Long?, server: String? = "https://pc.example.ts.net") =
            Widgets.unreachable(minutes?.let { now - it * 60_000 }, now, server, ZoneId.of("America/New_York"))?.text
        assertNull(said(null))
        assertNull(said(59))
        assertEquals("Can't reach Cairn. Check Tailscale.", said(61))
        assertEquals("not where it isn't used", "Can't reach Cairn", said(61, "https://192.168.1.20:8443"))
        assertNull("only at home", said(59, null))
        assertEquals("Synced 12:45 PM", said(61, null))
        assertEquals("Synced yesterday", said(61 + 24 * 60, null))
    }

    @Test
    fun agendaSkipsWhatsOverAndEmptyDays() {
        val days = DaysResponse(
            today = "2027-01-10",
            days = listOf(
                CalendarDay("2027-01-10", listOf(event("yesterday", "2027-01-10", "2027-01-11", allDay = true)), emptyList()),
                CalendarDay(
                    "2027-01-11",
                    listOf(
                        event("trip", "2027-01-11", "2027-01-13", allDay = true),
                        event("over", "2027-01-11T12:00:00.000Z", "2027-01-11T13:00:00.000Z"),
                        event("soon", "2027-01-11T15:00:00.000Z", "2027-01-11T16:00:00.000Z"),
                    ),
                    emptyList(),
                ),
                CalendarDay("2027-01-12", listOf(event("trip", "2027-01-11", "2027-01-13", allDay = true)), emptyList()),
                CalendarDay("2027-01-13", emptyList(), emptyList()),
            ),
        )
        val agenda = Today.agenda(days, "2027-01-11", Instant.parse("2027-01-11T14:00:00Z"))
        assertEquals(listOf(today, today.plusDays(1)), agenda.map { it.date })
        assertEquals(listOf("trip", "soon"), agenda[0].events.map { it.id })
        assertEquals(listOf("trip"), agenda[1].events.map { it.id })
    }

    @Test
    fun decodesTodayWithANextAction() {
        val json = """
            {"logical_date":"2027-01-11","is_today":true,"starts_at":"2027-01-11T10:00:00.000Z",
             "ends_at":"2027-01-12T10:00:00.000Z",
             "events":[{"id":"e","calendar_id":"c","title":"Standup","all_day":false,"busy_only":false,"work":false,
                        "start":"2027-01-11T15:00:00.000Z","end":"2027-01-11T15:15:00.000Z","html_link":null,"editable":false,"recurring":false}],
             "picks":[{"id":"t","title":"Taxes","description":null,"status":"open","parent_id":null,
                       "scheduled_date":null,"due_date":null,"starred":false,"pick_date":"2027-01-11",
                       "pick_order":0,"rolled_count":0,"source":"capture","created_at":"2027-01-01T00:00:00.000Z",
                       "completed_at":null}],
             "backlog":[],"goals":[],"phone_screen_time":null,"subtasks":[],"basics":[],"done_basic_ids":[],
             "next":{"kind":"event","event":{"id":"e","calendar_id":"c","title":"Standup","all_day":false,
                     "busy_only":false,"work":false,"start":"2027-01-11T15:00:00.000Z","end":"2027-01-11T15:15:00.000Z","html_link":null,"editable":false,"recurring":false}}}
        """
        val today = decodeToday(CairnJson.parseToJsonElement(json) as kotlinx.serialization.json.JsonObject)
        assertEquals("Taxes", today.picks.single().title)
        assertEquals(TaskSource.CAPTURE, today.picks.single().source)
        assertNull(today.next)
    }
}
