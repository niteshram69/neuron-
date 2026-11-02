package com.neuron.fitness.healthimport

import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ExerciseSessionRecord

/**
 * Small contract shared by the healthImport-only bridge and permission host.
 *
 * It intentionally names only ExerciseSessionRecord read access. Route, heart
 * rate, sleep, history, background-read, and every write permission remain
 * outside this experimental groundwork.
 */
object HealthImportContract {
  const val MODULE_NAME = "NeuronHealthImport"
  const val REQUEST_PERMISSION = 47_291

  const val EXTRA_AVAILABILITY = "com.neuron.fitness.healthimport.AVAILABILITY"
  const val EXTRA_GRANTED_PERMISSIONS = "com.neuron.fitness.healthimport.GRANTED_PERMISSIONS"

  val exerciseReadPermissions: Set<String> = setOf(
    HealthPermission.getReadPermission(ExerciseSessionRecord::class),
  )
}
