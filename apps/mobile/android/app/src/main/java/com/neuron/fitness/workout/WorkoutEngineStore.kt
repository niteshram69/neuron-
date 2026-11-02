package com.neuron.fitness.workout

import android.content.Context
import android.content.SharedPreferences

/**
 * Small, durable service checkpoint. It intentionally contains no route data;
 * route points live in [WorkoutLocationStore]'s SQLite database.
 *
 * The checkpoint also keeps a bounded terminal handoff after an active session
 * is cleared. React Native may be unavailable when the Android notification
 * Stop action runs, so dropping that handoff would make a later bridge reload
 * use its own current time as the end of recording.
 */
class WorkoutEngineStore internal constructor(
  private val preferences: SharedPreferences,
  private val nowMs: () -> Long = System::currentTimeMillis,
) {
  constructor(context: Context) : this(
    context.applicationContext.getSharedPreferences(
      WorkoutEngineContract.PREFS_NAME,
      Context.MODE_PRIVATE,
    ),
  )

  @Synchronized
  fun status(): WorkoutEngineStatus {
    val sessionId = preferences.getString(KEY_SESSION_ID, null)?.takeUnless(String::isBlank)
    val persistedPhase = WorkoutEnginePhase.fromWireValue(
      preferences.getString(KEY_PHASE, WorkoutEnginePhase.IDLE.wireValue),
    )
    val startedAtMs = preferences.longOrNull(KEY_STARTED_AT_MS)
    val lastRecordedAtMs = preferences.longOrNull(KEY_LAST_RECORDED_AT_MS)
    val transitionAtMs = preferences.longOrNull(KEY_TRANSITION_AT_MS)
    val recoveryRequired = preferences.getBoolean(KEY_RECOVERY_REQUIRED, false)
    val hasActiveCheckpoint = !sessionId.isNullOrBlank() && persistedPhase != WorkoutEnginePhase.IDLE
    // Older checkpoints may pre-date KEY_PAUSE_STARTED_AT_MS. Their durable
    // transition was still the native pause boundary, so surface that fallback
    // until the next native state transition writes the explicit field.
    val pauseStartedAtMs = if (
      hasActiveCheckpoint && (persistedPhase == WorkoutEnginePhase.PAUSED || recoveryRequired)
    ) {
      preferences.longOrNull(KEY_PAUSE_STARTED_AT_MS)
        ?: transitionAtMs
        ?: lastRecordedAtMs
        ?: startedAtMs
    } else {
      null
    }
    val stoppedSessionId = preferences.getString(KEY_STOPPED_SESSION_ID, null)?.takeUnless(String::isBlank)
    return WorkoutEngineStatus(
      sessionId = sessionId,
      persistedPhase = persistedPhase,
      startedAtMs = startedAtMs,
      updatedAtMs = preferences.longOrNull(KEY_UPDATED_AT_MS),
      lastRecordedAtMs = lastRecordedAtMs,
      transitionAtMs = transitionAtMs,
      accumulatedPausedMs = if (hasActiveCheckpoint) {
        preferences.nonNegativeLong(KEY_ACCUMULATED_PAUSED_MS)
      } else {
        null
      },
      pauseStartedAtMs = pauseStartedAtMs,
      intervalMs = preferences.getLong(
        KEY_INTERVAL_MS,
        WorkoutEngineContract.DEFAULT_INTERVAL_MS,
      ),
      minDistanceMeters = preferences.getFloat(
        KEY_MIN_DISTANCE_METERS,
        WorkoutEngineContract.DEFAULT_MIN_DISTANCE_METERS,
      ),
      recoveryRequired = recoveryRequired,
      lastError = preferences.getString(KEY_LAST_ERROR, null),
      stoppedSessionId = stoppedSessionId,
      stoppedAtMs = if (stoppedSessionId == null) null else preferences.longOrNull(KEY_STOPPED_AT_MS),
      stoppedAccumulatedPausedMs = if (stoppedSessionId == null) {
        null
      } else {
        preferences.nonNegativeLong(KEY_STOPPED_ACCUMULATED_PAUSED_MS)
      },
      transitionGeneration = if (hasActiveCheckpoint) {
        // Pre-fencing checkpoints receive generation zero. They can still be
        // recovered by a visible app command, but an old UUID-only
        // PendingIntent can no longer mutate them because it lacks this token.
        preferences.nonNegativeLong(KEY_TRANSITION_GENERATION)
      } else {
        null
      },
      awaitingServiceStartAtMs = if (hasActiveCheckpoint) {
        preferences.longOrNull(KEY_AWAITING_SERVICE_START_AT_MS)
      } else {
        null
      },
    )
  }

  @Synchronized
  fun begin(
    sessionId: String,
    intervalMs: Long,
    minDistanceMeters: Float,
  ): WorkoutEngineStatus {
    val current = status()
    val existing = current.takeIf {
      it.isActive || it.stoppedSessionId == sessionId
    }
    // Module.start() checkpoints first, then the foreground service repeats
    // begin once it is alive. That duplicate must not reopen a paused or
    // recovery-required session, erase its open pause interval, or reset an
    // already accumulated native pause total. Returning an existing *other*
    // active session is deliberately safer than replacing it. A matching
    // terminal handoff is also a durable fence: its old asynchronous Start
    // intent must never reopen that completed UUID. Callers that start a new
    // workout must reject either result before treating it as an admitted
    // start.
    if (existing != null) return existing

    val now = safeNow()
    preferences.edit()
      .putString(KEY_SESSION_ID, sessionId)
      .putString(KEY_PHASE, WorkoutEnginePhase.RECORDING.wireValue)
      .putLong(KEY_STARTED_AT_MS, now)
      .putLong(KEY_UPDATED_AT_MS, now)
      .putLong(KEY_TRANSITION_AT_MS, now)
      .putLong(KEY_TRANSITION_GENERATION, 1L)
      .putLong(KEY_AWAITING_SERVICE_START_AT_MS, now)
      .putLong(KEY_ACCUMULATED_PAUSED_MS, 0L)
      .putLong(KEY_INTERVAL_MS, intervalMs)
      .putFloat(KEY_MIN_DISTANCE_METERS, minDistanceMeters)
      .putBoolean(KEY_RECOVERY_REQUIRED, false)
      .remove(KEY_LAST_ERROR)
      .remove(KEY_PAUSE_STARTED_AT_MS)
      // A newly user-started session acknowledges any older terminal handoff.
      .remove(KEY_STOPPED_SESSION_ID)
      .remove(KEY_STOPPED_AT_MS)
      .remove(KEY_STOPPED_ACCUMULATED_PAUSED_MS)
      .remove(KEY_LAST_RECORDED_AT_MS)
      .commit()
    return status()
  }

  /**
   * Admits a command only when it names the currently durable active session.
   *
   * Notification PendingIntents can outlive a workout, and Android may
   * deliver them after a newer workout has claimed the recorder. Keep this
   * check inside the store lock so the action-specific conditional methods
   * below cannot accidentally mutate that newer checkpoint. `null` covers a
   * missing ID, terminal handoff, idle checkpoint, and a different session.
   */
  @Synchronized
  fun activeStatusForSession(sessionId: String?): WorkoutEngineStatus? {
    if (sessionId.isNullOrBlank()) return null
    val current = status()
    return current.takeIf { it.isActive && it.sessionId == sessionId }
  }

  /**
   * Atomically validates a notification/service compare-and-set token against
   * the current durable checkpoint. This is stricter than UUID ownership:
   * queued old Pause/Resume/Stop intents for the same workout become no-ops
   * after any newer native transition advances the generation.
   */
  @Synchronized
  fun activeStatusForExpectedAction(
    expectation: WorkoutActionExpectation?,
  ): WorkoutEngineStatus? {
    expectation ?: return null
    val current = status()
    return current.takeIf {
      it.isActive &&
        it.sessionId == expectation.sessionId &&
        it.persistedPhase == expectation.persistedPhase &&
        it.recoveryRequired == expectation.recoveryRequired &&
        it.transitionGeneration == expectation.transitionGeneration
    }
  }

  @Synchronized
  fun pauseIfExpectedAction(expectation: WorkoutActionExpectation?): WorkoutEngineStatus? {
    if (activeStatusForExpectedAction(expectation) == null) return null
    return pause()
  }

  @Synchronized
  fun resumeIfAllowedForExpectedAction(
    expectation: WorkoutActionExpectation?,
    allowed: Boolean,
    unavailableErrorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForExpectedAction(expectation) == null) return null
    return resumeIfAllowed(
      allowed = allowed,
      unavailableErrorMessage = unavailableErrorMessage,
      nativeTransitionAtMs = nativeTransitionAtMs,
    )
  }

  @Synchronized
  fun finishIfExpectedAction(
    expectation: WorkoutActionExpectation?,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForExpectedAction(expectation) == null) return null
    return finish(nativeTransitionAtMs)
  }

  @Synchronized
  fun pauseForRecoveryIfExpectedAction(
    expectation: WorkoutActionExpectation?,
    errorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForExpectedAction(expectation) == null) return null
    return pauseForRecovery(
      errorMessage = errorMessage,
      nativeTransitionAtMs = nativeTransitionAtMs,
    )
  }

  @Synchronized
  fun markRecoveryRequiredIfExpectedAction(
    expectation: WorkoutActionExpectation?,
  ): WorkoutEngineStatus? {
    if (activeStatusForExpectedAction(expectation) == null) return null
    return markRecoveryRequiredIfActive()
  }

  /**
   * Marks an accepted visible start/resume as waiting for actual foreground
   * admission. Repeating an explicit user action refreshes the bounded grace,
   * but it never advances the action generation because recorder state has not
   * changed yet.
   */
  @Synchronized
  fun markServiceStartPendingIfExpectedAction(
    expectation: WorkoutActionExpectation?,
  ): WorkoutEngineStatus? {
    val current = activeStatusForExpectedAction(expectation) ?: return null
    if (current.persistedPhase != WorkoutEnginePhase.RECORDING || current.recoveryRequired) {
      return null
    }
    preferences.edit()
      .putLong(KEY_AWAITING_SERVICE_START_AT_MS, safeNow())
      .commit()
    return status()
  }

  /**
   * Clears start grace only after the service successfully called
   * startForeground. The same expected token prevents an obsolete queued
   * Start/Resume command from acknowledging a newer checkpoint.
   */
  @Synchronized
  fun acknowledgeServiceStartIfExpectedAction(
    expectation: WorkoutActionExpectation?,
  ): WorkoutEngineStatus? {
    val current = activeStatusForExpectedAction(expectation) ?: return null
    if (current.persistedPhase != WorkoutEnginePhase.RECORDING || current.recoveryRequired) {
      return null
    }
    if (current.awaitingServiceStartAtMs == null) return current
    preferences.edit().remove(KEY_AWAITING_SERVICE_START_AT_MS).commit()
    return status()
  }

  /**
   * A native status read calls this only after it has established that no live
   * foreground service exists. Before the persisted grace expires, retain the
   * accepted start; after it expires (or if no acknowledgement was ever
   * pending), pause at the last durable native boundary rather than at this
   * later poll time.
   */
  @Synchronized
  fun pauseForMissingServiceIfStartGraceExpired(): WorkoutEngineStatus {
    val current = status()
    if (
      !current.isActive ||
      current.persistedPhase != WorkoutEnginePhase.RECORDING ||
      current.recoveryRequired
    ) {
      return current
    }
    val awaitingSinceMs = current.awaitingServiceStartAtMs
    val observedAtMs = safeNow()
    if (
      awaitingSinceMs != null &&
      // A backward wall-clock jump must not turn this bounded grace into an
      // unbounded phantom recorder. Failing closed preserves the last durable
      // route/start boundary and asks the user to Resume explicitly.
      observedAtMs >= awaitingSinceMs &&
      observedAtMs < saturatingAdd(awaitingSinceMs, WorkoutEngineContract.SERVICE_START_GRACE_MS)
    ) {
      return current
    }
    return pauseForRecovery(
      errorMessage = "Android recorder is not running; choose Resume or Finish.",
      nativeTransitionAtMs = null,
    )
  }

  /** Legacy session ownership helper; notification actions use expected-action fencing above. */
  @Synchronized
  fun pauseIfActiveSession(sessionId: String?): WorkoutEngineStatus? {
    if (activeStatusForSession(sessionId) == null) return null
    return pause()
  }

  /** Legacy session ownership helper; notification actions use expected-action fencing above. */
  @Synchronized
  fun resumeIfAllowedForActiveSession(
    sessionId: String?,
    allowed: Boolean,
    unavailableErrorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForSession(sessionId) == null) return null
    return resumeIfAllowed(
      allowed = allowed,
      unavailableErrorMessage = unavailableErrorMessage,
      nativeTransitionAtMs = nativeTransitionAtMs,
    )
  }

  /** Legacy session ownership helper; notification actions use expected-action fencing above. */
  @Synchronized
  fun finishIfActiveSession(
    sessionId: String?,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForSession(sessionId) == null) return null
    return finish(nativeTransitionAtMs)
  }

  /** Legacy session ownership helper; notification actions use expected-action fencing above. */
  @Synchronized
  fun pauseForRecoveryIfActiveSession(
    sessionId: String?,
    errorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus? {
    if (activeStatusForSession(sessionId) == null) return null
    return pauseForRecovery(
      errorMessage = errorMessage,
      nativeTransitionAtMs = nativeTransitionAtMs,
    )
  }

  /**
   * Legacy session ownership helper; runtime-false notification actions now
   * use [markRecoveryRequiredIfExpectedAction].
   */
  @Synchronized
  fun markRecoveryRequiredIfActiveSession(sessionId: String?): WorkoutEngineStatus? {
    if (activeStatusForSession(sessionId) == null) return null
    return markRecoveryRequiredIfActive()
  }

  /** Records a point only after [WorkoutLocationStore] made it durable. */
  @Synchronized
  fun markLocationRecorded(locationTimestampMs: Long): WorkoutEngineStatus {
    val current = status()
    if (
      current.persistedPhase != WorkoutEnginePhase.RECORDING ||
      current.recoveryRequired ||
      current.sessionId.isNullOrBlank()
    ) {
      return current
    }
    val observedAtMs = safeNow()
    val recordedAtMs = WorkoutEngineTiming.sanitizeRecordedAt(
      candidateAtMs = locationTimestampMs,
      startedAtMs = current.startedAtMs,
      previousRecordedAtMs = current.lastRecordedAtMs,
      observedAtMs = observedAtMs,
    ) ?: return current
    if (recordedAtMs == current.lastRecordedAtMs) return current
    preferences.edit()
      .putLong(KEY_LAST_RECORDED_AT_MS, recordedAtMs)
      .putLong(KEY_UPDATED_AT_MS, recordedAtMs)
      .commit()
    return status()
  }

  /**
   * Produces the only timestamp that may be written to the native route
   * buffer. It deliberately does not mutate the checkpoint: callers must
   * first commit their SQLite row, then call [markLocationRecorded] with this
   * same value so a crash can only under-count later active time.
   */
  @Synchronized
  fun sanitizedLocationTimestamp(locationTimestampMs: Long): Long? {
    val current = status()
    if (
      current.persistedPhase != WorkoutEnginePhase.RECORDING ||
      current.recoveryRequired ||
      current.sessionId.isNullOrBlank()
    ) {
      return null
    }
    return WorkoutEngineTiming.sanitizeRecordedAt(
      candidateAtMs = locationTimestampMs,
      startedAtMs = current.startedAtMs,
      previousRecordedAtMs = current.lastRecordedAtMs,
      observedAtMs = safeNow(),
    )
  }

  @Synchronized
  fun pause(): WorkoutEngineStatus {
    val current = status()
    // A delayed notification Pause must not clear an already durable recovery
    // requirement or replace its conservative boundary with the delivery time.
    if (!current.isActive) return current
    if (current.persistedPhase == WorkoutEnginePhase.PAUSED || current.recoveryRequired) {
      return persistOpenPauseBoundaryIfMissing(current)
    }
    val pauseStartedAtMs = boundaryFor(current, nativeTransitionAtMs = safeNow()) ?: return current
    return writeOpenPause(
      current = current,
      pauseStartedAtMs = pauseStartedAtMs,
      recoveryRequired = false,
      errorMessage = null,
    )
  }

  @Synchronized
  fun resume(): WorkoutEngineStatus {
    val current = status()
    // A duplicated/stale Resume must not manufacture a new transition for a
    // recorder that is already healthy and recording.
    if (
      !current.isActive ||
      (current.persistedPhase == WorkoutEnginePhase.RECORDING && !current.recoveryRequired)
    ) {
      return current
    }
    val resumedAtMs = boundaryFor(current, nativeTransitionAtMs = safeNow()) ?: return current
    val pauseStartedAtMs = openPauseBoundaryFor(current) ?: return current
    val completedPauseMs = (resumedAtMs - pauseStartedAtMs).coerceAtLeast(0L)
    val accumulatedPausedMs = saturatingAdd(
      current.accumulatedPausedMs ?: 0L,
      completedPauseMs,
    )
    preferences.edit()
      .putString(KEY_PHASE, WorkoutEnginePhase.RECORDING.wireValue)
      .putBoolean(KEY_RECOVERY_REQUIRED, false)
      .putLong(KEY_TRANSITION_AT_MS, resumedAtMs)
      .putLong(KEY_UPDATED_AT_MS, resumedAtMs)
      .putLong(KEY_ACCUMULATED_PAUSED_MS, accumulatedPausedMs)
      .putLong(KEY_TRANSITION_GENERATION, nextGeneration(current.transitionGeneration))
      .remove(KEY_PAUSE_STARTED_AT_MS)
      .remove(KEY_AWAITING_SERVICE_START_AT_MS)
      .remove(KEY_LAST_ERROR)
      .commit()
    return status()
  }

  /**
   * Applies a user-requested resume only after the native service has checked
   * its provider/permission prerequisites. A failed check keeps recovery
   * paused rather than briefly reopening recording at notification-delivery
   * time and then pausing again.
   */
  @Synchronized
  fun resumeIfAllowed(
    allowed: Boolean,
    unavailableErrorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus = if (allowed) {
    resume()
  } else {
    pauseForRecovery(
      errorMessage = unavailableErrorMessage,
      nativeTransitionAtMs = nativeTransitionAtMs,
    )
  }

  /**
   * Clears active state but keeps a terminal handoff. If Android did not
   * witness the stop ([nativeTransitionAtMs] is null), use the last durable
   * native fact instead of claiming the later bridge command time as active.
   */
  @Synchronized
  fun finish(nativeTransitionAtMs: Long? = null): WorkoutEngineStatus {
    val current = status()
    val sessionId = current.sessionId ?: return current
    if (!current.isActive) return current
    // A Stop action is allowed while the recorder is paused or awaiting
    // recovery. In that case a later notification/bridge delivery is not
    // evidence that the workout was active until then. Preserve the pause
    // boundary instead. Only a healthy recording session may use a fresh
    // native stop observation.
    val healthyRecording =
      current.persistedPhase == WorkoutEnginePhase.RECORDING && !current.recoveryRequired
    val stoppedAtMs = if (healthyRecording) {
      boundaryFor(
        current,
        nativeTransitionAtMs = nativeTransitionAtMs,
      )
    } else {
      // Do not fold an open paused/recovery interval into a terminal total:
      // the terminal active boundary stays at its native pause start, so a
      // delayed Finish cannot assert that the paused wall time was active.
      openPauseBoundaryFor(current) ?: boundaryFor(current, nativeTransitionAtMs = null)
    } ?: return current
    preferences.edit()
      .removeActiveCheckpoint()
      .putString(KEY_STOPPED_SESSION_ID, sessionId)
      .putLong(KEY_STOPPED_AT_MS, stoppedAtMs)
      .putLong(KEY_STOPPED_ACCUMULATED_PAUSED_MS, current.accumulatedPausedMs ?: 0L)
      .commit()
    return status()
  }

  /**
   * Removes a terminal handoff only when the caller has already durably
   * deleted that exact completed canonical workout. A non-matching ID is a
   * no-op so clearing history for one session cannot hide another session's
   * pending native Stop reconciliation.
   */
  @Synchronized
  fun clearTerminalHandoff(sessionId: String): Boolean {
    if (sessionId.isBlank()) return false
    val stoppedSessionId = preferences.getString(KEY_STOPPED_SESSION_ID, null)
    if (stoppedSessionId != sessionId) return false
    preferences.edit()
      .remove(KEY_STOPPED_SESSION_ID)
      .remove(KEY_STOPPED_AT_MS)
      .remove(KEY_STOPPED_ACCUMULATED_PAUSED_MS)
      .commit()
    return true
  }

  /**
   * Used when native cannot know the exact interruption moment (for example a
   * new bridge sees no running service). It intentionally reuses a prior
   * durable boundary rather than System.currentTimeMillis().
   */
  @Synchronized
  fun markRecoveryRequiredIfActive(): WorkoutEngineStatus = pauseForRecovery()

  /**
   * Moves the recorder to a user-recoverable paused checkpoint. Callers with a
   * real native event pass its timestamp; callers discovering an old loss omit
   * it so any unobserved downtime stays excluded from active time.
   */
  @Synchronized
  fun pauseForRecovery(
    errorMessage: String? = null,
    nativeTransitionAtMs: Long? = null,
  ): WorkoutEngineStatus {
    val current = status()
    if (!current.isActive) return current
    // A later service teardown may discover an already-paused session. Its
    // destruction time is not evidence of recording after the durable pause
    // boundary, so fresh native time is accepted only from healthy recording.
    val healthyRecording =
      current.persistedPhase == WorkoutEnginePhase.RECORDING && !current.recoveryRequired
    val pauseStartedAtMs = if (healthyRecording) {
      boundaryFor(
        current,
        nativeTransitionAtMs = nativeTransitionAtMs,
      )
    } else {
      openPauseBoundaryFor(current) ?: boundaryFor(current, nativeTransitionAtMs = null)
    } ?: return current
    return writeOpenPause(
      current = current,
      pauseStartedAtMs = pauseStartedAtMs,
      recoveryRequired = true,
      errorMessage = errorMessage,
    )
  }

  @Synchronized
  fun clearRecoveryRequired(): WorkoutEngineStatus {
    val current = status()
    if (!current.isActive) return current
    preferences.edit()
      .putBoolean(KEY_RECOVERY_REQUIRED, false)
      .putLong(KEY_UPDATED_AT_MS, current.transitionAtMs ?: current.updatedAtMs ?: safeNow())
      .apply {
        if (current.recoveryRequired) {
          putLong(KEY_TRANSITION_GENERATION, nextGeneration(current.transitionGeneration))
        }
      }
      .commit()
    return status()
  }

  @Synchronized
  fun markError(message: String?): WorkoutEngineStatus {
    preferences.edit()
      .apply {
        if (message == null) remove(KEY_LAST_ERROR) else putString(KEY_LAST_ERROR, message)
      }
      .putLong(KEY_UPDATED_AT_MS, safeNow())
      .commit()
    return status()
  }

  /** Writes an open pause/recovery interval without ever replacing its start. */
  private fun writeOpenPause(
    current: WorkoutEngineStatus,
    pauseStartedAtMs: Long,
    recoveryRequired: Boolean,
    errorMessage: String?,
  ): WorkoutEngineStatus {
    val existingPauseStartedAtMs = openPauseBoundaryFor(current)
    val durablePauseStartedAtMs = existingPauseStartedAtMs ?: pauseStartedAtMs
    val changesActionState =
      current.persistedPhase != WorkoutEnginePhase.PAUSED ||
        current.recoveryRequired != recoveryRequired
    preferences.edit()
      .putString(KEY_PHASE, WorkoutEnginePhase.PAUSED.wireValue)
      .putBoolean(KEY_RECOVERY_REQUIRED, recoveryRequired)
      .putLong(KEY_TRANSITION_AT_MS, durablePauseStartedAtMs)
      .putLong(KEY_UPDATED_AT_MS, durablePauseStartedAtMs)
      .putLong(KEY_PAUSE_STARTED_AT_MS, durablePauseStartedAtMs)
      .apply {
        if (changesActionState) {
          putLong(KEY_TRANSITION_GENERATION, nextGeneration(current.transitionGeneration))
        }
      }
      .remove(KEY_AWAITING_SERVICE_START_AT_MS)
      .apply {
        if (errorMessage == null) remove(KEY_LAST_ERROR) else putString(KEY_LAST_ERROR, errorMessage)
      }
      .commit()
    return status()
  }

  /** Backfills the explicit pause-start key for a pre-ledger checkpoint. */
  private fun persistOpenPauseBoundaryIfMissing(current: WorkoutEngineStatus): WorkoutEngineStatus {
    val pauseStartedAtMs = openPauseBoundaryFor(current) ?: return current
    if (current.pauseStartedAtMs == pauseStartedAtMs && preferences.contains(KEY_PAUSE_STARTED_AT_MS)) {
      return current
    }
    preferences.edit().putLong(KEY_PAUSE_STARTED_AT_MS, pauseStartedAtMs).commit()
    return status()
  }

  private fun openPauseBoundaryFor(current: WorkoutEngineStatus): Long? {
    if (current.persistedPhase != WorkoutEnginePhase.PAUSED && !current.recoveryRequired) {
      return null
    }
    return current.pauseStartedAtMs
      ?: current.transitionAtMs
      ?: current.lastRecordedAtMs
      ?: current.startedAtMs
  }

  private fun saturatingAdd(first: Long, second: Long): Long {
    val nonNegativeFirst = first.coerceAtLeast(0L)
    val nonNegativeSecond = second.coerceAtLeast(0L)
    return if (Long.MAX_VALUE - nonNegativeFirst < nonNegativeSecond) {
      Long.MAX_VALUE
    } else {
      nonNegativeFirst + nonNegativeSecond
    }
  }

  private fun nextGeneration(current: Long?): Long {
    val normalized = (current ?: 0L).coerceAtLeast(0L)
    return if (normalized == Long.MAX_VALUE) Long.MAX_VALUE else normalized + 1L
  }

  private fun boundaryFor(
    current: WorkoutEngineStatus,
    nativeTransitionAtMs: Long?,
  ): Long? = WorkoutEngineTiming.resolveBoundaryAt(
    nativeTransitionAtMs = nativeTransitionAtMs,
    startedAtMs = current.startedAtMs,
    lastRecordedAtMs = current.lastRecordedAtMs,
    previousTransitionAtMs = current.transitionAtMs,
    observedAtMs = safeNow(),
  )

  private fun safeNow(): Long = nowMs().takeIf { it > 0L } ?: 1L

  private fun SharedPreferences.Editor.removeActiveCheckpoint(): SharedPreferences.Editor =
    remove(KEY_SESSION_ID)
      .remove(KEY_PHASE)
      .remove(KEY_STARTED_AT_MS)
      .remove(KEY_UPDATED_AT_MS)
      .remove(KEY_LAST_RECORDED_AT_MS)
      .remove(KEY_TRANSITION_AT_MS)
      .remove(KEY_TRANSITION_GENERATION)
      .remove(KEY_AWAITING_SERVICE_START_AT_MS)
      .remove(KEY_ACCUMULATED_PAUSED_MS)
      .remove(KEY_PAUSE_STARTED_AT_MS)
      .remove(KEY_INTERVAL_MS)
      .remove(KEY_MIN_DISTANCE_METERS)
      .remove(KEY_RECOVERY_REQUIRED)
      .remove(KEY_LAST_ERROR)

  private fun SharedPreferences.longOrNull(key: String): Long? =
    if (contains(key)) getLong(key, 0L).takeIf { it > 0L } else null

  private fun SharedPreferences.nonNegativeLong(key: String): Long =
    if (contains(key)) getLong(key, 0L).coerceAtLeast(0L) else 0L

  private companion object {
    const val KEY_SESSION_ID = "session_id"
    const val KEY_PHASE = "phase"
    const val KEY_STARTED_AT_MS = "started_at_ms"
    const val KEY_UPDATED_AT_MS = "updated_at_ms"
    const val KEY_LAST_RECORDED_AT_MS = "last_recorded_at_ms"
    const val KEY_TRANSITION_AT_MS = "transition_at_ms"
    const val KEY_TRANSITION_GENERATION = "transition_generation"
    const val KEY_AWAITING_SERVICE_START_AT_MS = "awaiting_service_start_at_ms"
    const val KEY_ACCUMULATED_PAUSED_MS = "accumulated_paused_ms"
    const val KEY_PAUSE_STARTED_AT_MS = "pause_started_at_ms"
    const val KEY_INTERVAL_MS = "interval_ms"
    const val KEY_MIN_DISTANCE_METERS = "min_distance_meters"
    const val KEY_RECOVERY_REQUIRED = "recovery_required"
    const val KEY_LAST_ERROR = "last_error"
    const val KEY_STOPPED_SESSION_ID = "stopped_session_id"
    const val KEY_STOPPED_AT_MS = "stopped_at_ms"
    const val KEY_STOPPED_ACCUMULATED_PAUSED_MS = "stopped_accumulated_paused_ms"
  }
}
