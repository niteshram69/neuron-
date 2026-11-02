package com.neuron.fitness.workout

import org.junit.Assert.*
import org.junit.Test

class PhoneWorkoutPlayerTest {
  private fun plan(vararg stages: PhonePlayerStage) = PhonePlayerPlan("revision", "outline", "My intervals", "running", stages.toList())
  private fun timed(id: String, ms: Long = 10_000) = PhonePlayerStage(id, id, "duration", durationMs = ms)
  private fun fix(sequence: Long, at: Long, offset: Double = 0.0, accuracy: Double? = 5.0) =
    PhonePlayerFix(sequence, at, 12.97, 77.59 + offset, accuracy)
  private fun start(p: PhonePlayerPlan? = null) = PhoneWorkoutPlayer.begin("session", 1_000, p)
  private fun observe(e: PhonePlayerExecution, active: Long, fix: PhonePlayerFix? = null, generation: Long = 1) =
    PhoneWorkoutPlayer.observe(e, active, generation, true, false, fix)

  @Test fun delayedObservationAdvancesOnlyOneStageAndNeverStopsTheRecorder() {
    val p = plan(timed("one"), timed("two"))
    val first = observe(start(p), 90_000)
    assertEquals(1, first.stageIndex)
    assertEquals(90_000L, first.stageStartActiveMs)
    assertEquals(first, observe(first, 90_000))
    val done = observe(first, 100_000)
    assertTrue(done.complete)
    assertFalse(done.ended)
    assertFalse(done.paused)
    assertEquals(listOf(90_000L, 100_000L), done.events.map { it.activeMs })
    assertEquals(p, done.plan)
  }

  @Test fun manualStagesIgnoreTargetsAndSkipOnlyWhileRecording() {
    val initial = start(plan(PhonePlayerStage("manual", "Manual", "manual", durationMs = 1_000), timed("next")))
    assertEquals(initial, PhoneWorkoutPlayer.skip(initial))
    val active = observe(initial, 60_000)
    assertEquals(0, active.stageIndex)
    val skipped = PhoneWorkoutPlayer.skip(active)
    assertEquals(1, skipped.stageIndex)
    assertEquals("manual_skip", skipped.events.single().reason)
    val paused = PhoneWorkoutPlayer.observe(skipped, 60_000, 2, false, false)
    assertEquals(paused, PhoneWorkoutPlayer.skip(paused))
  }

  @Test fun distancesUseRecordedCoordinatesAndIgnoreDuplicateSequences() {
    val initial = start(plan(PhonePlayerStage("d", "Distance", "distance", distanceMeters = 20.0)))
    val baseline = observe(initial, 1_000, fix(0, 2_000))
    assertEquals(0.0, baseline.stageDistanceMeters!!, .001)
    val crossed = observe(baseline, 6_000, fix(1, 7_000, .0002))
    assertTrue(crossed.complete)
    assertTrue(crossed.measuredMeters in 20.0..23.0)
    assertEquals(crossed, observe(crossed, 6_000, fix(1, 7_000, 5.0)))
  }

  @Test fun gapRestartsDistanceStageWithoutInventingLapDistance() {
    val initial = start(plan(PhonePlayerStage("d", "Distance", "distance", distanceMeters = 30.0)))
    var e = observe(initial, 1_000, fix(0, 2_000))
    e = observe(e, 6_000, fix(1, 7_000, .0001))
    val before = e.measuredMeters
    e = observe(e, 50_000, fix(2, 51_000, .0002))
    assertEquals(before, e.measuredMeters, .001)
    assertEquals(0.0, e.stageDistanceMeters!!, .001)
    assertTrue(e.warning!!.contains("restarted"))
    assertFalse(e.lapDistanceContinuous)
    val nextLap = PhoneWorkoutPlayer.lap(e)
    assertNull(nextLap.laps.single().distanceMeters)
    val next = observe(nextLap, 55_000, fix(3, 56_000, .0005))
    assertTrue(next.complete)
    assertTrue(PhoneWorkoutPlayer.lap(next).laps.last().distanceMeters!! in 30.0..34.0)
  }

  @Test fun poorAccuracyAndImpossibleJumpNeverBridgeDistance() {
    var e = observe(start(), 1_000, fix(0, 2_000))
    e = observe(e, 6_000, fix(1, 7_000, .0001, 100.0))
    assertNull(e.stageDistanceMeters)
    assertNull(e.lastFix)
    e = observe(e, 11_000, fix(2, 12_000, .0002))
    assertEquals(0.0, e.measuredMeters, .001)
    e = observe(e, 16_000, fix(3, 17_000, 1.0))
    assertEquals(0.0, e.measuredMeters, .001)
    assertFalse(e.lapDistanceContinuous)
    assertEquals(0.0, e.stageDistanceMeters!!, .001)
  }

