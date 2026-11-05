package com.neuron.fitness

import com.facebook.react.ReactPackage
import com.neuron.fitness.maps.MapsConfigPackage

/**
 * Native-package seam for the optional networked maps edition.
 *
 * It only tells JavaScript that this build may draw a saved route on Google
 * Maps. Recording, storage, and analytics stay identical to standalone.
 */
object VariantNativePackages {
  fun additionalPackages(): List<ReactPackage> = listOf(MapsConfigPackage())
}
