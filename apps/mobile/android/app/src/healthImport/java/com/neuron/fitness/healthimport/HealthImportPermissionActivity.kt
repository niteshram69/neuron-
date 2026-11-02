package com.neuron.fitness.healthimport

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.health.connect.client.PermissionController

/**
 * Internal permission-contract host for an explicit React Native user action.
 *
 * This activity has no exported intent filter and does not read records. The
 * bridge checks provider availability before launching it; this second check
 * closes the race where a provider is removed or becomes unavailable.
 */
class HealthImportPermissionActivity : ComponentActivity() {
  private val permissionLauncher = registerForActivityResult(
    PermissionController.createRequestPermissionResultContract(),
  ) { grantedPermissions ->
    finishWithResult(Activity.RESULT_OK, grantedPermissions)
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    if (savedInstanceState != null) return

    val availability = HealthImportGateway(this).availability()
    if (availability != HealthImportAvailability.AVAILABLE) {
      finishWithResult(Activity.RESULT_CANCELED, emptySet(), availability)
      return
    }

    permissionLauncher.launch(HealthImportContract.exerciseReadPermissions)
  }

  private fun finishWithResult(
    resultCode: Int,
    grantedPermissions: Set<String>,
    availability: HealthImportAvailability = HealthImportAvailability.AVAILABLE,
  ) {
    val result = Intent()
      .putExtra(HealthImportContract.EXTRA_AVAILABILITY, availability.wireValue)
      .putStringArrayListExtra(
        HealthImportContract.EXTRA_GRANTED_PERMISSIONS,
        ArrayList(grantedPermissions),
      )
    setResult(resultCode, result)
    finish()
  }
}
