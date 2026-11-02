package com.neuron.fitness.healthimport

import androidx.health.connect.client.HealthConnectClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class HealthImportPreviewPolicyTest {
  @Test
  fun `preview limit defaults invalid values and clamps valid values`() {
    assertEquals(HealthImportPreviewPolicy.DEFAULT_PREVIEW_LIMIT, HealthImportPreviewPolicy.boundedPreviewLimit(null))
    assertEquals(HealthImportPreviewPolicy.DEFAULT_PREVIEW_LIMIT, HealthImportPreviewPolicy.boundedPreviewLimit(Double.NaN))
    assertEquals(HealthImportPreviewPolicy.DEFAULT_PREVIEW_LIMIT, HealthImportPreviewPolicy.boundedPreviewLimit(Double.POSITIVE_INFINITY))
    assertEquals(1, HealthImportPreviewPolicy.boundedPreviewLimit(-12.0))
    assertEquals(1, HealthImportPreviewPolicy.boundedPreviewLimit(0.4))
    assertEquals(42, HealthImportPreviewPolicy.boundedPreviewLimit(42.9))
    assertEquals(HealthImportPreviewPolicy.MAX_PREVIEW_LIMIT, HealthImportPreviewPolicy.boundedPreviewLimit(2_000.0))
  }

  @Test
  fun `preview window stays limited to exactly thirty days`() {
    val end = Instant.parse("2026-10-12T10:15:30Z")

    assertEquals(
      Instant.parse("2026-09-12T10:15:30Z"),
      HealthImportPreviewPolicy.recentWindowStart(end),
    )
  }

  @Test
  fun `availability statuses are exposed without guessing`() {
    assertEquals(
      HealthImportAvailability.AVAILABLE,
      HealthImportAvailability.fromSdkStatus(HealthConnectClient.SDK_AVAILABLE),
    )
    assertEquals(
      HealthImportAvailability.PROVIDER_UPDATE_REQUIRED,
      HealthImportAvailability.fromSdkStatus(
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED,
      ),
    )
    assertEquals(
      HealthImportAvailability.UNAVAILABLE,
      HealthImportAvailability.fromSdkStatus(HealthConnectClient.SDK_UNAVAILABLE),
    )
    assertEquals(HealthImportAvailability.UNAVAILABLE, HealthImportAvailability.fromSdkStatus(-1))
  }

  @Test
  fun `only exercise-session read permission is in the initial request`() {
    assertEquals(
      setOf("android.permission.health.READ_EXERCISE"),
      HealthImportContract.exerciseReadPermissions,
    )
    assertTrue(
      HealthImportContract.exerciseReadPermissions.none { permission ->
        permission.contains("ROUTE") || permission.contains("HEART") || permission.contains("HISTORY") || permission.contains("WRITE")
      },
    )
  }
}
