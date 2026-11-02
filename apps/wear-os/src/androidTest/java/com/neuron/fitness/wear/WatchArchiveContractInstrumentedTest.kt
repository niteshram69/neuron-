package com.neuron.fitness.wear

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Uses the same source fixture as TypeScript's watch-archive.test.ts. */
class WatchArchiveContractInstrumentedTest {
    private fun fixture(): JSONObject = JSONObject(
        InstrumentationRegistry.getInstrumentation().context.assets.open("watch-archive-v1-valid.json")
            .bufferedReader().use { it.readText() },
    )

    private fun session() = WatchSession(
        id = "fixture-run-01", activity = "running", state = "completed",
        startedAtMs = 1762000000000L, endedAtMs = 1762000060000L,
        updatedAtMs = 1762000060000L, activeMillis = 30000L,
        distanceMeters = 80.0, steps = 60L, caloriesKcal = 6.0, elevationMeters = null, gpsEnabled = false,
    )

    @Test fun kotlinEncoderAgreesWithSharedFixtureAndRetainsClockAdjustment() {
        val expected = fixture()
        val samples = buildList {
            val streams = expected.getJSONArray("streams")
            for (i in 0 until streams.length()) {
                val stream = streams.getJSONObject(i)
                val points = stream.getJSONArray("samples")
                for (j in 0 until points.length()) {
                    val p = points.getJSONObject(j)
                    add(WatchMetricSample(stream.getString("metric"), p.getLong("atMs"), p.getDouble("value"), p.getLong("sourceTimeMs")))
                }
            }
        }
        val result = JSONObject(WatchArchiveCodec.encode(session(), samples.reversed(), "fixture-device-01", "com.neuron.fitness.preview", archiveVersion = 1))
        assertEquals(expected.getString("format"), result.getString("format"))
        assertEquals(expected.getInt("version"), result.getInt("version"))
        for (key in listOf("deviceId", "platform", "appId")) {
            assertEquals(expected.getJSONObject("source").getString(key), result.getJSONObject("source").getString(key))
        }
        val summary = result.getJSONObject("session")
        assertTrue(summary.isNull("elevationMeters"))
        assertEquals(30000L, summary.getLong("activeMillis"))
        assertFalse(summary.has("route"))
        val streams = result.getJSONArray("streams")
        val byMetric = (0 until streams.length()).associate { streams.getJSONObject(it).getString("metric") to streams.getJSONObject(it) }
        val expectedStreams = expected.getJSONArray("streams")
        for (i in 0 until expectedStreams.length()) {
            val stream = expectedStreams.getJSONObject(i)
            val actual = byMetric.getValue(stream.getString("metric"))
            assertEquals(stream.getString("unit"), actual.getString("unit"))
            val points = stream.getJSONArray("samples")
            val actualPoints = actual.getJSONArray("samples")
            assertEquals(points.length(), actualPoints.length())
            for (j in 0 until points.length()) {
                for (key in listOf("atMs", "sourceTimeMs")) assertEquals(points.getJSONObject(j).getLong(key), actualPoints.getJSONObject(j).getLong(key))
                assertEquals(points.getJSONObject(j).getDouble("value"), actualPoints.getJSONObject(j).getDouble("value"), 0.0)
                assertEquals("unclassified", actualPoints.getJSONObject(j).getString("quality"))
            }
        }
    }

    @Test fun exportRejectsActiveUnknownAndDuplicateSamples() {
        fun rejected(block: () -> Unit) {
            var failed = false
            try { block() } catch (_: IllegalArgumentException) { failed = true }
            assertTrue("Expected rejection before an archive is shared", failed)
        }
        rejected { WatchArchiveCodec.encode(session().copy(state = "active"), emptyList(), "device", "app") }
        rejected { WatchArchiveCodec.encode(session(), listOf(WatchMetricSample("unknown", 1, 2.0, 1)), "device", "app") }
        val point = WatchMetricSample("heart_rate_bpm", 100, 90.0, 10)
        rejected { WatchArchiveCodec.encode(session(), listOf(point, point), "device", "app") }
        rejected { WatchArchiveCodec.encode(session(), listOf(point.copy(value = Double.NaN)), "device", "app") }
    }

