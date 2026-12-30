package app.cairn.android

import app.cairn.android.api.model.CalendarEvent
import app.cairn.android.today.EventEdits
import app.cairn.android.today.EventForm
import app.cairn.android.today.EventSpan
import app.cairn.android.ui.text
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.ObjectInputStream
import java.io.ObjectOutputStream
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.LocalTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** When an event is, and what a change to one sends (SPEC 4.3). */
class EventEditsTest {
    private val nyc = ZoneId.of("America/New_York")
    private val now = LocalDateTime.parse("2027-01-11T14:20:31")
    private val dinner = CalendarEvent(
        "dinner", "me", "Dinner", allDay = false, busyOnly = false, work = false, "2027-01-14T00:00:00.000Z", "2027-01-14T02:30:00.000Z", null, editable = true, recurring = false,
    )
    private val trip = dinner.copy(id = "trip", title = "Trip", allDay = true, start = "2027-01-15", end = "2027-01-18")

    private fun date(text: String) = LocalDate.parse(text)
    private fun time(text: String) = LocalTime.parse(text)
    private fun span(event: CalendarEvent) = EventSpan.of(event, now, nyc)
    private fun EventSpan.sent() = time(nyc).run { start to end }

    private fun change(event: CalendarEvent, after: EventForm.() -> EventForm) =
        EventForm.of(event, now, nyc).let { EventEdits.change(event, it, it.after(), nyc) }

    /** The same on the server, in google.test.ts. */
    @Test
    fun theIdGoogleWillHave() {
        assertEquals("bbf8615c93b0a66c6d707cb7e4af224426d03c020a95df4f66028ec286b6dd74", EventEdits.googleId("new-event-0001"))
    }

    @Test
    fun movingTheStartMovesTheEnd() {
        val event = span(dinner)
        assertEquals("by the phone's clock", LocalDateTime.parse("2027-01-13T19:00") to LocalDateTime.parse("2027-01-13T21:30"), event.day.atTime(event.start) to event.endsAt)
        val late = event.startingAt(time("23:00"))
        assertEquals("past midnight", LocalDateTime.parse("2027-01-14T01:30"), late.endsAt)
        assertEquals("the next such time after the start", LocalDateTime.parse("2027-01-13T23:45"), late.endingAt(time("23:45")).endsAt)
        assertEquals("a whole day at most", LocalDateTime.parse("2027-01-14T19:00"), event.endingAt(event.start).endsAt)
        assertEquals("2027-01-20T19:00:00-05:00" to "2027-01-20T21:30:00-05:00", event.on(date("2027-01-20")).sent())
    }

    @Test
    fun oneThatLastsForDaysStaysThatLong() {
        val cabin = span(dinner.copy(end = "2027-01-15T21:00:00.000Z"))
        assertEquals("2027-01-20T19:00:00-05:00" to "2027-01-22T16:00:00-05:00", cabin.on(date("2027-01-20")).sent())
        assertEquals("2027-01-13T01:00:00-05:00" to "2027-01-14T22:00:00-05:00", cabin.startingAt(time("01:00")).sent())
        assertEquals("it still ends on that day", "2027-01-15T09:00:00-05:00", cabin.endingAt(time("09:00")).sent().second)
        assertEquals(listOf(false, true, true, true, false), (12..16).map { date("2027-01-$it") in cabin })

        val days = span(trip)
        assertEquals("the last one counts here", date("2027-01-15") to date("2027-01-17"), days.day to days.lastDay)
        assertEquals("2027-02-01" to "2027-02-04", days.on(date("2027-02-01")).sent())
        assertEquals(listOf(false, true, true, true, false), (14..18).map { date("2027-01-$it") in days })
    }

