package com.neuron.fitness.workout

/**
 * Timestamp policy for the durable workout checkpoint.
 *
 * React Native can be paused or recreated long after Android changed recorder
 * state.  These values are therefore deliberately derived only from native
 * events: a location that reached the native buffer or a native state
 * transition.  They are wall-clock values because the JavaScript canonical
 * store needs to persist them, but they are clamped so a bad/future GPS clock
 * cannot move the checkpoint forward past the native callback that observed it.
 */
internal object WorkoutEngineTiming {
  /**
   * A location timestamp is a lower-confidence sensor value than the native
   * callback time.  Preserve monotonicity, reject non-positive values, and
   * never accept a point as newer than the callback which made it durable.
   */
  fun sanitizeRecordedAt(
    candidateAtMs: Long,
    startedAtMs: Long?,
    previousRecordedAtMs: Long?,
    observedAtMs: Long,
  ): Long? {
    val floor = latestKnownAt(startedAtMs, previousRecordedAtMs)
    if (candidateAtMs <= 0L) return floor
    val safeObservedAtMs = latestKnownAt(floor, observedAtMs) ?: return floor
    return candidateAtMs.coerceIn(floor ?: 0L, safeObservedAtMs)
  }

  /**
   * Resolves an active-time boundary.  When [nativeTransitionAtMs] is absent,
   * Android did not witness the actual stop (for example, after process loss),
   * so returning the last durable native fact intentionally under-counts rather
   * than treating bridge/reload time as active recording.
   */
  fun resolveBoundaryAt(
    nativeTransitionAtMs: Long?,
    startedAtMs: Long?,
    lastRecordedAtMs: Long?,
    previousTransitionAtMs: Long?,
    observedAtMs: Long,
  ): Long? {
    val floor = latestKnownAt(startedAtMs, lastRecordedAtMs, previousTransitionAtMs)
    val requestedAtMs = nativeTransitionAtMs?.takeIf { it > 0L } ?: return floor
    val safeObservedAtMs = latestKnownAt(floor, observedAtMs) ?: return floor
    return requestedAtMs.coerceIn(floor ?: 0L, safeObservedAtMs)
  }

  fun latestKnownAt(vararg values: Long?): Long? =
    values.filterNotNull().filter { it > 0L }.maxOrNull()
}
