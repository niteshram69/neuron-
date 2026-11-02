package com.neuron.fitness.wear

import org.junit.Assert.*
import org.junit.Test

class WatchWorkoutPlayerTest {
    private fun plan(vararg stages: WatchWorkoutStage) = WatchWorkoutPlan("revision-one", "running", stages.toList())
    private fun tick(e: WatchWorkoutExecution, ms: Long, metres: Double? = null, active: Boolean = true, terminal: Boolean = false) =
        WatchWorkoutPlayer.update(e, ms, metres, active, terminal)

    @Test fun pauseDoesNotAdvanceOrReplayStageCue() {
        var e = WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("One", 10_000), WatchWorkoutStage("Two", 10_000)))
        e = tick(e, 9_000, active = true)
        e = tick(e, 9_000, active = false)
        repeat(20) { e = tick(e, 9_000, active = false) }
        assertEquals(0, e.stageIndex)
        assertEquals(9_000, e.stageProgressMillis)
        e = tick(e, 10_000)
        assertEquals(1, e.stageIndex)
        assertEquals(1, e.transitionSequence)
        assertEquals(e, tick(e, 10_000))
    }

    @Test fun lateBatchesAdvanceOnceWithoutInventingCrossingTimes() {
        val p = plan(WatchWorkoutStage("One", 1_000), WatchWorkoutStage("Two", 1_000), WatchWorkoutStage("Three", 1_000))
        val e = tick(WatchWorkoutPlayer.begin("s", p), 60_000)
        assertEquals(1, e.stageIndex)
        assertEquals(60_000, e.stageStartActiveMillis)
        assertEquals(1, e.events.size)
        assertEquals(60_000, e.events.single().activeMillis)
        assertEquals(e, tick(e, 60_000))
    }

    @Test fun planCompletionNeverEndsRecording() {
        val e = tick(WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("One", 1_000))), 1_000)
        assertTrue(e.completed)
        assertFalse(e.ended)
        val later = tick(e, 90_000)
        assertEquals(1, later.stageIndex)
        assertEquals(1, later.transitionSequence)
    }

    @Test fun missingAndResetDistanceCannotFabricateProgress() {
        var e = WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("Distance", distanceMeters = 100.0)))
        e = tick(e, 1_000, 50.0)
        e = tick(e, 2_000, null)
        e = tick(e, 3_000, 120.0)
        assertEquals(0, e.stageIndex)
        assertEquals(0.0, e.stageProgressMeters!!, 0.0)
        e = tick(e, 4_000, 10.0)
        assertNotNull(e.warning)
        assertNull(e.stageProgressMeters)
        e = tick(e, 5_000, 20.0)
        e = tick(e, 6_000, 120.0)
        assertTrue(e.completed)
    }

    @Test fun clockRegressionWaitsForKnownTimingAndTerminalStopsChanges() {
        var e = tick(WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("One", 10_000))), 5_000)
        e = tick(e, 3_000)
        assertEquals(5_000, e.lastActiveMillis)
        assertNotNull(e.warning)
        e = tick(e, 6_000, terminal = true)
        assertTrue(e.ended)
        assertEquals(e, tick(e, 100_000))
        assertEquals(e, WatchWorkoutPlayer.nextStage(e))
    }

    @Test fun freeWorkoutLapsAreMeasuredAndRepeatedCheckpointIsIdempotent() {
        var e = tick(WatchWorkoutPlayer.begin("s", null), 10_000, 20.0)
        e = WatchWorkoutPlayer.markLap(e)
        assertEquals(1, e.lapCount)
        assertEquals(e, WatchWorkoutPlayer.markLap(e))
        assertEquals(10_000, e.laps.single().activeMillis)
        assertEquals(20.0, e.laps.single().distanceMeters!!, 0.0)
        e = tick(e, 15_000, null)
        e = WatchWorkoutPlayer.markLap(e)
        assertEquals(5_000, e.laps.last().activeMillis)
        assertNull(e.laps.last().distanceMeters)
        assertEquals(e, WatchWorkoutPlayer.markLap(e.copy(paused = true)).copy(paused = false))
    }

    @Test fun manualSkipRecordsExplicitBoundaryWithoutChangingPlan() {
        val p = plan(WatchWorkoutStage("One", 10_000), WatchWorkoutStage("Two", 20_000))
        val e = WatchWorkoutPlayer.nextStage(tick(WatchWorkoutPlayer.begin("s", p), 3_000, 5.0, active = false))
        assertEquals(p, e.plan)
        assertEquals(1, e.stageIndex)
        assertEquals("manual_skip", e.events.single().reason)
        assertEquals(3_000, e.stageStartActiveMillis)
        assertTrue(e.paused)
    }

    @Test fun lapDistanceDoesNotBridgeMissingOrResetCounters() {
        var e = tick(WatchWorkoutPlayer.begin("s", null), 1_000, 20.0)
        e = tick(e, 2_000, null)
        e = tick(e, 3_000, 40.0)
        e = WatchWorkoutPlayer.markLap(e)
        assertNull(e.laps.last().distanceMeters)
        assertEquals(3_000L, e.laps.last().activeMillis)
        e = WatchWorkoutPlayer.markLap(tick(e, 4_000, 60.0))
        assertEquals(20.0, e.laps.last().distanceMeters!!, 0.0)
        e = tick(e, 5_000, 10.0)
        e = tick(e, 6_000, 80.0)
        e = WatchWorkoutPlayer.markLap(e)
        assertNull(e.laps.last().distanceMeters)
        e = WatchWorkoutPlayer.markLap(tick(e, 7_000, 90.0))
        assertEquals(10.0, e.laps.last().distanceMeters!!, 0.0)
    }

    @Test fun ownerConfiguredIntervalsAreBoundedAndDoNotAddTrailingRecovery() {
        val p = WatchWorkoutPlans.intervals("walking", 10, 20, 5, 2, 10)
        assertEquals(listOf(10_000L, 20_000L, 5_000L, 20_000L, 10_000L), p.stages.map { it.durationMillis })
        listOf(
            plan(WatchWorkoutStage("invalid", 1_000, 10.0)),
            plan(WatchWorkoutStage("invalid", distanceMeters = Double.NaN)),
            plan(WatchWorkoutStage("invalid", 0)),
        ).forEach { invalid ->
            assertThrows(IllegalArgumentException::class.java) { WatchWorkoutPlans.validate(invalid) }
        }
        assertThrows(IllegalArgumentException::class.java) { WatchWorkoutPlans.intervals("running", 0, 10, 0, 0, 0) }
    }

    @Test fun mixedTimeAndDistanceStagesUseObservedIndependentBoundaries() {
        val p = WatchWorkoutPlans.distanceIntervals("running", 10, 100, 5, 2, 0)
        var e = WatchWorkoutPlayer.begin("s", p)
        e = tick(e, 12_000, 25.0)
        assertEquals(1, e.stageIndex)
        assertEquals(25.0, e.stageStartDistanceMeters!!, 0.0)
        e = tick(e, 20_000, 130.0)
        assertEquals(2, e.stageIndex)
        assertEquals(20_000L, e.stageStartActiveMillis)
        e = tick(e, 25_000, 140.0)
        assertEquals(3, e.stageIndex)
        assertEquals(140.0, e.stageStartDistanceMeters!!, 0.0)
        e = tick(e, 40_000, 240.0)
        assertTrue(e.completed)
        assertFalse(e.ended)
        assertEquals(listOf(12_000L, 20_000L, 25_000L, 40_000L), e.events.map { it.activeMillis })
    }

    @Test fun automaticLapsKeepObservedBoundariesAndNeverInventMissedCrossings() {
        var e = WatchWorkoutPlayer.begin("s", null, 500.0)
        e = tick(e, 60_000, 520.0)
        assertEquals(1, e.lapCount)
        assertEquals("auto_distance", e.laps.single().source)
        assertEquals(520.0, e.laps.single().distanceMeters!!, 0.0)
        assertEquals(60_000L, e.laps.single().endActiveMillis)
        e = tick(e, 180_000, 2_000.0)
        assertEquals(2, e.lapCount)
        assertEquals(1_480.0, e.laps.last().distanceMeters!!, 0.0)
        assertEquals(e, tick(e, 180_000, 2_000.0))
        assertEquals(2, tick(e, 181_000, 2_499.0).lapCount)
        assertEquals(3, tick(e, 182_000, 2_500.0).lapCount)
    }

    @Test fun autoLapGapResetAndPauseDoNotFabricateDistanceOrQueuedCues() {
        var e = WatchWorkoutPlayer.begin("s", null, 500.0)
        e = tick(e, 1_000, 200.0)
        e = tick(e, 2_000, null)
        e = tick(e, 3_000, 600.0)
        assertEquals(0, e.lapCount)
        e = tick(e, 4_000, 1_100.0)
        assertEquals(1, e.lapCount)
        assertNull(e.laps.single().distanceMeters)
        e = tick(e, 5_000, 10.0)
        e = tick(e, 6_000, 20.0)
        e = tick(e, 7_000, 520.0)
        assertEquals(2, e.lapCount)
        assertNull(e.laps.last().distanceMeters)
        e = tick(e, 7_000, 520.0, active = false)
        e = tick(e, 7_000, 1_500.0, active = false)
        assertEquals(2, e.lapCount)
        e = tick(e, 7_000, 1_500.0)
        assertEquals(2, e.lapCount)
        e = tick(e, 8_000, 2_000.0)
        assertEquals(3, e.lapCount)
        assertNull(e.laps.last().distanceMeters)
    }

    @Test fun manualLapRestartsAutoTargetAndPlanCompletionLeavesAutoLapsRunning() {
        val p = plan(WatchWorkoutStage("One", 1_000))
        var e = WatchWorkoutPlayer.begin("s", p, 500.0)
        e = WatchWorkoutPlayer.markLap(tick(e, 1_000, 200.0))
        assertEquals("manual", e.laps.single().source)
        assertTrue(e.completed)
        e = tick(e, 2_000, 500.0)
        assertEquals(1, e.lapCount)
        e = tick(e, 3_000, 700.0)
        assertEquals(2, e.lapCount)
        assertEquals("auto_distance", e.laps.last().source)
        assertFalse(e.ended)
        assertEquals(0, tick(WatchWorkoutPlayer.begin("off", null), 5_000, 10_000.0).lapCount)
        listOf(Double.NaN, 99.0, 100_001.0).forEach { target ->
            assertThrows(IllegalArgumentException::class.java) { WatchWorkoutPlayer.begin("bad", null, target) }
        }
    }

    @Test fun distanceChangedDuringPauseCannotCompleteStageOnResume() {
        var e = WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("Distance", distanceMeters = 100.0)))
        e = tick(e, 1_000, 40.0)
        e = tick(e, 1_000, 40.0, active = false)
        e = tick(e, 1_000, 150.0, active = false)
        assertNull(e.stageStartDistanceMeters)
        e = tick(e, 1_000, 150.0)
        assertEquals(0, e.stageIndex)
        assertEquals(0.0, e.stageProgressMeters!!, 0.0)
        e = tick(e, 2_000, 249.0)
        assertEquals(0, e.stageIndex)
        assertTrue(tick(e, 3_000, 250.0).completed)
    }

    @Test fun timingRegressionInvalidatesDistanceStageBeforeResuming() {
        var e = WatchWorkoutPlayer.begin("s", plan(WatchWorkoutStage("Distance", distanceMeters = 200.0)))
        e = tick(e, 10_000, 80.0)
        e = tick(e, 5_000, 200.0)
        assertNull(e.stageStartDistanceMeters)
        e = tick(e, 10_000, 200.0)
        assertEquals(0, e.stageIndex)
        e = tick(e, 11_000, 399.0)
        assertEquals(0, e.stageIndex)
        assertTrue(tick(e, 12_000, 400.0).completed)
    }
}