    @Test fun executionArchiveMatchesSharedV2FixtureWithoutInventingLapDistance() {
        val expected = JSONObject(InstrumentationRegistry.getInstrumentation().context.assets.open("watch-archive-v2-valid.json")
            .bufferedReader().use { it.readText() })
        val plan = WatchWorkoutPlan("fixture-plan-01", "running", listOf(
            WatchWorkoutStage("Work", durationMillis = 10_000), WatchWorkoutStage("Distance", distanceMeters = 100.0)))
        var execution = WatchWorkoutPlayer.begin(session().id, plan)
        execution = WatchWorkoutPlayer.update(execution, 0, null, true, false)
        execution = WatchWorkoutPlayer.markLap(WatchWorkoutPlayer.update(execution, 10_000, 25.0, true, false))
        execution = WatchWorkoutPlayer.markLap(WatchWorkoutPlayer.update(execution, 30_000, 80.0, true, false))
        execution = WatchWorkoutPlayer.update(execution, 30_000, 80.0, false, true)
        val samples = buildList {
            val streams = expected.getJSONArray("streams")
            for (i in 0 until streams.length()) {
                val stream = streams.getJSONObject(i)
                val points = stream.getJSONArray("samples")
                for (j in 0 until points.length()) points.getJSONObject(j).let { p ->
                    add(WatchMetricSample(stream.getString("metric"), p.getLong("atMs"), p.getDouble("value"), p.getLong("sourceTimeMs")))
                }
            }
        }
        val actual = JSONObject(WatchArchiveCodec.encode(session(), samples, "fixture-device-01", "com.neuron.fitness.preview", execution))
        assertEquals(2, actual.getInt("version"))
        assertJson(expected.getJSONObject("execution"), actual.getJSONObject("execution"))
        assertEquals(2, actual.getJSONArray("streams").length())
        val checkpoint = JSONObject(WatchArchiveCodec.encode(session(), emptyList(), "device", "app", execution.copy(ended = false)))
        assertEquals("checkpoint", checkpoint.getJSONObject("execution").getString("state"))
    }

    @Test fun exportRejectsForeignOrInconsistentExecutionBeforeWriting() {
        val initial = WatchWorkoutPlayer.begin(session().id, null)
        val invalid = listOf(initial.copy(sessionId = "different"), initial.copy(lastActiveMillis = 30_001),
            initial.copy(stageIndex = 1), initial.copy(autoLapDistanceMeters = 0.0))
        invalid.forEach { e ->
            var rejected = false
            try { WatchArchiveCodec.encode(session(), emptyList(), "device", "app", e) }
            catch (_: IllegalArgumentException) { rejected = true }
            assertTrue("Invalid execution must not be silently dropped", rejected)
        }
    }

    private fun assertJson(expected: Any, actual: Any) {
        when (expected) {
            is JSONObject -> {
                assertTrue(actual is JSONObject)
                actual as JSONObject
                val keys = expected.keys().asSequence().toSet()
                assertEquals(keys, actual.keys().asSequence().toSet())
                keys.forEach { assertJson(expected.get(it), actual.get(it)) }
            }
            is JSONArray -> {
                assertTrue(actual is JSONArray); actual as JSONArray
                assertEquals(expected.length(), actual.length())
                for (i in 0 until expected.length()) assertJson(expected.get(i), actual.get(i))
            }
            is Number -> { assertTrue(actual is Number); assertEquals(expected.toDouble(), (actual as Number).toDouble(), 0.0) }
            else -> assertEquals(expected, actual)
        }
    }
}
