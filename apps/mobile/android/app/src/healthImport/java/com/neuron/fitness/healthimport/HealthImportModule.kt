package com.neuron.fitness.healthimport

import android.app.Activity
import android.content.Intent
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.BaseActivityEventListener
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * Read-only React Native gateway for the experimental healthImport package.
 *
 * It intentionally exposes no insert, update, delete, sync, persistence, or
 * analytics method. There is also no UI caller yet: every method exists only
 * to make the future explicit-consent/import implementation testable in small
 * stages without exposing Health Connect to the standalone product.
 */
class HealthImportModule(
  private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {
  private val gateway = HealthImportGateway(reactContext)
  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
  private val permissionLock = Any()
  private var pendingPermissionPromise: Promise? = null

  private val activityEventListener = object : BaseActivityEventListener() {
    override fun onActivityResult(
      activity: Activity,
      requestCode: Int,
      resultCode: Int,
      data: Intent?,
    ) {
      if (requestCode != HealthImportContract.REQUEST_PERMISSION) return

      val promise = synchronized(permissionLock) {
        pendingPermissionPromise.also { pendingPermissionPromise = null }
      } ?: return

      val granted = data?.getStringArrayListExtra(
        HealthImportContract.EXTRA_GRANTED_PERMISSIONS,
      )?.toSet().orEmpty()
      val availability = data?.getStringExtra(HealthImportContract.EXTRA_AVAILABILITY)
        ?: HealthImportAvailability.UNAVAILABLE.wireValue
      val result = Arguments.createMap().apply {
        putString("availability", availability)
        putBoolean(
          "exerciseReadGranted",
          resultCode == Activity.RESULT_OK && granted.containsAll(HealthImportContract.exerciseReadPermissions),
        )
      }
      resolve(promise, result)
    }
  }

  init {
    reactContext.addActivityEventListener(activityEventListener)
  }

  override fun getName(): String = HealthImportContract.MODULE_NAME

  override fun invalidate() {
    reactContext.removeActivityEventListener(activityEventListener)
    scope.cancel()
    val pending = synchronized(permissionLock) {
      pendingPermissionPromise.also { pendingPermissionPromise = null }
    }
    pending?.let {
      reject(it, "E_HEALTH_IMPORT_MODULE_INVALIDATED", "Health Connect permission request was interrupted.", null)
    }
    super.invalidate()
  }

  /** Returns provider availability and the current grant without reading any records. */
  @ReactMethod
  fun getStatus(promise: Promise) {
    scope.launch {
      try {
        resolve(promise, statusMap(gateway.status()))
      } catch (error: Throwable) {
        rejectGatewayError(promise, error)
      }
    }
  }

  /**
   * Opens Health Connect's system consent screen. JavaScript must call this
   * only from an obvious, visible user choice; no current Neuron screen calls
   * it automatically.
   */
  @ReactMethod
  fun requestExerciseReadPermission(promise: Promise) {
    val availability = gateway.availability()
    if (availability != HealthImportAvailability.AVAILABLE) {
      reject(
        promise,
        if (availability == HealthImportAvailability.PROVIDER_UPDATE_REQUIRED) {
          HealthImportGateway.ERROR_PROVIDER_UPDATE_REQUIRED
        } else {
          HealthImportGateway.ERROR_UNAVAILABLE
        },
        "Health Connect is not ready for an exercise-session permission request.",
        null,
      )
      return
    }

    synchronized(permissionLock) {
      if (pendingPermissionPromise != null) {
        reject(
          promise,
          "E_HEALTH_IMPORT_PERMISSION_REQUEST_ACTIVE",
          "A Health Connect permission request is already open.",
          null,
        )
        return
      }
      pendingPermissionPromise = promise
    }

    reactContext.runOnUiQueueThread {
      val activity = reactContext.currentActivity
      if (activity == null || activity.isFinishing) {
        val pending = synchronized(permissionLock) {
          pendingPermissionPromise.also { pendingPermissionPromise = null }
        }
        pending?.let {
          reject(
            it,
            "E_HEALTH_IMPORT_FOREGROUND_REQUIRED",
            "Request Health Connect access while Neuron is visible.",
            null,
          )
        }
        return@runOnUiQueueThread
      }

      try {
        activity.startActivityForResult(
          Intent(activity, HealthImportPermissionActivity::class.java),
          HealthImportContract.REQUEST_PERMISSION,
        )
      } catch (error: RuntimeException) {
        val pending = synchronized(permissionLock) {
          pendingPermissionPromise.also { pendingPermissionPromise = null }
        }
        pending?.let { rejectGatewayError(it, error) }
      }
    }
  }

  /**
   * Reads a single bounded page of recent provider metadata without writing it
   * anywhere. This is deliberately a preview API, not an import operation.
   */
  @ReactMethod
  fun readRecentExerciseSessionPreviews(limit: Double, promise: Promise) {
    val activity = reactContext.currentActivity
    if (activity == null || activity.isFinishing) {
      reject(
        promise,
        "E_HEALTH_IMPORT_FOREGROUND_REQUIRED",
        "Inspect Health Connect exercise sessions while Neuron is visible.",
        null,
      )
      return
    }

    scope.launch {
      try {
        val previewPage = gateway.readRecentExerciseSessionPreviews(limit)
        val previews = Arguments.createArray()
        previewPage.previews.forEach { preview -> previews.pushMap(previewMap(preview)) }
        resolve(
          promise,
          Arguments.createMap().apply {
            putArray("sessions", previews)
            putBoolean("hasMore", previewPage.hasMore)
          },
        )
      } catch (error: Throwable) {
        rejectGatewayError(promise, error)
      }
    }
  }

  private fun statusMap(status: HealthImportStatus) = Arguments.createMap().apply {
    putString("availability", status.availability.wireValue)
    putBoolean("exerciseReadGranted", status.exerciseReadGranted)
    putBoolean("previewOnly", true)
  }

  private fun previewMap(preview: HealthImportExerciseSessionPreview) = Arguments.createMap().apply {
    putString("recordId", preview.recordId)
    putString("dataOriginPackage", preview.dataOriginPackage)
    putString("clientRecordId", preview.clientRecordId)
    // JavaScript cannot faithfully represent all signed 64-bit integers.
    // Preserve this provider metadata exactly for any future ledger design.
    putString("clientRecordVersion", preview.clientRecordVersion.toString())
    putString("lastModifiedAt", preview.lastModifiedAt.toString())
    putString("startedAt", preview.startedAt.toString())
    putString("endedAt", preview.endedAt.toString())
    putInt("exerciseType", preview.exerciseType)
  }

  private fun rejectGatewayError(promise: Promise, error: Throwable) {
    when (error) {
      is HealthImportException -> reject(promise, error.code, error.message, error)
      is SecurityException -> reject(
        promise,
        HealthImportGateway.ERROR_PERMISSION_REQUIRED,
        "Health Connect denied exercise-session access.",
        error,
      )
      else -> reject(
        promise,
        "E_HEALTH_IMPORT_OPERATION",
        "Health Connect could not complete the requested preview operation.",
        error,
      )
    }
  }

  private fun resolve(promise: Promise, value: Any?) {
    reactContext.runOnJSQueueThread { promise.resolve(value) }
  }

  private fun reject(promise: Promise, code: String, message: String, error: Throwable?) {
    reactContext.runOnJSQueueThread { promise.reject(code, message, error) }
  }
}