  @Test fun pauseAndResumeRestartStageDistanceButNeverBridgeThePause() {
    var e = observe(start(plan(PhonePlayerStage("d", "Distance", "distance", distanceMeters = 30.0))), 1_000, fix(0, 2_000))
    e = observe(e, 6_000, fix(1, 7_000, .0001))
    e = PhoneWorkoutPlayer.observe(e, 7_000, 2, false, false)
    assertNull(e.stageDistanceMeters)
    val before = e.measuredMeters
    e = observe(e, 7_000, fix(2, 70_000, .002), 3)
    assertEquals(before, e.measuredMeters, .001)
    assertEquals(0.0, e.stageDistanceMeters!!, .001)
    assertNull(PhoneWorkoutPlayer.lap(e).laps.single().distanceMeters)
    assertTrue(observe(e, 12_000, fix(3, 75_000, .0023), 3).complete)
  }

  @Test fun checkpointUsesDurablePauseLedgerAndRejectsAnotherSession() {
    var e = start(plan(timed("one", 20_000)))
    e = PhoneWorkoutPlayer.checkpoint(e, status(WorkoutEnginePhase.PAUSED, 11_000, 0, 2))
    assertEquals(10_000L, e.lastActiveMs)
    assertTrue(e.paused)
    e = PhoneWorkoutPlayer.checkpoint(e, status(WorkoutEnginePhase.RECORDING, 21_000, 10_000, 3))
    assertEquals(10_000L, e.lastActiveMs)
    e = PhoneWorkoutPlayer.checkpoint(e, status(WorkoutEnginePhase.RECORDING, 21_000, 10_000, 3).copy(lastRecordedAtMs = 26_000))
    assertEquals(15_000L, e.lastActiveMs)
    assertEquals(e, PhoneWorkoutPlayer.checkpoint(e, status(WorkoutEnginePhase.RECORDING, 99_000, 0, 99).copy(sessionId = "another")))
    assertEquals(0, e.stageIndex)
    val terminal = PhoneWorkoutPlayer.checkpoint(e, status(WorkoutEnginePhase.IDLE, 0, 0, 4).copy(sessionId = null, stoppedSessionId = "session", stoppedAtMs = 27_000, stoppedAccumulatedPausedMs = 10_000))
    assertEquals(16_000L, terminal.lastActiveMs)
    assertTrue(terminal.ended)
  }

  @Test fun terminalClockRegressionEndsAtLastKnownBoundaryWithoutAdvancing() {
    val e = observe(start(plan(timed("one", 20_000))), 10_000)
    assertEquals(e, observe(e, 9_000))
    val ended = PhoneWorkoutPlayer.observe(e, 9_000, 2, false, true)
    assertTrue(ended.ended)
    assertTrue(ended.paused)
    assertEquals(10_000L, ended.lastActiveMs)
    assertTrue(ended.warning!!.contains("clock"))
    assertEquals(0, ended.stageIndex)
    assertEquals(ended, PhoneWorkoutPlayer.skip(ended))
    assertEquals(ended, observe(ended, 50_000))
  }

  @Test fun lapsAreBoundedAndIdempotentAtTheSameObservedBoundary() {
    val e = observe(start(), 5_000)
    val lapped = PhoneWorkoutPlayer.lap(e)
    assertNull(lapped.laps.single().distanceMeters)
    assertEquals(lapped, PhoneWorkoutPlayer.lap(lapped))
    val maxed = e.copy(laps = List(1_000) { PhonePlayerLap(it + 1, 1, null, it + 1L, 0.0) })
    assertEquals(maxed, PhoneWorkoutPlayer.lap(maxed))
  }

  @Test fun plansRejectUnsupportedOrUnboundedTargetsAndCopyTheStageList() {
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlayer.validate(plan(timed("a", 0))) }
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlayer.validate(plan(timed("a"), timed("a"))) }
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlayer.validate(plan(PhonePlayerStage("d", "D", "distance", distanceMeters = Double.NaN))) }
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlayer.validate(plan(*Array(5) { timed("$it", 21_600_000) })) }
    val mutable = mutableListOf(timed("original"))
    val execution = start(plan(timed("unused")).copy(stages = mutable))
    mutable.clear()
    assertEquals("original", execution.plan!!.stages.single().id)
  }

  private fun status(phase: WorkoutEnginePhase, boundary: Long, pausedMs: Long, generation: Long) = WorkoutEngineStatus(
    sessionId = "session", persistedPhase = phase, startedAtMs = 1_000, updatedAtMs = boundary,
    lastRecordedAtMs = null, transitionAtMs = boundary, accumulatedPausedMs = pausedMs,
    pauseStartedAtMs = if (phase == WorkoutEnginePhase.PAUSED) boundary else null,
    intervalMs = 5_000, minDistanceMeters = 5f, recoveryRequired = false, lastError = null,
    stoppedSessionId = null, stoppedAtMs = null, stoppedAccumulatedPausedMs = null,
    transitionGeneration = generation,
  )
}
