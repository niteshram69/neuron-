package com.neuron.fitness.workout

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.net.Uri
import com.neuron.fitness.MainActivity
import com.neuron.fitness.R

/**
 * Long-running Android GPS recorder. It is deliberately independent of the
 * React Native runtime: route points first reach native SQLite, then are
 * emitted to JS when a bridge is attached.
 *
 * This service is started only after a visible user action. It is NOT sticky:
 * Android must not silently restart a location recorder after process death.
 * A durable checkpoint surfaces a user-confirmed recovery flow instead.
 */
class WorkoutTrackingService : Service(), LocationListener {
  private lateinit var locationManager: LocationManager
  private lateinit var stateStore: WorkoutEngineStore
  private lateinit var locationStore: WorkoutLocationStore
  private lateinit var locationThread: HandlerThread
  private lateinit var playerStore: PhoneWorkoutPlayerStore
  private var playerExecution: PhonePlayerExecution? = null

  private var registeredProvider: String? = null
  /** State token that owned the listener registration currently in flight. */
  private var registeredActionExpectation: WorkoutActionExpectation? = null
  private var explicitStop = false
  private val livenessHandler = Handler(Looper.getMainLooper())
  private val livenessHeartbeat = object : Runnable {
    override fun run() {
      // This does not create timing evidence. It only lets status polling
      // distinguish a foreground service that is still alive from a stale
      // process-local flag; Store recovery always uses durable route/start
      // boundaries instead of this clock.
      WorkoutEngineRuntime.markForegroundServiceHeartbeat()
      if (WorkoutEngineRuntime.isServiceCreated()) {
        livenessHandler.postDelayed(this, SERVICE_HEARTBEAT_INTERVAL_MS)
      }
    }
  }
  /**
   * Serializes a final location callback with pause/stop state transitions,
   * including a bridge poll that observes a silent provider/permission loss.
   */
  private val locationLock = WorkoutEngineRuntime.locationTransitionLock

