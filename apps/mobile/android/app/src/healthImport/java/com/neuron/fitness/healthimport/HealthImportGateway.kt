package com.neuron.fitness.healthimport

import android.content.Context
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import java.time.Instant

enum class HealthImportAvailability(val wireValue: String) {
  AVAILABLE("available"),
  PROVIDER_UPDATE_REQUIRED("provider_update_required"),
  UNAVAILABLE("unavailable");

  companion object {
    fun fromSdkStatus(status: Int): HealthImportAvailability = when (status) {
      HealthConnectClient.SDK_AVAILABLE -> AVAILABLE
      HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> PROVIDER_UPDATE_REQUIRED
      else -> UNAVAILABLE
    }
  }
}

data class HealthImportStatus(
  val availability: HealthImportAvailability,
  val exerciseReadGranted: Boolean,
)

/**
 * A transient projection of a provider-owned session. It is not a Neuron
 * workout and must never be shown as imported/synced until a future local
 * ledger implements source lineage, deduplication, deletion, and consent UI.
 */
data class HealthImportExerciseSessionPreview(
  val recordId: String,
  val dataOriginPackage: String,
  val clientRecordId: String?,
  val clientRecordVersion: Long,
  val lastModifiedAt: Instant,
  val startedAt: Instant,
  val endedAt: Instant,
  val exerciseType: Int,
)

/**
 * A deliberately incomplete page. `hasMore` prevents a future UI from
 * presenting this bounded safety preview as an exhaustive import result.
 */
data class HealthImportExerciseSessionPreviewPage(
  val previews: List<HealthImportExerciseSessionPreview>,
  val hasMore: Boolean,
)

class HealthImportException(
  val code: String,
  override val message: String,
) : IllegalStateException(message)

/**
 * Health Connect operations behind the healthImport-only flavor.
 *
 * No method writes to Health Connect, SQLite, shared preferences, or a server.
 * The caller receives at most one bounded page of recent exercise-session
 * metadata while the app is in the foreground.
 */
class HealthImportGateway(
  private val context: Context,
  private val now: () -> Instant = { Instant.now() },
) {
  fun availability(): HealthImportAvailability = HealthImportAvailability.fromSdkStatus(
    HealthConnectClient.getSdkStatus(context),
  )

  suspend fun status(): HealthImportStatus {
    val availability = availability()
    if (availability != HealthImportAvailability.AVAILABLE) {
      return HealthImportStatus(availability, exerciseReadGranted = false)
    }

    val grants = client().permissionController.getGrantedPermissions()
    return HealthImportStatus(
      availability = availability,
      exerciseReadGranted = grants.containsAll(HealthImportContract.exerciseReadPermissions),
    )
  }

  suspend fun readRecentExerciseSessionPreviews(
    requestedLimit: Double?,
  ): HealthImportExerciseSessionPreviewPage {
    requireExerciseReadPermission()

    val end = now()
    val response = client().readRecords(
      ReadRecordsRequest(
        recordType = ExerciseSessionRecord::class,
        timeRangeFilter = TimeRangeFilter.between(
          HealthImportPreviewPolicy.recentWindowStart(end),
          end,
        ),
        ascendingOrder = false,
        pageSize = HealthImportPreviewPolicy.boundedPreviewLimit(requestedLimit),
      ),
    )

    return HealthImportExerciseSessionPreviewPage(
      previews = response.records.map { record ->
        HealthImportExerciseSessionPreview(
          recordId = record.metadata.id,
          dataOriginPackage = record.metadata.dataOrigin.packageName,
          clientRecordId = record.metadata.clientRecordId,
          clientRecordVersion = record.metadata.clientRecordVersion,
          lastModifiedAt = record.metadata.lastModifiedTime,
          startedAt = record.startTime,
          endedAt = record.endTime,
          exerciseType = record.exerciseType,
        )
      },
      hasMore = response.pageToken != null,
    )
  }

  private suspend fun requireExerciseReadPermission() {
    val client = client()
    val grants = client.permissionController.getGrantedPermissions()
    if (!grants.containsAll(HealthImportContract.exerciseReadPermissions)) {
      throw HealthImportException(
        ERROR_PERMISSION_REQUIRED,
        "Exercise-session access has not been granted in Health Connect.",
      )
    }
  }

  private fun client(): HealthConnectClient {
    when (availability()) {
      HealthImportAvailability.AVAILABLE -> Unit
      HealthImportAvailability.PROVIDER_UPDATE_REQUIRED -> throw HealthImportException(
        ERROR_PROVIDER_UPDATE_REQUIRED,
        "Health Connect needs to be installed or updated before Neuron can inspect exercise sessions.",
      )
      HealthImportAvailability.UNAVAILABLE -> throw HealthImportException(
        ERROR_UNAVAILABLE,
        "Health Connect is not available on this device.",
      )
    }
    return HealthConnectClient.getOrCreate(context)
  }

  companion object {
    const val ERROR_PERMISSION_REQUIRED = "E_HEALTH_IMPORT_PERMISSION_REQUIRED"
    const val ERROR_PROVIDER_UPDATE_REQUIRED = "E_HEALTH_IMPORT_PROVIDER_UPDATE_REQUIRED"
    const val ERROR_UNAVAILABLE = "E_HEALTH_IMPORT_UNAVAILABLE"
  }
}
