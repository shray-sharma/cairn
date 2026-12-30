package app.cairn.android

import app.cairn.android.api.model.TaskRepeat
import app.cairn.android.today.firstRepeat
import app.cairn.android.today.nextRepeat
import app.cairn.android.today.nextTaskId
import app.cairn.android.today.repeatText
import java.io.File
import java.time.LocalDate
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import org.junit.Assert.assertEquals
import org.junit.Test

/** The phone's date rules for repeating tasks, which the server has in TypeScript (SPEC 4.2b). */
class RepeatTest {
    @Serializable
    private data class Case(val name: String, val repeat: TaskRepeat, val date: String, val next: String, val first: String)

    // The cases both run. Tests start in apps/android/app.
    private val cases = CairnJson.decodeFromString(ListSerializer(Case.serializer()), File("../../../packages/shared/repeat-cases.json").readText())

    @Test
    fun theDatesAreTheServers() {
        for (case in cases) {
            val date = LocalDate.parse(case.date)
            assertEquals(case.name, case.next, nextRepeat(case.repeat, date).toString())
            assertEquals(case.name, case.first, firstRepeat(case.repeat, date).toString())
        }
    }

    @Test
    fun theNextOnesIdIsTheServers() {
        // sha256("shelf:next"), its first 32 characters.
        assertEquals("47c8fffaf1e49c9e264e3947e096d929", nextTaskId("shelf"))
    }

    @Test
    fun aRuleInWords() {
        fun said(rule: TaskRepeat, day: String? = null) = repeatText(rule, day?.let(LocalDate::parse))
        assertEquals("Every Tue", said(weekly(2)))
        assertEquals("Every Mon, Wed, Fri", said(weekly(5, 1, 3)))
        assertEquals("Every weekday", said(weekly(1, 2, 3, 4, 5)))
        assertEquals("Every day", said(weekly(0, 1, 2, 3, 4, 5, 6)))
        assertEquals("Every 2 weeks on Thu", said(weekly(4, every = 2)))
        assertEquals("Every month on the 1st", said(monthly(1)))
        assertEquals("Every month on the 22nd", said(monthly(22)))
        assertEquals("Every month on the 11th", said(monthly(11)))
        assertEquals("Every month on the last day", said(monthly(31)))
        assertEquals("Every year on Mar 1", said(monthly(1, every = 12), "2027-03-01"))
        assertEquals("Every year on Feb 28", said(monthly(31, every = 12), "2027-02-28"))
        assertEquals("2 weeks after it's done", said(afterDone(2, "week")))
        assertEquals("1 day after it's done", said(afterDone(1, "day")))
    }
}
