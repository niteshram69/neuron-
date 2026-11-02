package com.neuron.fitness.workout

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class WorkoutEngineTimingTest {
  @Test
  fun `future GPS timestamp is clamped to the native callback that buffered it`() {
    assertEquals(
      2_000L,
      WorkoutEngineTiming.sanitizeRecordedAt(
        candidateAtMs = 9_000L,
        startedAtMs = 1_000L,
        previousRecordedAtMs = 1_800L,
        observedAtMs = 2_000L,
      ),
    )
  }

  @Test
  fun `unknown recovery never uses the later bridge observation as active time`() {
    assertEquals(
      2_500L,
      WorkoutEngineTiming.resolveBoundaryAt(
        nativeTransitionAtMs = null,
        startedAtMs = 1_000L,
        lastRecordedAtMs = 2_500L,
        previousTransitionAtMs = 1_200L,
        observedAtMs = 90_000L,
      ),
    )
  }

  @Test
  fun `native transition cannot move behind durable evidence or past observation`() {
    assertEquals(
      4_000L,
      WorkoutEngineTiming.resolveBoundaryAt(
        nativeTransitionAtMs = 8_000L,
        startedAtMs = 1_000L,
        lastRecordedAtMs = 3_000L,
        previousTransitionAtMs = 2_000L,
        observedAtMs = 4_000L,
      ),
    )
    assertEquals(
      3_000L,
      WorkoutEngineTiming.resolveBoundaryAt(
        nativeTransitionAtMs = 2_000L,
        startedAtMs = 1_000L,
        lastRecordedAtMs = 3_000L,
        previousTransitionAtMs = 2_500L,
        observedAtMs = 4_000L,
      ),
    )
  }

  @Test
  fun `no durable timing fact remains absent`() {
    assertNull(
      WorkoutEngineTiming.resolveBoundaryAt(
        nativeTransitionAtMs = null,
        startedAtMs = null,
        lastRecordedAtMs = null,
        previousTransitionAtMs = null,
        observedAtMs = 5_000L,
      ),
    )
  }
}
