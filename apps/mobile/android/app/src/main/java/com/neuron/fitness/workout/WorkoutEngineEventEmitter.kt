package com.neuron.fitness.workout

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.WritableMap
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.lang.ref.WeakReference

/**
 * Best-effort event bridge. Every location is written to native SQLite before
 * this emitter runs, so losing an event while React Native is unavailable does
 * not lose the route. JS can recover points through readBufferedLocations.
 */
object WorkoutEngineEventEmitter {
  @Volatile
  private var reactContextReference: WeakReference<ReactApplicationContext>? = null

  fun attach(reactContext: ReactApplicationContext) {
    reactContextReference = WeakReference(reactContext)
  }

  fun detach(reactContext: ReactApplicationContext) {
    if (reactContextReference?.get() === reactContext) {
      reactContextReference = null
    }
  }

  fun emitState(
    status: WorkoutEngineStatus,
    bufferedLocationCount: Int = 0,
    stoppedSessionId: String? = null,
  ) {
    emit(
      WorkoutEngineContract.EVENT_STATE_CHANGED,
      statusMap(status, bufferedLocationCount).apply {
        // statusMap carries the persisted terminal handoff across a bridge
        // reload; an explicit service-stop argument only reinforces it.
        putNullableString("stoppedSessionId", stoppedSessionId ?: status.stoppedSessionId)
        putBoolean("serviceRunning", WorkoutEngineRuntime.isServiceRunning())
      },
    )
  }

  fun emitLocation(point: WorkoutLocationPoint) {
    emit(WorkoutEngineContract.EVENT_LOCATION, locationMap(point))
  }

  fun statusMap(status: WorkoutEngineStatus, bufferedLocationCount: Int = 0): WritableMap =
    status.toWritableMap(bufferedLocationCount)

  fun locationMap(point: WorkoutLocationPoint): WritableMap = point.toWritableMap()

  private fun emit(eventName: String, payload: WritableMap) {
    val reactContext = reactContextReference?.get() ?: return
    if (!reactContext.hasActiveReactInstance()) return
    try {
      reactContext
        .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
        .emit(eventName, payload)
    } catch (_: RuntimeException) {
      // React may be reloading while an Android location callback arrives.
      // The point remains in the native durable buffer for a later drain.
    }
  }

  fun WorkoutEngineStatus.toWritableMap(bufferedLocationCount: Int = 0): WritableMap =
    Arguments.createMap().apply {
      putNullableString("sessionId", sessionId)
      putString("phase", phase.wireValue)
      putString("persistedPhase", persistedPhase.wireValue)
      putNullableLong("startedAtMs", startedAtMs)
      putNullableLong("updatedAtMs", updatedAtMs)
      putNullableLong("lastRecordedAtMs", lastRecordedAtMs)
      putNullableLong("transitionAtMs", transitionAtMs)
      putNullableLong("transitionGeneration", transitionGeneration)
      putNullableLong("awaitingServiceStartAtMs", awaitingServiceStartAtMs)
      // Native pause accounting is cumulative and durable. JS treats it as a
      // monotonic ledger so it can repair a Pause -> Resume cycle that happened
      // while the React bridge was unavailable.
      putNullableLong("accumulatedPausedMs", accumulatedPausedMs)
      putNullableLong("pauseStartedAtMs", pauseStartedAtMs)
      putNullableLong("activeUntilMs", activeUntilMs)
      putDouble("intervalMs", intervalMs.toDouble())
      putDouble("minDistanceMeters", minDistanceMeters.toDouble())
      putBoolean("isActive", isActive)
      putBoolean("recoveryRequired", recoveryRequired)
      putNullableString("lastError", lastError)
      putNullableString("stoppedSessionId", stoppedSessionId)
      putNullableLong("stoppedAtMs", stoppedAtMs)
      putNullableLong("stoppedAccumulatedPausedMs", stoppedAccumulatedPausedMs)
      putDouble("bufferedLocationCount", bufferedLocationCount.toDouble())
    }

  fun WorkoutLocationPoint.toWritableMap(): WritableMap = Arguments.createMap().apply {
    putString("sessionId", sessionId)
    putDouble("sequence", sequence.toDouble())
    putDouble("timestampMs", timestampMs.toDouble())
    putDouble("latitude", latitude)
    putDouble("longitude", longitude)
    putNullableDouble("accuracyMeters", accuracyMeters)
    putNullableDouble("altitudeMeters", altitudeMeters)
    putNullableDouble("speedMps", speedMps)
    putNullableDouble("bearingDegrees", bearingDegrees)
    putNullableString("provider", provider)
  }

  private fun WritableMap.putNullableString(key: String, value: String?) {
    if (value == null) putNull(key) else putString(key, value)
  }

  private fun WritableMap.putNullableLong(key: String, value: Long?) {
    if (value == null) putNull(key) else putDouble(key, value.toDouble())
  }

  private fun WritableMap.putNullableDouble(key: String, value: Double?) {
    if (value == null) putNull(key) else putDouble(key, value)
  }
}
