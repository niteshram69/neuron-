package com.neuron.fitness.workout

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.content.Context
import android.os.Bundle
import android.os.SystemClock
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap

/**
 * Process-local state only. Durable truth lives in [WorkoutEngineStore].
 *
 * This lets the bridge distinguish an actively running service from an old
 * persisted session after Android has killed the application process.
 */
object WorkoutEngineRuntime {
  /**
   * The recorder's route append and every recovery checkpoint share this
   * process-local lock. A bridge status poll can therefore close recording at
   * the last durable native fact without allowing a concurrent location
   * callback to append a point after that boundary.
   *
   * Durable truth remains in [WorkoutEngineStore]; this lock only orders work
   * while this app process is alive.
   */
  internal val locationTransitionLock = Any()

  @Volatile
  private var serviceCreated = false

  @Volatile
  private var foregroundServiceRunning = false

  /**
   * A process-local heartbeat catches the rare case where Android tears down a
   * service without reaching onDestroy while the host process remains alive.
   * It is only liveness evidence; all timing recovery still comes from the
   * durable Store boundary, never this monotonic clock.
   */
  @Volatile
  private var lastForegroundHeartbeatElapsedMs = 0L

  @Volatile
  private var foregroundAdmittedElapsedMs = 0L

  @Volatile
  private var applicationContext: Context? = null

  fun markServiceCreated(context: Context) {
    applicationContext = context.applicationContext
    serviceCreated = true
  }

  /** Call only after startForeground returns successfully. */
  fun markForegroundServiceRunning() {
    serviceCreated = true
    foregroundServiceRunning = true
    val admittedAtMs = SystemClock.elapsedRealtime()
    foregroundAdmittedElapsedMs = admittedAtMs
    lastForegroundHeartbeatElapsedMs = admittedAtMs
  }

  fun markForegroundServiceHeartbeat() {
    if (foregroundServiceRunning) {
      lastForegroundHeartbeatElapsedMs = SystemClock.elapsedRealtime()
    }
  }

  fun markServiceStopped() {
    serviceCreated = false
    foregroundServiceRunning = false
    lastForegroundHeartbeatElapsedMs = 0L
    foregroundAdmittedElapsedMs = 0L
  }

  fun isServiceCreated(): Boolean = serviceCreated

  fun isServiceRunning(): Boolean {
    if (!foregroundServiceRunning) return false
    val lastHeartbeat = lastForegroundHeartbeatElapsedMs
    if (lastHeartbeat <= 0L) return false
    val elapsedSinceHeartbeat = SystemClock.elapsedRealtime() - lastHeartbeat
    if (elapsedSinceHeartbeat !in 0..SERVICE_LIVENESS_WINDOW_MS) return false
    // Service registration can lag the synchronous startForeground return by a
    // scheduling turn. Its own heartbeat is enough during this short native
    // admission window; subsequent polls also require the OS service record.
    val elapsedSinceAdmission = SystemClock.elapsedRealtime() - foregroundAdmittedElapsedMs
    if (elapsedSinceAdmission in 0..SERVICE_REGISTRATION_GRACE_MS) return true
    return serviceStillRegistered()
  }

  /**
   * The app may remain alive even if Android removes this Service without an
   * onDestroy callback. On Android O+ the running-services API still exposes
   * this app's own process, so use it as a second native liveness witness.
   * If an OEM rejects that diagnostic query, retain the bounded heartbeat
   * result rather than falsely stopping a known foreground service.
   */
  private fun serviceStillRegistered(): Boolean {
    val context = applicationContext ?: return false
    return try {
      val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
        ?: return false
      manager.getRunningServices(Int.MAX_VALUE).any { runningService ->
        runningService.service.packageName == context.packageName &&
          runningService.service.className == WorkoutTrackingService::class.java.name
      }
    } catch (_: SecurityException) {
      true
    } catch (_: RuntimeException) {
      true
    }
  }

  private const val SERVICE_LIVENESS_WINDOW_MS = 30_000L
  private const val SERVICE_REGISTRATION_GRACE_MS = 5_000L
}

/**
 * Android 14+ requires a location foreground service to start from a
 * user-visible app unless the app has the separate background-location grant.
 * The module uses this tracker to reject unsafe/background start attempts.
 */
object WorkoutEngineActivityTracker : Application.ActivityLifecycleCallbacks {
  private val resumedActivities =
    Collections.newSetFromMap(ConcurrentHashMap<Activity, Boolean>())

  fun hasVisibleActivity(): Boolean = resumedActivities.isNotEmpty()

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) = Unit

  override fun onActivityStarted(activity: Activity) = Unit

  override fun onActivityResumed(activity: Activity) {
    resumedActivities.add(activity)
  }

  override fun onActivityPaused(activity: Activity) {
    resumedActivities.remove(activity)
  }

  override fun onActivityStopped(activity: Activity) = Unit

  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) = Unit

  override fun onActivityDestroyed(activity: Activity) {
    resumedActivities.remove(activity)
  }
}