    @Test
    fun itsTimeInWords() {
        fun text(start: String, end: String) = span(dinner.copy(start = start, end = end)).text(date("2027-01-11"))
        assertEquals("Wed, Jan 13 · 7:00 – 9:30 PM", span(dinner).text(date("2027-01-11")))
        assertEquals("Wed, Jan 13 · 11:30 AM – 12:15 PM", text("2027-01-13T16:30:00Z", "2027-01-13T17:15:00Z"))
        assertEquals("Wed, Jan 13 · 11:00 PM – Thu, 1:00 AM", text("2027-01-14T04:00:00Z", "2027-01-14T06:00:00Z"))
        assertEquals("a day long", "Wed, Jan 13 · 7:00 PM – Thu, 6:00 PM", text("2027-01-14T00:00:00Z", "2027-01-14T23:00:00Z"))
        assertEquals("Wed, Jan 13 · 7:00 PM – Fri, Jan 15, 4:00 PM", text("2027-01-14T00:00:00Z", "2027-01-15T21:00:00Z"))
        assertEquals("Fri, Jan 15 – Sun, Jan 17", span(trip).text(date("2027-01-11")))
        assertEquals("another year", "Fri, Jan 15, 2027", span(trip.copy(end = "2027-01-16")).text(date("2026-12-14")))
    }

    /** At 2 AM on March 14 the clocks go forward, and at 2 AM on November 7 back. */
    @Test
    fun theClocksChange() {
        val night = span(dinner).startingAt(time("01:30")).endingAt(time("03:30"))
        assertEquals("2027-03-14T01:30:00-05:00" to "2027-03-14T03:30:00-04:00", night.on(date("2027-03-14")).sent())
        val back = dinner.copy(start = "2027-11-07T05:30:00.000Z", end = "2027-11-07T06:15:00.000Z")
        assertEquals("1:30 to 1:15, 45 minutes later", 45, span(back).minutes)
        assertNull("left as it is", change(back) { this })
    }

    @Test
    fun onlyWhatWasChangedIsSent() {
        fun sent(event: CalendarEvent, after: EventForm.() -> EventForm) = change(event, after)?.run { "$kind $body" }
        assertNull(sent(dinner) { this })
        assertNull("there and back", sent(dinner) { copy(title = "Dinner ", span = span.copy(allDay = true).copy(allDay = false)) })
        assertNull("a space that was there", sent(dinner.copy(title = " Dinner")) { this })
        assertEquals("""event-edit {"title":"Dinner with Sam"}""", sent(dinner) { copy(title = " Dinner with Sam ") })
        assertEquals("""event-edit {"calendar_id":"home"}""", sent(dinner) { copy(calendarId = "home") })
        assertEquals(
            "with the time it had, so a newer one isn't lost",
            """event-edit {"all_day":false,"start":"2027-01-13T20:00:00-05:00","end":"2027-01-13T22:30:00-05:00","seen":{"all_day":false,"start":"2027-01-14T00:00:00.000Z","end":"2027-01-14T02:30:00.000Z"}}""",
            sent(dinner) { copy(span = span.startingAt(time("20:00"))) },
        )
        assertEquals(
            """event-edit {"all_day":true,"start":"2027-01-13","end":"2027-01-14","seen":{"all_day":false,"start":"2027-01-14T00:00:00.000Z","end":"2027-01-14T02:30:00.000Z"}}""",
            sent(dinner) { copy(span = span.copy(allDay = true)) },
        )
        assertEquals("the next full hour", "2027-01-15T15:00:00-05:00" to "2027-01-15T16:00:00-05:00", span(trip).copy(allDay = false).sent())
    }

    /** What's in the sheet, too, is put away when the app is left. */
    @Test
    fun itCanBePutAwayAndBroughtBack() {
        val form = EventForm.of(trip, now, nyc)
        val bytes = ByteArrayOutputStream().also { ObjectOutputStream(it).writeObject(form) }.toByteArray()
        assertEquals(form, ObjectInputStream(ByteArrayInputStream(bytes)).readObject())
    }

    @Test
    fun deletingItDropsWhatWasntSentYet() {
        val made = EventEdits.create("Haircut", span(dinner).time(nyc), null)
        val renamed = EventEdits.change(made.event!!, EventForm.of(made.event, now, nyc), EventForm.of(made.event, now, nyc).copy(title = "Trim"), nyc)!!
        val other = change(trip) { copy(title = "Away") }!!
        val gone = EventEdits.delete(renamed.event!!)
        // It may have reached Google all the same, so the deletion is always sent.
        assertEquals(listOf(other, gone), EventEdits.queued(listOf(made, other, renamed), listOf(gone)))
        assertEquals(listOf(made, renamed), EventEdits.queued(listOf(made), listOf(renamed)))
    }
}
