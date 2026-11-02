package com.neuron.fitness

import com.facebook.react.ReactPackage
import com.neuron.fitness.healthimport.HealthImportPackage

/**
 * Native-package seam for the opt-in health-import product.
 *
 * The bridge registered here is read-only groundwork: provider availability,
 * explicit exercise-session consent, and ephemeral recent-session previews.
 * It does not persist, merge, sync, or otherwise import health records.
 */
object VariantNativePackages {
  fun additionalPackages(): List<ReactPackage> = listOf(HealthImportPackage())
}
