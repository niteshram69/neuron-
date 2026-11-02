package com.neuron.fitness

import com.facebook.react.ReactPackage

/**
 * Native-package seam for the privacy-preserving standalone product.
 *
 * Keep this source set free of Health Connect imports and class references. A
 * separate healthImport flavor owns any future optional import bridge.
 */
object VariantNativePackages {
  fun additionalPackages(): List<ReactPackage> = emptyList()
}
