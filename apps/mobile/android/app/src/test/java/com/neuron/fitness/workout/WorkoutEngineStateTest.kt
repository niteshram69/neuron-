package com.neuron.fitness.workout

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkoutEngineStateTest {
  @Test
  fun `unknown persisted phase fails closed to idle`() {
    assertEquals(WorkoutEnginePhase.IDLE, WorkoutEnginePhase.fromWireValue("corrupt"))
  }

  @Test
  fun `recovery masks a persisted active phase without losing resumability`() {
    val status = status(
      persistedPhase = WorkoutEnginePhase.RECORDING,
      recoveryRequired = true,
    )

    assertEquals(WorkoutEnginePhase.RECOVERY_REQUIRED, status.phase)
    assertTrue(status.isActive)
  }

  @Test
  fun `idle checkpoint cannot become a phantom recovery workout`() {
    val status = status(
      sessionId = null,
      persistedPhase = WorkoutEnginePhase.IDLE,
      recoveryRequired = true,
    )

    assertEquals(WorkoutEnginePhase.IDLE, status.phase)
    assertFalse(status.isActive)
  }

  @Test
  fun `paused recovery exposes its durable native boundary as active-until`() {
    val status = status(
      persistedPhase = WorkoutEnginePhase.PAUSED,
      recoveryRequired = true,
      lastRecordedAtMs = 31L,
      transitionAtMs = 40L,
    )

    assertEquals(40L, status.activeUntilMs)
  }

  @Test
  fun `terminal handoff is not active and exposes stopped boundary`() {
    val status = status(
      sessionId = null,
      persistedPhase = WorkoutEnginePhase.IDLE,
      recoveryRequired = false,
      stoppedSessionId = "session-1",
      stoppedAtMs = 88L,
    )

    assertFalse(status.isActive)
    assertEquals(88L, status.activeUntilMs)
  }

  private fun status(
    sessionId: String? = "session-1",
    persistedPhase: WorkoutEnginePhase,
    recoveryRequired: Boolean,
    lastRecordedAtMs: Long? = null,
    transitionAtMs: Long? = 2L,
    stoppedSessionId: String? = null,
    stoppedAtMs: Long? = null,
  ) = WorkoutEngineStatus(
    sessionId = sessionId,
    persistedPhase = persistedPhase,
    startedAtMs = 1L,
    updatedAtMs = 2L,
    lastRecordedAtMs = lastRecordedAtMs,
    transitionAtMs = transitionAtMs,
    accumulatedPausedMs = 0L,
    pauseStartedAtMs = if (persistedPhase == WorkoutEnginePhase.PAUSED || recoveryRequired) {
      transitionAtMs
    } else {
      null
    },
    intervalMs = WorkoutEngineContract.DEFAULT_INTERVAL_MS,
    minDistanceMeters = WorkoutEngineContract.DEFAULT_MIN_DISTANCE_METERS,
    recoveryRequired = recoveryRequired,
    lastError = null,
    stoppedSessionId = stoppedSessionId,
    stoppedAtMs = stoppedAtMs,
    stoppedAccumulatedPausedMs = if (stoppedSessionId == null) null else 0L,
  )
}
