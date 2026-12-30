package app.cairn.android

import app.cairn.android.api.model.CaptureItemType
import app.cairn.android.api.model.ConfirmCaptureRequest
import app.cairn.android.api.model.NewEventInput
import app.cairn.android.today.EventEdits
import app.cairn.android.today.NewItem
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.ObjectInputStream
import java.io.ObjectOutputStream
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** What the add sheet sends (SPEC 4.11). */
class NewItemTest {
    private val nyc = ZoneId.of("America/New_York")
    private val today = LocalDate.parse("2027-01-11")
    private val blank = NewItem.blank(LocalDateTime.parse("2027-01-11T14:20:31"))
    private val event = blank.of(CaptureItemType.EVENT, today).copy(title = "Haircut")

    private fun NewItem.sends() = changes(today, nyc).map { "${it.kind} ${it.body}" }

    private fun NewItem.eventSent() = changes(today, nyc).single().let { op ->
        assertEquals("event", op.kind)
        op to CairnJson.decodeFromString(NewEventInput.serializer(), op.body)
    }

    @Test
    fun aTaskForTodayIsAPick() {
        fun new(title: String, date: String?) =
            """new {"title":"$title","description":null,"status":"open","parent_id":null,"scheduled_date":$date,"due_date":null,"starred":false}"""
        val task = blank.copy(title = "  Taxes ")
        assertEquals(listOf(new("Taxes", null)), task.sends())
        assertEquals(listOf(new("Taxes", "\"2027-01-12\"")), task.copy(day = today.plusDays(1)).sends())
        assertEquals(listOf(new("Taxes", null), """pick {"before":null}"""), task.copy(day = today).sends())
        val (made, picked) = task.copy(day = today).changes(today, nyc)
        assertEquals(made.taskId, picked.taskId)
        assertEquals("2027-01-11", picked.date)
    }

    @Test
    fun anEventIsTheNextFullHour() {
        val (op, sent) = event.copy(title = " Haircut ").eventSent()
        // The server only takes times with seconds.
        assertEquals("2027-01-11T15:00:00-05:00" to "2027-01-11T16:00:00-05:00", sent.start to sent.end)
        assertEquals("Haircut", sent.title)
        assertNull("the server's choice", sent.calendarId)
        assertEquals("sent again, it's left as it is by then", true, sent.once)
        assertEquals("known by the id Google will have", EventEdits.googleId(sent.id!!), op.event!!.id)
        assertEquals("just before midnight, tomorrow", LocalDate.parse("2027-01-12"), NewItem.blank(LocalDateTime.parse("2027-01-11T23:30")).span.day)

        val (_, allDay) = event.copy(span = event.span.copy(allDay = true), calendarId = "home").eventSent()
        assertEquals("up to the day after", "2027-01-11" to "2027-01-12", allDay.start to allDay.end)
        assertEquals("home", allDay.calendarId)
    }

    @Test
    fun aTasksDayGoesAlongToAnEvent() {
        val friday = LocalDate.parse("2027-01-15")
        assertEquals(friday, blank.copy(day = friday).of(CaptureItemType.EVENT, today).span.day)
        assertEquals("today is the event's own first day", today, blank.copy(day = today).of(CaptureItemType.EVENT, today).span.day)
        val moved = blank.copy(day = friday).of(CaptureItemType.EVENT, today).let { it.copy(span = it.span.on(today)) }
        assertEquals("tapping Event again changes nothing", today, moved.of(CaptureItemType.EVENT, today).span.day)
    }

    /** Android writes the open sheet away when the app is left. */
    @Test
    fun itCanBePutAwayAndBroughtBack() {
        val bytes = ByteArrayOutputStream().also { ObjectOutputStream(it).writeObject(event) }.toByteArray()
        assertEquals(event, ObjectInputStream(ByteArrayInputStream(bytes)).readObject())
    }

    @Test
    fun aNoteIsOnlyItsText() {
        val op = event.of(CaptureItemType.NOTE, today).copy(title = "N").changes(today, nyc).single()
        assertEquals("capture", op.kind)
        val note = CairnJson.decodeFromString(ConfirmCaptureRequest.serializer(), op.body).items.single()
        assertEquals("N", note.title)
        assertNull(note.start)
        assertNull(note.end)
        assertEquals("the next one keeps the rest", event.copy(title = ""), event.another())
    }
}
