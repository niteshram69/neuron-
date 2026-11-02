package com.neuron.fitness.workout

/**
 * Small, platform-free rules shared by the durable native location buffer.
 *
 * Keeping these rules out of SQLiteOpenHelper makes the two data-integrity
 * boundaries explicit and regression-testable: a session cursor must only ever
 * advance, and a bridge caller cannot accidentally request an unbounded drain.
 */
internal object WorkoutLocationBufferPolicy {
  const val MAX_READ_LIMIT = 2_000

  /**
   * Returns the next monotonic sequence after the current durable high-water
   * mark. An overflow is deliberately surfaced rather than wrapping to a
   * negative value and risking a duplicate or out-of-order cursor.
   */
  fun nextSequenceAfter(highestSequence: Long?): Long =
    Math.addExact(highestSequence ?: -1L, 1L)

  /** Keeps a React Native buffer drain bounded even for malformed input. */
  fun boundedReadLimit(requestedLimit: Int): Int = requestedLimit.coerceIn(1, MAX_READ_LIMIT)
}
