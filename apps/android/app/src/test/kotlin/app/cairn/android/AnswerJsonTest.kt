package app.cairn.android

import app.cairn.android.api.model.AnswerRequest
import app.cairn.android.api.model.LateNightAnswer
import app.cairn.android.api.model.Slot
import org.junit.Assert.assertEquals
import org.junit.Test

// The server treats an omitted field as "keep" and rejects null for `skipped`, so unset fields
// must be left out of the JSON entirely.
class AnswerJsonTest {
    @Test
    fun leavesUnsetFieldsOut() {
        val request = AnswerRequest(
            slot = Slot.LATE_NIGHT,
            logicalDate = "2027-01-11",
            answerId = "a1d5f106-55a9-4cb7-8931-3bc9165b26f9",
            respondedAt = "2027-01-12T07:01:00.000Z",
            lateNight = LateNightAnswer.INTENTIONAL,
        )
        assertEquals(
            """{"slot":"late_night","logical_date":"2027-01-11","answer_id":"a1d5f106-55a9-4cb7-8931-3bc9165b26f9",""" +
                """"responded_at":"2027-01-12T07:01:00.000Z","late_night":"intentional"}""",
            CairnJson.encodeToString(AnswerRequest.serializer(), request),
        )
    }
}
