package com.neuron.fitness.workout

enum class WorkoutEnginePhase(val wireValue: String) {
  IDLE("idle"),
  RECORDING("recording"),
  PAUSED("paused"),
  RECOVERY_REQUIRED("recovery_required");

  companion object {
    fun fromWireValue(value: String?): WorkoutEnginePhase =
      entries.firstOrNull { it.wireValue == value } ?: IDLE
  }
}

data class WorkoutEngineStatus(
  val sessionId: String?,
  /** The persisted phase. Recovery is represented separately so a user can resume the same session. */
  val persistedPhase: WorkoutEnginePhase,
  val startedAtMs: Long?,
  val updatedAtMs: Long?,
  /** Latest sanitized timestamp of a point that was committed to native SQLite. */
  val lastRecordedAtMs: Long?,
  /**
   * Durable native state-transition boundary. It is never a JavaScript
   * reconciliation timestamp, so it can safely bound active time after a
   * notification action, provider loss, or service interruption.
   */
  val transitionAtMs: Long?,
  /**
   * Sum of native pause/recovery intervals that have already ended for the
   * active session. This survives a React reload so a missed notification
   * Pause -> Resume cycle cannot be mistaken for active recording.
   */
  val accumulatedPausedMs: Long?,
  /**
   * Durable beginning of the currently open native pause/recovery interval.
   * It is null while the recorder is healthy and recording.
   */
  val pauseStartedAtMs: Long?,
  val intervalMs: Long,
  val minDistanceMeters: Float,
  val recoveryRequired: Boolean,
  val lastError: String?,
  /** Terminal handoff retained after active state is cleared for JS recovery. */
  val stoppedSessionId: String?,
  val stoppedAtMs: Long?,
  /**
   * Terminal copy of [accumulatedPausedMs]. It remains available after finish
   * because JavaScript may have missed a complete native pause/resume cycle
   * before it learns that the session stopped.
   */
  val stoppedAccumulatedPausedMs: Long?,
  /**
   * Monotonic durable version of the active checkpoint. Notification actions
   * must name this value as well as the session UUID, otherwise an old action
   * for the same workout could reverse a newer Pause/Resume transition.
   */
  val transitionGeneration: Long? = null,
  /**
   * Native wall-clock observation at which a visible user action requested a
   * foreground recorder. It remains set until the service has actually been
   * admitted to the foreground, which gives a later status poll a bounded,
   * durable start grace without trusting JavaScript time.
   */
  val awaitingServiceStartAtMs: Long? = null,
) {
  val phase: WorkoutEnginePhase
    get() = if (recoveryRequired && persistedPhase != WorkoutEnginePhase.IDLE) {
      WorkoutEnginePhase.RECOVERY_REQUIRED
    } else {
      persistedPhase
    }

  val isActive: Boolean
    get() = !sessionId.isNullOrBlank() && (
      persistedPhase == WorkoutEnginePhase.RECORDING ||
        persistedPhase == WorkoutEnginePhase.PAUSED
      )

  /**
   * The only timestamp JavaScript may use to close active recording when the
   * native recorder is no longer recording. Null while a healthy recorder is
   * still live; that live interval can continue using the current clock.
   */
  val activeUntilMs: Long?
    get() = when {
      !stoppedSessionId.isNullOrBlank() -> stoppedAtMs
      persistedPhase == WorkoutEnginePhase.PAUSED || recoveryRequired ->
        transitionAtMs ?: lastRecordedAtMs ?: startedAtMs
      else -> null
    }

  /** Exact durable state a notification command is allowed to operate on. */
  fun actionExpectation(): WorkoutActionExpectation? {
    val activeSessionId = sessionId ?: return null
    val generation = transitionGeneration ?: return null
    if (!isActive) return null
    return WorkoutActionExpectation(
      sessionId = activeSessionId,
      persistedPhase = persistedPhase,
      recoveryRequired = recoveryRequired,
      transitionGeneration = generation,
    )
  }
}

/**
 * A compare-and-set token embedded in native notification/service intents.
 * It deliberately includes the persisted phase and recovery bit in addition
 * to a monotonic generation: old same-session PendingIntents must be unable
 * to mutate an active checkpoint after any newer native transition.
 */
data class WorkoutActionExpectation(
  val sessionId: String,
  val persistedPhase: WorkoutEnginePhase,
  val recoveryRequired: Boolean,
  val transitionGeneration: Long,
)
