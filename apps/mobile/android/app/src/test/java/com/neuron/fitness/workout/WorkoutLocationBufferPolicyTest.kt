package com.neuron.fitness.workout

import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test

class WorkoutLocationBufferPolicyTest {
  @Test
  fun `first durable point starts at sequence zero`() {
    assertEquals(0L, WorkoutLocationBufferPolicy.nextSequenceAfter(null))
  }

  @Test
  fun `next durable point follows the persisted high-water sequence`() {
    assertEquals(42L, WorkoutLocationBufferPolicy.nextSequenceAfter(41L))
  }

  @Test
  fun `sequence exhaustion fails instead of wrapping the drain cursor`() {
    try {
      WorkoutLocationBufferPolicy.nextSequenceAfter(Long.MAX_VALUE)
      fail("Expected sequence exhaustion to fail")
    } catch (_: ArithmeticException) {
      // A wrapped value could be read before an existing point and break the
      // native-to-JavaScript high-water mark invariant.
    }
  }

  @Test
  fun `drain limit is always positive and bounded`() {
    assertEquals(1, WorkoutLocationBufferPolicy.boundedReadLimit(-40))
    assertEquals(1, WorkoutLocationBufferPolicy.boundedReadLimit(0))
    assertEquals(17, WorkoutLocationBufferPolicy.boundedReadLimit(17))
    assertEquals(
      WorkoutLocationBufferPolicy.MAX_READ_LIMIT,
      WorkoutLocationBufferPolicy.boundedReadLimit(WorkoutLocationBufferPolicy.MAX_READ_LIMIT + 1),
    )
  }
}
