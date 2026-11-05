package com.neuron.fitness.maps

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.uimanager.ViewManager
import com.neuron.fitness.BuildConfig

/**
 * Exposes whether this build is the maps edition and whether a Google Maps key
 * was supplied at build time. The key itself is never sent to JavaScript.
 */
class MapsConfigModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {
  override fun getName(): String = NAME

  override fun getConstants(): Map<String, Any> = mapOf(
    "googleMapsAvailable" to true,
    "googleMapsKeyConfigured" to BuildConfig.GOOGLE_MAPS_KEY_CONFIGURED,
  )

  companion object {
    const val NAME = "NeuronMapsConfig"
  }
}

/** Registers the maps configuration only in the maps application flavor. */
class MapsConfigPackage : ReactPackage {
  override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> = listOf(
    MapsConfigModule(reactContext),
  )

  override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
    emptyList()
}
