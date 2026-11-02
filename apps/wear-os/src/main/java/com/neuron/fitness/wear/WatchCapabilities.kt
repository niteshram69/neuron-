package com.neuron.fitness.wear

import android.content.Context
import androidx.health.services.client.HealthServices
import androidx.health.services.client.data.ExerciseType
import androidx.health.services.client.data.DataType
import java.util.concurrent.TimeUnit

/** Read on an IO dispatcher; capability discovery never starts an exercise. */
object WatchCapabilities {
    fun read(context: Context): List<Pair<String, List<String>>> {
        val future = HealthServices.getClient(context).exerciseClient.getCapabilitiesAsync()
        val capabilities = try { future.get(15, TimeUnit.SECONDS) }
        catch (error: Exception) { future.cancel(true); throw error }
        val labels = mapOf(
            DataType.HEART_RATE_BPM.name to "Heart rate", DataType.DISTANCE_TOTAL.name to "Distance",
            DataType.SPEED.name to "Speed", DataType.CALORIES_TOTAL.name to "Estimated energy",
            DataType.ELEVATION_GAIN_TOTAL.name to "Ascent", DataType.STEPS_TOTAL.name to "Workout steps",
            DataType.STEPS_PER_MINUTE.name to "Step cadence", DataType.STRIDE_LENGTH.name to "Stride length",
            DataType.GROUND_CONTACT_TIME.name to "Ground contact", DataType.VERTICAL_OSCILLATION.name to "Vertical movement",
            DataType.VERTICAL_RATIO.name to "Vertical ratio",
        )
        return listOf("Run" to ExerciseType.RUNNING, "Walk" to ExerciseType.WALKING, "Ride" to ExerciseType.BIKING)
            .map { (label, type) ->
                label to if (type in capabilities.supportedExerciseTypes) {
                    capabilities.getExerciseTypeCapabilities(type).supportedDataTypes.mapNotNull { labels[it.name] }.distinct().sorted()
                } else emptyList()
            }
    }
}