  override fun onCreate() {
    super.onCreate()
    stateStore = WorkoutEngineStore(this)
    locationStore = WorkoutLocationStore(this)
    playerStore = PhoneWorkoutPlayerStore(locationStore)
    locationManager = getSystemService(Context.LOCATION_SERVICE) as LocationManager
    locationThread = HandlerThread("neuron-workout-location").also { it.start() }
    createNotificationChannel()
    WorkoutEngineRuntime.markServiceCreated(applicationContext)
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val action = intent?.action
    when (action) {
      WorkoutEngineContract.ACTION_START -> handleStart(intent, startId)
      WorkoutEngineContract.ACTION_PAUSE -> handlePause(intent)
      WorkoutEngineContract.ACTION_RESUME -> handleResume(intent)
      WorkoutEngineContract.ACTION_STOP -> handleStop(intent)
      WorkoutEngineContract.ACTION_RECOVER -> handleRecoveryPause(intent)
      WorkoutEngineContract.ACTION_PLAYER_SKIP, WorkoutEngineContract.ACTION_PLAYER_LAP -> handlePlayerAction(intent)
      else -> {
        // A null intent can only reach us after a system restart. Do not resume
        // location tracking without a fresh user-visible action. The restart
        // time is not proof that the old recorder was active until then, so
        // preserve the prior durable boundary instead of using `now`.
        pauseForRecoveryWithoutNewTime(
          "Android restarted the recorder without a user action.",
        ).also(::emitState)
        stopSelf(startId)
      }
    }
    return START_NOT_STICKY
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onLocationChanged(location: Location) {
    val point = synchronized(locationLock) {
      val status = stateStore.status()
      if (status.persistedPhase != WorkoutEnginePhase.RECORDING || status.recoveryRequired) {
        null
      } else {
        val sessionId = status.sessionId
        if (sessionId == null) {
          null
        } else {
          // Use one conservative timestamp for both the native route payload
          // and the checkpoint. A raw future GPS clock must not reach JS and
          // inflate elapsed samples after this buffer is drained.
          val recordedAtMs = stateStore.sanitizedLocationTimestamp(location.time)
            ?: return@synchronized null
          // The route row is durable before the timing checkpoint advances. A
          // crash between these calls can only under-count a later recovery;
          // it can never manufacture active time after recorder loss.
          locationStore.append(sessionId, location, recordedAtMs).also {
            val checkpoint = stateStore.markLocationRecorded(it.timestampMs)
            checkpointPlayer(checkpoint, PhonePlayerFix(it.sequence, it.timestampMs, it.latitude, it.longitude, it.accuracyMeters))
          }
        }
      }
    } ?: return
    WorkoutEngineEventEmitter.emitLocation(point)
  }

  override fun onProviderDisabled(provider: String) {
    val expectation = registeredActionExpectation
    if (provider == registeredProvider && expectation != null) {
      transitionToRecoverablePause(
        message = "Location provider is disabled",
        expectation = expectation,
      )
    }
  }

  override fun onProviderEnabled(provider: String) {
    // Do not silently resume a workout merely because Android re-enabled a
    // provider. The paused/recovery checkpoint must be resumed by the user so
    // unavailable-provider downtime never becomes active recording.
  }

  override fun onDestroy() {
    val recoveryStatus = synchronized(locationLock) {
      stopLivenessHeartbeat()
      stopLocationUpdates()
      val status = if (!explicitStop) {
        val current = stateStore.status()
        // A normal notification Pause leaves this service eligible to stay
        // foreground. If Android later tears that paused service down, its
        // destruction time is not proof that recording continued since the
        // earlier pause boundary. Only a healthy live recorder gets a fresh
        // native stop observation here.
        val nativeInterruptionAtMs = if (
          current.persistedPhase == WorkoutEnginePhase.RECORDING && !current.recoveryRequired
        ) {
          System.currentTimeMillis()
        } else {
          null
        }
        stateStore.pauseForRecovery(
          errorMessage = "Android stopped the recorder; choose Resume or Finish.",
          nativeTransitionAtMs = nativeInterruptionAtMs,
        )
      } else {
        null
      }
      // Publish the runtime liveness change before releasing the append lock.
      // A bridge poll that waits on this lock must not dispatch a recovery
      // command which could accidentally recreate a service being destroyed.
      WorkoutEngineRuntime.markServiceStopped()
      status
    }
    if (::locationThread.isInitialized) {
      locationThread.quitSafely()
    }
    recoveryStatus?.also(::emitState)
    super.onDestroy()
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    // Swiping the UI task must not stop a user-visible workout. Android keeps a
    // legitimate foreground service alive while its ongoing notification remains.
    super.onTaskRemoved(rootIntent)
  }

  private fun handleStart(intent: Intent, startId: Int) {
    val expectation = intent.expectedWorkoutAction()
    if (expectation == null) {
      // ACTION_START is issued only after the module has durably checkpointed
      // this exact transition. A malformed or delayed Start must never mutate
      // an unrelated active checkpoint. If it created a new no-op service
      // after a terminal handoff, use this specific startId so a later real
      // Start cannot be stopped accidentally.
      stopStaleStartIfNoActiveCheckpoint(startId)
      return
    }
    val sessionId = expectation.sessionId
    // The service is admission-only for Start. In particular, do not call
    // stateStore.begin() here: a module may have begun and immediately
    // finished this session before Android eventually delivers its start
    // intent, or a newer session may now own the recorder.
    if (synchronized(locationLock) { stateStore.activeStatusForExpectedAction(expectation) } == null) {
      stopStaleStartIfNoActiveCheckpoint(startId)
      return
    }
    if (!hasLocationPermission()) {
      val stopped = failAndStop(
        message = "Location permission is required before recording",
        expectation = expectation,
        startId = startId,
      )
      if (!stopped) stopStaleStartIfNoActiveCheckpoint(startId)
      return
    }

    // Re-admit under the route-transition lock immediately before touching
    // the listener. Module.start() uses this same lock for its checkpoint, so
    // an old queued ACTION_START cannot stop or attach GPS for a newer session.
    val status = synchronized(locationLock) {
      val current = stateStore.activeStatusForExpectedAction(expectation) ?: return@synchronized null
      explicitStop = false
      stopLocationUpdates()
      current
    } ?: run {
      stopStaleStartIfNoActiveCheckpoint(startId)
      return
    }
    updateForegroundNotification(status)
    if (synchronized(locationLock) {
        stateStore.acknowledgeServiceStartIfExpectedAction(expectation)
      } == null
    ) return
    requestLocationUpdates(expectation)
    val afterStart = synchronized(locationLock) {
      stateStore.activeStatusForSession(sessionId)
    } ?: return
    // Emit the newest checkpoint in case requestLocationUpdates observed a
    // provider race and transitioned it to recovery.
    emitState(afterStart)
  }

  private fun handlePause(intent: Intent) {
    val expectation = intent.expectedWorkoutAction() ?: return
    // Re-read under the same lock as route appends. A provider-loss recovery
    // can race a delayed notification Pause; the Store also verifies that the
    // PendingIntent still names the active session before it mutates anything.
    val status = synchronized(locationLock) {
      val paused = stateStore.pauseIfExpectedAction(expectation) ?: return@synchronized null
      stopLocationUpdates()
      paused
    } ?: return
    if (!status.isActive) {
      explicitStop = true
      stopForegroundCompat()
      stopSelf()
      return
    }
    if (status.recoveryRequired) {
      // A delayed Pause after permission/provider loss must use the same
      // guarded recovery publication path, which can stop an invalid location
      // foreground service rather than trying to refresh a stale notification.
      publishRecoverableState(status)
      return
    }
    updateForegroundNotification(status)
    emitState(status)
  }

  private fun handleResume(intent: Intent) {
    val expectation = intent.expectedWorkoutAction() ?: return
    val sessionId = expectation.sessionId
    // Provider/permission readiness must be checked before stateStore.resume
    // while holding the append lock. Otherwise a delayed notification Resume
    // could erase a recovery boundary before requestLocationUpdates discovers
    // that the provider is still unavailable.
    val status = synchronized(locationLock) {
      if (stateStore.activeStatusForExpectedAction(expectation) == null) {
        return@synchronized null
      }
      val unavailableMessage = when {
        !hasLocationPermission() -> "Location permission was revoked"
        preferredProvider() == null -> "Location services are disabled"
        else -> null
      }
      val resumed = stateStore.resumeIfAllowedForExpectedAction(
        expectation = expectation,
        allowed = unavailableMessage == null,
        unavailableErrorMessage = unavailableMessage,
        // Provider/permission absence observed during a delayed Resume is a
        // discovery, not proof that recording was healthy until this
        // notification-delivery clock. Preserve the prior durable fact.
        nativeTransitionAtMs = null,
      ) ?: return@synchronized null
      if (unavailableMessage != null) {
        stopLocationUpdates()
      }
      resumed
    } ?: return
    if (!status.isActive || status.sessionId.isNullOrBlank()) {
      explicitStop = true
      stopForegroundCompat()
      stopSelf()
      return
    }
    if (status.persistedPhase != WorkoutEnginePhase.RECORDING || status.recoveryRequired) {
      publishRecoverableState(status)
      return
    }
    // The status is now a fresh native transition, so it is safe to promote
    // the foreground service and request callbacks. requestLocationUpdates
    // independently rechecks availability for changes after the locked check.
    updateForegroundNotification(status)
    if (synchronized(locationLock) {
        stateStore.acknowledgeServiceStartIfExpectedAction(status.actionExpectation())
      } == null
    ) return
    requestLocationUpdates(status.actionExpectation() ?: return)
    val afterRequest = synchronized(locationLock) {
      stateStore.activeStatusForSession(sessionId)
    } ?: return
    if (
      afterRequest.persistedPhase == WorkoutEnginePhase.RECORDING &&
      !afterRequest.recoveryRequired
    ) {
      updateForegroundNotification(afterRequest)
      emitState(afterRequest)
    }
  }

  private fun handleStop(intent: Intent) {
    val expectation = intent.expectedWorkoutAction() ?: return
    // The lock waits for any in-flight callback to write its point before
    // clearing state. After it releases, no later callback can add a point to
    // this session, so JavaScript can safely perform its final buffer drain.
    val (stoppedSessionId, status) = synchronized(locationLock) {
      val current = stateStore.activeStatusForExpectedAction(expectation) ?: return@synchronized null
      // See the comment in handlePause: always meet the foreground promotion
      // deadline when this command entered through startForegroundService().
      updateForegroundNotification(current)
      stopLocationUpdates()
      explicitStop = true
      // A notification Finish may arrive after a native pause/recovery while
      // React Native still thinks the workout is recording. That downtime was
      // already excluded at the pause boundary, so only a healthy live
      // recorder is entitled to a newly observed stop timestamp.
      val nativeStopAtMs = if (
        current.persistedPhase == WorkoutEnginePhase.RECORDING && !current.recoveryRequired
      ) {
        System.currentTimeMillis()
      } else {
        null
      }
      val stopped = stateStore.finishIfExpectedAction(
        expectation = expectation,
        nativeTransitionAtMs = nativeStopAtMs,
      ) ?: return@synchronized null
      current.sessionId to stopped
    } ?: return
    emitState(status, countSessionId = stoppedSessionId, stoppedSessionId = stoppedSessionId)
    stopForegroundCompat()
    stopSelf()
  }

  private fun requestLocationUpdates(expectation: WorkoutActionExpectation) {
    val status = synchronized(locationLock) {
      stateStore.activeStatusForExpectedAction(expectation)
    } ?: return
    if (status.persistedPhase != WorkoutEnginePhase.RECORDING || status.recoveryRequired) return
    if (!hasLocationPermission()) {
      transitionToRecoverablePause(
        message = "Location permission was revoked",
        expectation = expectation,
      )
      return
    }
    val provider = preferredProvider()
    if (provider == null) {
      transitionToRecoverablePause(
        message = "Location services are disabled",
        expectation = expectation,
      )
      return
    }

    try {
      val attached = synchronized(locationLock) {
        val current = stateStore.activeStatusForExpectedAction(expectation)
          ?: return@synchronized false
        if (
          current.persistedPhase != WorkoutEnginePhase.RECORDING ||
          current.recoveryRequired
        ) {
          return@synchronized false
        }
        locationManager.requestLocationUpdates(
          provider,
          current.intervalMs,
          current.minDistanceMeters,
          this,
          locationThread.looper,
        )
        registeredProvider = provider
        registeredActionExpectation = expectation
        stateStore.markError(null)
        true
      }
      if (!attached) return
    } catch (securityException: SecurityException) {
      transitionToRecoverablePause(
        message = "Android denied location access",
        expectation = expectation,
      )
    } catch (illegalArgumentException: IllegalArgumentException) {
      transitionToRecoverablePause(
        message = "The selected location provider is unavailable",
        expectation = expectation,
      )
    }
  }

  private fun stopLocationUpdates() {
    try {
      locationManager.removeUpdates(this)
    } catch (_: SecurityException) {
      // Permission can disappear while the service is being torn down.
    }
    registeredProvider = null
    registeredActionExpectation = null
  }

  private fun preferredProvider(): String? = when {
    locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER) -> LocationManager.GPS_PROVIDER
    locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER) -> LocationManager.NETWORK_PROVIDER
    else -> null
  }

  private fun hasLocationPermission(): Boolean =
    checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
      checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

  private fun failAndStop(
    message: String,
    expectation: WorkoutActionExpectation,
    startId: Int,
  ): Boolean {
    // Preserve the session checkpoint for an explicit user decision rather
    // than reporting a phantom active recorder after a permission race. This
    // can be reached by a delayed Start while an old listener is still alive,
    // so stop updates and commit its native-observed boundary under the same
    // lock as route appends. The conditional Store write means a newer session
    // cannot be paused if this Start became stale while Android delivered it.
    val status = synchronized(locationLock) {
      val recovered = stateStore.pauseForRecoveryIfExpectedAction(
        expectation = expectation,
        errorMessage = message,
        nativeTransitionAtMs = System.currentTimeMillis(),
      ) ?: return@synchronized null
      stopLocationUpdates()
      recovered
    } ?: return false
    emitState(status)
    explicitStop = true
    stopForegroundCompat()
    stopSelf(startId)
    return true
  }

  /**
   * A delayed START can instantiate the service after its checkpoint has
   * become terminal. Stop only that start request; if a newer Start is queued,
   * Android keeps the service for its higher start ID. A different active
   * session is deliberately left untouched.
   */
  private fun stopStaleStartIfNoActiveCheckpoint(startId: Int) {
    val noActiveCheckpoint = synchronized(locationLock) {
      !stateStore.status().isActive
    }
    if (noActiveCheckpoint) stopSelf(startId)
  }

  /**
   * Used only when native cannot know when the prior recorder actually died.
   * It still takes [locationLock] so a malformed/null command cannot race a
   * live callback into appending beyond the conservative existing boundary.
   */
  private fun pauseForRecoveryWithoutNewTime(message: String): WorkoutEngineStatus =
    synchronized(locationLock) {
      stopLocationUpdates()
      stateStore.pauseForRecovery(errorMessage = message)
    }

  /**
   * Location callbacks and service commands can race. Hold the same lock used
   * by onLocationChanged so the stored transition boundary is after every
   * point that can still reach the native buffer, then publish an explicitly
   * non-recording recoverable state.
   */
  private fun transitionToRecoverablePause(
    message: String,
    expectation: WorkoutActionExpectation,
  ) {
    val status = synchronized(locationLock) {
      val recovered = stateStore.pauseForRecoveryIfExpectedAction(
        expectation = expectation,
        errorMessage = message,
        nativeTransitionAtMs = System.currentTimeMillis(),
      ) ?: return@synchronized null
      stopLocationUpdates()
      recovered
    } ?: return
    publishRecoverableState(status)
  }

  /**
   * A delayed bridge poll has already persisted a recovery boundary while
   * holding [locationLock]. This service-owned command only tears down the
   * listener/foreground state under that same lock; it never resumes or
   * clears the recovery checkpoint, and it never introduces a later `now`.
   */
  private fun handleRecoveryPause(intent: Intent) {
    val expectation = intent.expectedWorkoutAction() ?: return
    val status = synchronized(locationLock) {
      val recovered = stateStore.pauseForRecoveryIfExpectedAction(expectation)
        ?: return@synchronized null
      stopLocationUpdates()
      recovered
    } ?: return
    if (!status.isActive) {
      explicitStop = true
      stopForegroundCompat()
      stopSelf()
      return
    }
    publishRecoverableState(status)
  }

  private fun publishRecoverableState(
    status: WorkoutEngineStatus,
    expectedAction: WorkoutActionExpectation? = status.actionExpectation(),
  ) {
    // A recovery publication can itself stop the foreground service when
    // permission has gone away. Re-admit it so an old PAUSE/RESUME/RECOVER
    // command cannot tear down a newer workout after its Store mutation was
    // correctly rejected.
    if (
      expectedAction != null &&
      synchronized(locationLock) { stateStore.activeStatusForExpectedAction(expectedAction) } == null
    ) {
      return
    }
    emitState(status)
    if (!hasLocationPermission()) {
      // A location-type foreground service cannot honestly continue after a
      // permission revoke. The durable recovery state was written first, so a
      // later visible Resume can create a fresh user-initiated service.
      if (
        expectedAction != null &&
        synchronized(locationLock) { stateStore.activeStatusForExpectedAction(expectedAction) } == null
      ) {
        return
      }
      explicitStop = true
      stopForegroundCompat()
      stopSelf()
      return
    }
    try {
      if (
        expectedAction != null &&
        synchronized(locationLock) { stateStore.activeStatusForExpectedAction(expectedAction) } == null
      ) {
        return
      }
      updateForegroundNotification(status)
    } catch (_: SecurityException) {
      // The permission can disappear between the check and foreground update.
      // Preserve the recovery checkpoint and stop rather than leaving a stale
      // notification that claims GPS recording continues.
      explicitStop = true
      stopForegroundCompat()
      stopSelf()
    }
  }

  private fun emitState(
    status: WorkoutEngineStatus,
    countSessionId: String? = status.sessionId,
    stoppedSessionId: String? = null,
  ) {
    synchronized(locationLock) { checkpointPlayer(stateStore.status()) }
    val count = countSessionId?.let(locationStore::count) ?: 0
    WorkoutEngineEventEmitter.emitState(status, count, stoppedSessionId)
  }

  /** Called under the recorder lock. Player write failures never stop or erase the GPS recorder. */
  private fun checkpointPlayer(status: WorkoutEngineStatus, fix: PhonePlayerFix? = null) {
    val sessionId = status.sessionId ?: status.stoppedSessionId ?: return
    try {
      // A late terminal callback must never resurrect an execution explicitly
      // deleted by Clear history. Terminal reads bypass the live-session cache.
      val previous = (if (status.sessionId == null) playerStore.load(sessionId)
        else playerExecution?.takeIf { it.sessionId == sessionId } ?: playerStore.load(sessionId)) ?: return
      val next = PhoneWorkoutPlayer.checkpoint(previous, status, fix)
      if (next != previous) {
        playerStore.save(next)
        playerExecution = next
        if (next.events.size > previous.events.size) playerCue()
      } else playerExecution = previous
    } catch (_: RuntimeException) {
      stateStore.markError("Workout outline checkpoint could not be saved. GPS recording is retained; reopen its detail to retry reading.")
    }
  }

  private fun handlePlayerAction(intent: Intent) {
    val expectation = intent.expectedWorkoutAction() ?: return
    synchronized(locationLock) {
      val status = stateStore.activeStatusForExpectedAction(expectation) ?: return
      if (status.persistedPhase != WorkoutEnginePhase.RECORDING || status.recoveryRequired) return
      updateForegroundNotification(status)
      checkpointPlayer(status)
      try {
        val previous = playerExecution?.takeIf { it.sessionId == status.sessionId } ?: return
        if (intent.getIntExtra("playerStageIndex", -1) != previous.stageIndex ||
          intent.getIntExtra("playerLapCount", -1) != previous.laps.size) return
        val next = if (intent.action == WorkoutEngineContract.ACTION_PLAYER_SKIP)
          PhoneWorkoutPlayer.skip(previous) else PhoneWorkoutPlayer.lap(previous)
        if (next != previous) {
          playerStore.save(next)
          playerExecution = next
          if (next.events.size > previous.events.size) playerCue()
        }
      } catch (_: RuntimeException) {
        stateStore.markError("Could not save the stage or lap. Recording is retained; try again.")
      }
      emitState(stateStore.status())
    }
  }

  private fun playerCue() {
    // Best effort only, after durable transition. No wake lock or replay queue.
    try {
      val vibrator = getSystemService(android.os.Vibrator::class.java)
      if (vibrator.hasVibrator()) {
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.O) {
          vibrator.vibrate(android.os.VibrationEffect.createOneShot(120, android.os.VibrationEffect.DEFAULT_AMPLITUDE))
        } else {
          @Suppress("DEPRECATION")
          vibrator.vibrate(120L)
        }
      }
    } catch (_: RuntimeException) { /* Sensor recording remains independent of haptic support. */ }
  }

  private fun createNotificationChannel() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = getSystemService(NotificationManager::class.java)
    val channel = NotificationChannel(
      WorkoutEngineContract.NOTIFICATION_CHANNEL_ID,
      getString(R.string.neuron_workout_channel_name),
      NotificationManager.IMPORTANCE_LOW,
    ).apply {
      description = getString(R.string.neuron_workout_channel_description)
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun updateForegroundNotification(status: WorkoutEngineStatus) {
    val notification = buildNotification(status)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      startForeground(
        WorkoutEngineContract.NOTIFICATION_ID,
        notification,
        ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION,
      )
    } else {
      startForeground(WorkoutEngineContract.NOTIFICATION_ID, notification)
    }
    // `startForeground` returning is Android's actual foreground-admission
    // boundary. The pending start checkpoint is acknowledged by the command
    // handler immediately after this method returns.
    WorkoutEngineRuntime.markForegroundServiceRunning()
    startLivenessHeartbeat()
  }

  private fun startLivenessHeartbeat() {
    livenessHandler.removeCallbacks(livenessHeartbeat)
    livenessHandler.postDelayed(livenessHeartbeat, SERVICE_HEARTBEAT_INTERVAL_MS)
  }

  private fun stopLivenessHeartbeat() {
    livenessHandler.removeCallbacks(livenessHeartbeat)
  }

  private fun stopForegroundCompat() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
      stopForeground(STOP_FOREGROUND_REMOVE)
    } else {
      @Suppress("DEPRECATION")
      stopForeground(true)
    }
  }

  private fun buildNotification(status: WorkoutEngineStatus): Notification {
    val contentIntent = PendingIntent.getActivity(
      this,
      0,
      Intent(this, MainActivity::class.java).apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
    val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      Notification.Builder(this, WorkoutEngineContract.NOTIFICATION_CHANNEL_ID)
    } else {
      Notification.Builder(this)
    }
      .setSmallIcon(R.drawable.ic_stat_neuron_workout)
      .setContentTitle(getString(R.string.neuron_workout_notification_title))
      .setContentText(notificationText(status))
      .setContentIntent(contentIntent)
      .setCategory(Notification.CATEGORY_SERVICE)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setShowWhen(false)

    if (status.persistedPhase == WorkoutEnginePhase.RECORDING) {
      builder.addAction(
        Notification.Action.Builder(
          null,
          getString(R.string.neuron_workout_action_pause),
          actionPendingIntent(WorkoutEngineContract.ACTION_PAUSE, status),
        ).build(),
      )
    } else if (status.persistedPhase == WorkoutEnginePhase.PAUSED) {
      builder.addAction(
        Notification.Action.Builder(
          null,
          getString(R.string.neuron_workout_action_resume),
          actionPendingIntent(WorkoutEngineContract.ACTION_RESUME, status),
        ).build(),
      )
    }

    if (status.isActive) {
      builder.addAction(
        Notification.Action.Builder(
          null,
          getString(R.string.neuron_workout_action_stop),
          actionPendingIntent(WorkoutEngineContract.ACTION_STOP, status),
        ).build(),
      )
    }
    return builder.build()
  }

  private fun actionPendingIntent(action: String, status: WorkoutEngineStatus): PendingIntent {
    val expectation = status.actionExpectation() ?: return PendingIntent.getBroadcast(
      this,
      0,
      Intent(this, WorkoutActionReceiver::class.java),
      PendingIntent.FLAG_IMMUTABLE,
    )
    val requestCode = when (action) {
      WorkoutEngineContract.ACTION_PAUSE -> 1
      WorkoutEngineContract.ACTION_RESUME -> 2
      WorkoutEngineContract.ACTION_STOP -> 3
      else -> 0
    }
    return PendingIntent.getBroadcast(
      this,
      requestCode,
      Intent(this, WorkoutActionReceiver::class.java).apply {
        this.action = action
        // Make the generation part of PendingIntent identity as well as
        // extras. FLAG_UPDATE_CURRENT can otherwise retarget an old visible
        // action token to a newer state before Android delivers it.
        data = Uri.Builder()
          .scheme("neuron")
          .authority("workout-action")
          .appendPath(action)
          .appendPath(expectation.transitionGeneration.toString())
          .appendPath(expectation.persistedPhase.wireValue)
          .appendPath(expectation.sessionId)
          .build()
        putExpectedWorkoutAction(expectation)
      },
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
  }

  private fun notificationText(status: WorkoutEngineStatus): String = when {
    status.lastError != null -> getString(R.string.neuron_workout_notification_waiting_for_location)
    status.persistedPhase == WorkoutEnginePhase.PAUSED ->
      getString(R.string.neuron_workout_notification_paused)
    else -> getString(R.string.neuron_workout_notification_recording)
  }

  private companion object {
    const val SERVICE_HEARTBEAT_INTERVAL_MS = 5_000L
  }
}
