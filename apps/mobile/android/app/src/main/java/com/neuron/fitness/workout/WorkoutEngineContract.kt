package com.neuron.fitness.workout

import android.content.Intent

/**
 * The stable Android-facing contract for the native workout recorder.
 *
 * Keep action strings and React Native event names here so notification actions,
 * the service, and the bridge cannot drift apart.
 */
object WorkoutEngineContract {
  const val MODULE_NAME = "NeuronWorkoutEngine"

  const val EVENT_STATE_CHANGED = "NeuronWorkoutEngineStateChanged"
  const val EVENT_LOCATION = "NeuronWorkoutEngineLocation"

  const val ACTION_START = "com.neuron.fitness.workout.action.START"
  const val ACTION_PAUSE = "com.neuron.fitness.workout.action.PAUSE"
  const val ACTION_RESUME = "com.neuron.fitness.workout.action.RESUME"
  const val ACTION_STOP = "com.neuron.fitness.workout.action.STOP"
  const val ACTION_PLAYER_SKIP = "com.neuron.fitness.workout.action.PLAYER_SKIP"
  const val ACTION_PLAYER_LAP = "com.neuron.fitness.workout.action.PLAYER_LAP"
  /** Internal bridge-to-service recovery cleanup; never exposed as a notification action. */
  const val ACTION_RECOVER = "com.neuron.fitness.workout.action.RECOVER"

  const val EXTRA_SESSION_ID = "sessionId"
  const val EXTRA_INTERVAL_MS = "intervalMs"
  const val EXTRA_MIN_DISTANCE_METERS = "minDistanceMeters"
  const val EXTRA_EXPECTED_PERSISTED_PHASE = "expectedPersistedPhase"
  const val EXTRA_EXPECTED_RECOVERY_REQUIRED = "expectedRecoveryRequired"
  const val EXTRA_EXPECTED_TRANSITION_GENERATION = "expectedTransitionGeneration"

  const val NOTIFICATION_CHANNEL_ID = "neuron_active_workout"
  const val NOTIFICATION_ID = 4101

  const val PREFS_NAME = "neuron_workout_engine"
  const val LOCATION_DATABASE_NAME = "neuron_workout_engine.db"

  const val DEFAULT_INTERVAL_MS = 5_000L
  const val DEFAULT_MIN_DISTANCE_METERS = 5f
  const val MIN_INTERVAL_MS = 1_000L
  const val MAX_INTERVAL_MS = 60_000L
  const val MAX_MIN_DISTANCE_METERS = 250f

  /**
   * A foreground-service start is asynchronous. Keep this deliberately short
   * but non-zero so Android has a chance to instantiate/admit the service;
   * after it expires, recovery uses only an already durable native boundary.
   */
  const val SERVICE_START_GRACE_MS = 15_000L
}

/**
 * Commands without all compare-and-set fields are deliberately rejected.
 * That makes PendingIntents from older app versions/no-longer-current
 * notifications inert instead of allowing UUID-only control of a session.
 */
internal fun Intent.expectedWorkoutAction(): WorkoutActionExpectation? {
  val sessionId = getStringExtra(WorkoutEngineContract.EXTRA_SESSION_ID)?.takeUnless(String::isBlank)
    ?: return null
  if (
    !hasExtra(WorkoutEngineContract.EXTRA_EXPECTED_PERSISTED_PHASE) ||
    !hasExtra(WorkoutEngineContract.EXTRA_EXPECTED_RECOVERY_REQUIRED) ||
    !hasExtra(WorkoutEngineContract.EXTRA_EXPECTED_TRANSITION_GENERATION)
  ) {
    return null
  }
  val persistedPhase = WorkoutEnginePhase.fromWireValue(
    getStringExtra(WorkoutEngineContract.EXTRA_EXPECTED_PERSISTED_PHASE),
  )
  if (persistedPhase != WorkoutEnginePhase.RECORDING && persistedPhase != WorkoutEnginePhase.PAUSED) {
    return null
  }
  val generation = getLongExtra(
    WorkoutEngineContract.EXTRA_EXPECTED_TRANSITION_GENERATION,
    Long.MIN_VALUE,
  )
  if (generation < 0L) return null
  return WorkoutActionExpectation(
    sessionId = sessionId,
    persistedPhase = persistedPhase,
    recoveryRequired = getBooleanExtra(
      WorkoutEngineContract.EXTRA_EXPECTED_RECOVERY_REQUIRED,
      false,
    ),
    transitionGeneration = generation,
  )
}

internal fun Intent.putExpectedWorkoutAction(expectation: WorkoutActionExpectation): Intent = apply {
  putExtra(WorkoutEngineContract.EXTRA_SESSION_ID, expectation.sessionId)
  putExtra(
    WorkoutEngineContract.EXTRA_EXPECTED_PERSISTED_PHASE,
    expectation.persistedPhase.wireValue,
  )
  putExtra(
    WorkoutEngineContract.EXTRA_EXPECTED_RECOVERY_REQUIRED,
    expectation.recoveryRequired,
  )
  putExtra(
    WorkoutEngineContract.EXTRA_EXPECTED_TRANSITION_GENERATION,
    expectation.transitionGeneration,
  )
}
