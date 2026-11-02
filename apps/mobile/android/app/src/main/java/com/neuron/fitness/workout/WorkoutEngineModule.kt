package com.neuron.fitness.workout

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Build
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableMap

/**
 * Legacy-compatible React Native bridge for the Kotlin workout engine.
 *
 * It intentionally does not request Android runtime permissions. The React UI
 * must explain and request location/notification permission first, then call
 * start from a visible Activity. This avoids Android 14's background FGS trap.
 */
class WorkoutEngineModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  private val stateStore = WorkoutEngineStore(reactContext)
  private val locationStore = WorkoutLocationStore(reactContext)
  private val playerStore = PhoneWorkoutPlayerStore(locationStore)

  init {
    WorkoutEngineEventEmitter.attach(reactContext)
    // A fresh React process cannot tell whether an old native service was
    // terminated without its onDestroy callback. Do not silently resume it.
    // Recheck runtime liveness under the same lock as a service Start so this
    // conservative recovery write cannot race a recorder becoming live.
    synchronized(WorkoutEngineRuntime.locationTransitionLock) {
      if (!WorkoutEngineRuntime.isServiceRunning()) {
        stateStore.pauseForMissingServiceIfStartGraceExpired()
      }
    }
  }

  override fun getName(): String = WorkoutEngineContract.MODULE_NAME

  override fun invalidate() {
    WorkoutEngineEventEmitter.detach(reactContext)
    super.invalidate()
  }

  /** Required by NativeEventEmitter; events are source-driven by the service. */
  @ReactMethod
  fun addListener(eventName: String) = Unit

  /** Required by NativeEventEmitter; no per-listener native resource exists. */
  @ReactMethod
  fun removeListeners(count: Double) = Unit

  /**
   * Starts a visible-user-initiated workout.
   *
   * options = { sessionId: string, intervalMs?: number, minDistanceMeters?: number }
  */
  @ReactMethod
  fun start(options: ReadableMap, promise: Promise) {
    var dispatchedExpectation: WorkoutActionExpectation? = null
    val sessionId = try {
      requiredSessionId(options)
    } catch (error: WorkoutEngineException) {
      promise.reject(error.code, error.message)
      return
    }
    try {
      ensureVisibleActivity()
      ensureLocationReady()

      val intervalMs = longOption(
        options,
        "intervalMs",
        WorkoutEngineContract.DEFAULT_INTERVAL_MS,
      ).coerceIn(WorkoutEngineContract.MIN_INTERVAL_MS, WorkoutEngineContract.MAX_INTERVAL_MS)
      val minDistanceMeters = floatOption(
        options,
        "minDistanceMeters",
        WorkoutEngineContract.DEFAULT_MIN_DISTANCE_METERS,
      ).coerceIn(0f, WorkoutEngineContract.MAX_MIN_DISTANCE_METERS)
      val plan = if (options.hasKey("planJson") && !options.isNull("planJson"))
        PhoneWorkoutPlanCodec.decode(options.getString("planJson") ?: error("Missing outline")) else null

      // Check and checkpoint under the same transition lock used by service
      // commands and native route callbacks. A delayed command must never
      // observe one session and then overwrite a newer one in begin().
      val status = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        val current = stateStore.status()
        if (current.isActive && current.sessionId != sessionId) {
          null
        } else {
          // Persist the immutable selected outline before admitting its recorder.
          // A failed plan write cannot silently start an unguided replacement.
          val existingExecution = playerStore.load(sessionId)
          if (plan != null && existingExecution != null) {
            check(existingExecution.plan == plan) { "This workout already owns a different immutable outline." }
          }
          if (!current.isActive && current.stoppedSessionId != sessionId && existingExecution != null) {
            check(!existingExecution.ended && existingExecution.lastSequence < 0 && existingExecution.events.isEmpty() && existingExecution.laps.isEmpty()) {
              "An earlier execution already owns this workout ID. Finish the retained workout before starting another."
            }
          }
          if (!current.isActive && current.stoppedSessionId != sessionId && existingExecution == null) {
            playerStore.save(PhoneWorkoutPlayer.begin(sessionId, System.currentTimeMillis(), plan))
          }
          val begun = stateStore.begin(sessionId, intervalMs, minDistanceMeters)
          dispatchedExpectation = begun.actionExpectation()
          // Use the native recorder's exact durable origin, rather than a later
          // JS timestamp. Repeated starts never change a previously begun plan.
          if (!current.isActive && current.stoppedSessionId != sessionId && begun.sessionId == sessionId) {
            val initialized = playerStore.load(sessionId)!!
            playerStore.save(initialized.copy(startedAtMs = begun.startedAtMs ?: initialized.startedAtMs))
          }
          if (!WorkoutEngineRuntime.isServiceRunning()) {
            stateStore.markServiceStartPendingIfExpectedAction(begun.actionExpectation()) ?: begun
          } else {
            begun
          }
        }
      }
      if (status == null) {
        promise.reject(
          ERROR_ACTIVE_SESSION,
          "A native workout session is already active. Recover or stop it before starting another.",
        )
        return
      }
      if (!status.isActive || status.sessionId != sessionId) {
        promise.reject(
          ERROR_TERMINAL_SESSION,
          "This workout session is already stopped. Finish it before starting a new workout.",
        )
        return
      }

      // Checkpoint before the asynchronous service launch so a crash between
      // the tap and service creation is visible as a recovery-needed session.
      dispatchedExpectation = status.actionExpectation()
      dispatchService(WorkoutEngineContract.ACTION_START, status)
      promise.resolve(commandResult(status, accepted = true))
    } catch (error: WorkoutEngineException) {
      promise.reject(error.code, error.message)
    } catch (error: SecurityException) {
      synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        stateStore.pauseForRecoveryIfExpectedAction(
          expectation = dispatchedExpectation,
          errorMessage = "Android denied foreground location recording",
          nativeTransitionAtMs = null,
        )
      }
      promise.reject(ERROR_SERVICE_START, "Android denied foreground location recording", error)
    } catch (error: RuntimeException) {
      synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        stateStore.pauseForRecoveryIfExpectedAction(
          expectation = dispatchedExpectation,
          errorMessage = error.message,
          nativeTransitionAtMs = null,
        )
      }
      promise.reject(ERROR_SERVICE_START, "Unable to start the native workout service", error)
    }
  }

  @ReactMethod
  fun pause(promise: Promise) = sendActiveSessionCommand(
    WorkoutEngineContract.ACTION_PAUSE,
    promise,
  )

  @ReactMethod
  fun resume(promise: Promise) {
    try {
      ensureVisibleActivity()
      ensureLocationReady()
      sendActiveSessionCommand(WorkoutEngineContract.ACTION_RESUME, promise)
    } catch (error: WorkoutEngineException) {
      promise.reject(error.code, error.message)
    }
  }

  @ReactMethod
  fun stop(promise: Promise) = sendActiveSessionCommand(
    WorkoutEngineContract.ACTION_STOP,
    promise,
  )

  /** Returns durable state plus device prerequisites; it does not infer metrics. */
  @ReactMethod
  fun getStatus(promise: Promise) {
    try {
      promise.resolve(statusPayload())
    } catch (error: RuntimeException) {
      promise.reject("E_STATUS", "Unable to read native workout status", error)
    }
  }

  @ReactMethod
  fun prepareExecution(sessionId: String, planJson: String, promise: Promise) {
    try {
      ensureVisibleActivity()
      require(sessionId.isNotBlank() && sessionId.length <= 160)
      val plan = PhoneWorkoutPlanCodec.decode(planJson)
      synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        check(!stateStore.status().isActive) { "Finish the current workout before preparing another." }
        val existing = playerStore.load(sessionId)
        if (existing == null) playerStore.save(PhoneWorkoutPlayer.begin(sessionId, System.currentTimeMillis(), plan))
        else check(existing.plan == plan && existing.lastSequence < 0 && !existing.ended) { "A different execution already owns this workout ID." }
      }
      promise.resolve(true)
    } catch (error: RuntimeException) { promise.reject("E_PLAYER_PREPARE", "The selected outline could not be saved before recording. No recorder was started.", error) }
  }

  @ReactMethod
  fun getExecution(sessionId: String, promise: Promise) {
    try {
      val execution = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        var saved = playerStore.load(sessionId)
        val status = stateStore.status()
        // A terminal handoff can repair a missed final player checkpoint. It
        // supplies a native boundary; reading never advances live progression.
        if (saved != null && status.stoppedSessionId == sessionId && !saved.ended) {
          val terminal = PhoneWorkoutPlayer.checkpoint(saved, status)
          playerStore.save(terminal)
          saved = terminal
        }
        saved
      }
      promise.resolve(execution?.let(playerStore::encode))
    } catch (error: RuntimeException) {
      promise.reject("E_PLAYER_READ", "Outline and laps could not be read. The GPS workout is retained.", error)
    }
  }

  @ReactMethod
  fun playerAction(sessionId: String, stageIndex: Double, lapCount: Double, action: String, promise: Promise) {
    try {
      ensureVisibleActivity()
      require(action == "skip" || action == "lap")
      require(stageIndex.isFinite() && stageIndex in 0.0..128.0 && stageIndex == stageIndex.toInt().toDouble())
      require(lapCount.isFinite() && lapCount in 0.0..1_000.0 && lapCount == lapCount.toInt().toDouble())
      val status = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        stateStore.activeStatusForSession(sessionId)
      } ?: error("This workout is no longer active.")
      check(WorkoutEngineRuntime.isServiceRunning() && status.persistedPhase == WorkoutEnginePhase.RECORDING && !status.recoveryRequired) {
        "Resume the native recorder before changing stages or laps."
      }
      val intent = Intent(reactContext, WorkoutTrackingService::class.java).apply {
        this.action = if (action == "skip") WorkoutEngineContract.ACTION_PLAYER_SKIP else WorkoutEngineContract.ACTION_PLAYER_LAP
        putExpectedWorkoutAction(status.actionExpectation() ?: error("Recorder state changed."))
        putExtra("playerStageIndex", stageIndex.toInt()); putExtra("playerLapCount", lapCount.toInt())
      }
      reactContext.startService(intent)
      promise.resolve(true)
    } catch (error: RuntimeException) {
      promise.reject("E_PLAYER_ACTION", error.message ?: "The workout action could not be accepted.", error)
    }
  }

  /** Explicit history cleanup or rollback of a never-started prepared outline; ordinary route drains never call this. */
  @ReactMethod
  fun clearExecution(sessionId: String, promise: Promise) {
    try {
      val removed = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        check(stateStore.activeStatusForSession(sessionId) == null) { "An active workout is protected." }
        playerStore.delete(sessionId)
      }
      promise.resolve(removed)
    } catch (error: RuntimeException) { promise.reject("E_PLAYER_DELETE", "Native outline/lap cleanup failed.", error) }
  }

  /**
   * Retrieves points already made durable by the foreground service.
   * The caller must maintain a per-session high-water [afterSequence] and copy
   * the returned records into its canonical SQLite transaction before cleanup.
   */
  @ReactMethod
  fun readBufferedLocations(
    sessionId: String,
    afterSequence: Double,
    limit: Double,
    promise: Promise,
  ) {
    if (sessionId.isBlank()) {
      promise.reject(ERROR_INVALID_SESSION, "sessionId is required")
      return
    }
    try {
      val points = locationStore.readAfter(
        sessionId = sessionId,
        afterSequence = afterSequence.toLong().coerceAtLeast(-1L),
        limit = limit.toInt(),
      )
      val output = Arguments.createArray()
      points.forEach { output.pushMap(WorkoutEngineEventEmitter.locationMap(it)) }
      promise.resolve(output)
    } catch (error: RuntimeException) {
      promise.reject("E_LOCATION_BUFFER", "Unable to read the native location buffer", error)
    }
  }

  /**
   * Deletes a session's native buffer only after JS has copied/uploaded it.
   * This is intentionally explicit so a bridge crash cannot silently lose data.
   */
  @ReactMethod
  fun clearBufferedLocations(sessionId: String, promise: Promise) {
    if (sessionId.isBlank()) {
      promise.reject(ERROR_INVALID_SESSION, "sessionId is required")
      return
    }
    try {
      val deleted = locationStore.clearSession(sessionId)
      promise.resolve(deleted.toDouble())
    } catch (error: RuntimeException) {
      promise.reject("E_LOCATION_BUFFER", "Unable to clear the native location buffer", error)
    }
  }

  /**
   * Clears the retained native Stop handoff after JavaScript has successfully
   * committed deletion of the matching canonical completed workout. This
   * method must never run before that canonical deletion: the handoff is what
   * lets a bridge reload reconcile notification Stop without using JS time.
   */
  @ReactMethod
  fun clearTerminalHandoff(sessionId: String, promise: Promise) {
    if (sessionId.isBlank()) {
      promise.reject(ERROR_INVALID_SESSION, "sessionId is required")
      return
    }
    try {
      promise.resolve(stateStore.clearTerminalHandoff(sessionId))
    } catch (error: RuntimeException) {
      promise.reject("E_TERMINAL_HANDOFF", "Unable to clear the native workout handoff", error)
    }
  }

  private fun sendActiveSessionCommand(action: String, promise: Promise) {
    try {
      val status = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        stateStore.status()
      }
      val expectation = status.actionExpectation()
      if (!status.isActive || expectation == null) {
        promise.reject(ERROR_NO_ACTIVE_SESSION, "There is no active native workout session")
        return
      }
      if (!WorkoutEngineRuntime.isServiceRunning()) {
        if (action == WorkoutEngineContract.ACTION_STOP) {
          val stopped = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
            stateStore.finishIfExpectedAction(expectation)
          }
          if (stopped == null) {
            promise.reject(ERROR_NO_ACTIVE_SESSION, "There is no active native workout session")
            return
          }
          promise.resolve(commandResult(stopped, accepted = true))
          return
        }
        if (action == WorkoutEngineContract.ACTION_RESUME) {
          // Resume is a fresh, visible user action. Android permits a new
          // foreground service here, so restore the durable checkpoint instead
          // of claiming recovery is possible but rejecting the action.
          var resumedExpectation: WorkoutActionExpectation? = null
          try {
            val resumed = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
              val reopened = stateStore.resumeIfAllowedForExpectedAction(
                expectation = expectation,
                allowed = true,
              )
              if (reopened == null) {
                null
              } else {
                val pending = stateStore.markServiceStartPendingIfExpectedAction(
                  reopened.actionExpectation(),
                ) ?: reopened
                resumedExpectation = pending.actionExpectation()
                pending
              }
            }
            if (resumed == null) {
              promise.reject(ERROR_NO_ACTIVE_SESSION, "There is no active native workout session")
              return
            }
            dispatchService(action, resumed)
            promise.resolve(commandResult(resumed, accepted = true))
          } catch (error: RuntimeException) {
            synchronized(WorkoutEngineRuntime.locationTransitionLock) {
              stateStore.pauseForRecoveryIfExpectedAction(
                expectation = resumedExpectation,
                errorMessage = error.message,
                nativeTransitionAtMs = null,
              )
            }
            throw error
          }
          return
        }
        val recovery = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
          stateStore.markRecoveryRequiredIfExpectedAction(expectation)
        }
        if (recovery == null) {
          promise.reject(ERROR_NO_ACTIVE_SESSION, "There is no active native workout session")
          return
        }
        promise.resolve(commandResult(recovery, accepted = false))
        return
      }
      dispatchService(action, status)
      promise.resolve(commandResult(status, accepted = true))
    } catch (error: SecurityException) {
      promise.reject(ERROR_SERVICE_START, "Android denied the workout service command", error)
    } catch (error: RuntimeException) {
      promise.reject(ERROR_SERVICE_START, "Unable to send the workout service command", error)
    }
  }

  private fun dispatchService(
    action: String,
    status: WorkoutEngineStatus,
  ) {
    val expectation = status.actionExpectation()
      ?: throw WorkoutEngineException(ERROR_NO_ACTIVE_SESSION, "There is no active native workout session")
    val intent = Intent(reactContext, WorkoutTrackingService::class.java).apply {
      this.action = action
      putExpectedWorkoutAction(expectation)
      putExtra(WorkoutEngineContract.EXTRA_INTERVAL_MS, status.intervalMs)
      putExtra(WorkoutEngineContract.EXTRA_MIN_DISTANCE_METERS, status.minDistanceMeters)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      reactContext.startForegroundService(intent)
    } else {
      reactContext.startService(intent)
    }
  }

  private fun ensureVisibleActivity() {
    val activity = reactContext.currentActivity
    if (
      !WorkoutEngineActivityTracker.hasVisibleActivity() ||
      activity == null ||
      activity.isFinishing ||
      (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN_MR1 && activity.isDestroyed)
    ) {
      throw WorkoutEngineException(
        ERROR_FOREGROUND_REQUIRED,
        "Start or resume location recording from Neuron while it is visible.",
      )
    }
  }

  private fun ensureLocationReady() {
    if (!hasLocationPermission()) {
      throw WorkoutEngineException(
        ERROR_LOCATION_PERMISSION,
        "Fine or approximate location permission is required before recording.",
      )
    }
    val manager = reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    if (
      !manager.isProviderEnabled(LocationManager.GPS_PROVIDER) &&
      !manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
    ) {
      throw WorkoutEngineException(
        ERROR_LOCATION_DISABLED,
        "Turn on location services before recording a workout.",
      )
    }
  }

  private fun hasLocationPermission(): Boolean =
    reactContext.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED ||
      reactContext.checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
      PackageManager.PERMISSION_GRANTED

  private fun statusPayload(): com.facebook.react.bridge.WritableMap {
    val locationPermissionGranted = hasLocationPermission()
    val locationServicesEnabled = areLocationServicesEnabled()
    val serviceRunning = WorkoutEngineRuntime.isServiceRunning()
    val status = checkpointForUnavailableLocation(
      locationPermissionGranted,
      locationServicesEnabled,
      serviceRunning,
    )
    return WorkoutEngineEventEmitter.statusMap(
      status,
      bufferedSessionId(status)?.let(locationStore::count) ?: 0,
    ).apply {
      putBoolean("locationPermissionGranted", locationPermissionGranted)
      putBoolean("locationServicesEnabled", locationServicesEnabled)
      putBoolean("notificationPermissionGranted", notificationPermissionGranted())
      putBoolean("serviceRunning", serviceRunning)
    }
  }

  private fun commandResult(status: WorkoutEngineStatus, accepted: Boolean) =
    WorkoutEngineEventEmitter.statusMap(
      status,
      bufferedSessionId(status)?.let(locationStore::count) ?: 0,
    ).apply {
      putBoolean("accepted", accepted)
      putBoolean("serviceRunning", WorkoutEngineRuntime.isServiceRunning())
    }

  private fun bufferedSessionId(status: WorkoutEngineStatus): String? =
    status.sessionId ?: status.stoppedSessionId

  /**
   * Some Android builds revoke permission or disable providers without a
   * callback to our LocationListener. A bridge status read is still a native
   * observation, but it may be delayed, so the recovery boundary intentionally
   * falls back to the last durable native fact rather than this query's clock.
   */
  private fun checkpointForUnavailableLocation(
    locationPermissionGranted: Boolean,
    locationServicesEnabled: Boolean,
    serviceRunning: Boolean,
  ): WorkoutEngineStatus {
    val current = stateStore.status()
    if (current.persistedPhase != WorkoutEnginePhase.RECORDING || current.recoveryRequired) {
      return current
    }
    return when {
      !locationPermissionGranted -> pauseUnavailableRecorder("Location permission was revoked")
      !locationServicesEnabled -> pauseUnavailableRecorder("Location services are disabled")
      !serviceRunning -> pauseMissingServiceRecorder()
      else -> current
    }
  }

  /**
   * The poll may discover an interruption long after it happened. Write the
   * recovery state with no new transition time while holding the exact lock
   * used by the recorder's location append. That establishes the boundary
   * before any later callback can enter the native buffer. Then ask the live
   * service to own listener/foreground cleanup. The service command only
   * preserves that checkpoint; it never resumes or clears recovery.
   */
  private fun pauseUnavailableRecorder(errorMessage: String): WorkoutEngineStatus {
    val serviceWasRunning = WorkoutEngineRuntime.isServiceRunning()
    val recovery = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
      stateStore.pauseForRecovery(errorMessage = errorMessage)
    }
    if (
      !serviceWasRunning ||
      !WorkoutEngineRuntime.isServiceRunning() ||
      recovery.sessionId.isNullOrBlank()
    ) {
      return recovery
    }
    try {
      dispatchService(WorkoutEngineContract.ACTION_RECOVER, recovery)
    } catch (_: SecurityException) {
      stopRecoveryServiceAfterDispatchFailure()
    } catch (_: RuntimeException) {
      stopRecoveryServiceAfterDispatchFailure()
    }
    return recovery
  }

  /**
   * A false runtime/OS liveness check is not itself a timing observation. The
   * Store owns the bounded persisted start grace and, once it expires, pauses
   * using its started/last-recorded boundary rather than this status poll.
   */
  private fun pauseMissingServiceRecorder(): WorkoutEngineStatus =
    synchronized(WorkoutEngineRuntime.locationTransitionLock) {
      if (WorkoutEngineRuntime.isServiceRunning()) {
        stateStore.status()
      } else {
        stateStore.pauseForMissingServiceIfStartGraceExpired()
      }
    }

  /**
   * The checkpoint above is already serialized with callbacks, so an action
   * dispatch failure cannot reopen active time. If the process still reports a
   * live service, request its destruction so onDestroy obtains the same lock
   * and removes any stale listener/notification. A confirmed dead service
   * needs no additional store write.
   */
  private fun stopRecoveryServiceAfterDispatchFailure() {
    if (WorkoutEngineRuntime.isServiceRunning()) {
      try {
        reactContext.stopService(Intent(reactContext, WorkoutTrackingService::class.java))
      } catch (_: SecurityException) {
        // The callback gate is already recovery-paused under the shared lock.
      } catch (_: RuntimeException) {
        // Do not overwrite the durable boundary with a later bridge time.
      }
    }
  }

  private fun areLocationServicesEnabled(): Boolean {
    val manager = reactContext.getSystemService(Context.LOCATION_SERVICE) as LocationManager
    return manager.isProviderEnabled(LocationManager.GPS_PROVIDER) ||
      manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)
  }

  private fun notificationPermissionGranted(): Boolean =
    Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
      reactContext.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) ==
      PackageManager.PERMISSION_GRANTED

  private fun requiredSessionId(options: ReadableMap): String {
    val sessionId = if (
      options.hasKey("sessionId") &&
      !options.isNull("sessionId")
    ) {
      options.getString("sessionId")?.trim()
    } else {
      null
    }
    if (sessionId.isNullOrBlank() || sessionId.length > 160) {
      throw WorkoutEngineException(
        ERROR_INVALID_SESSION,
        "options.sessionId must be a non-empty value up to 160 characters.",
      )
    }
    return sessionId
  }

  private fun longOption(options: ReadableMap, key: String, fallback: Long): Long =
    if (options.hasKey(key) && !options.isNull(key)) options.getDouble(key).toLong() else fallback

  private fun floatOption(options: ReadableMap, key: String, fallback: Float): Float =
    if (options.hasKey(key) && !options.isNull(key)) options.getDouble(key).toFloat() else fallback

  private class WorkoutEngineException(
    val code: String,
    override val message: String,
  ) : RuntimeException(message)

  private companion object {
    const val ERROR_ACTIVE_SESSION = "E_ACTIVE_SESSION"
    const val ERROR_FOREGROUND_REQUIRED = "E_FOREGROUND_REQUIRED"
    const val ERROR_INVALID_SESSION = "E_INVALID_SESSION"
    const val ERROR_LOCATION_DISABLED = "E_LOCATION_DISABLED"
    const val ERROR_LOCATION_PERMISSION = "E_LOCATION_PERMISSION"
    const val ERROR_NO_ACTIVE_SESSION = "E_NO_ACTIVE_SESSION"
    const val ERROR_SERVICE_START = "E_SERVICE_START"
    const val ERROR_TERMINAL_SESSION = "E_TERMINAL_SESSION"
  }
}
