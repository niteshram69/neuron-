package com.neuron.fitness.wear

/** Values are Health Services measurements, never synthesized sensor readings. */
data class WatchSession(
    val id: String,
    val activity: String,
    val startedAtMs: Long,
    val state: String,
    val activeMillis: Long = 0,
    val distanceMeters: Double? = null,
    val heartRateBpm: Double? = null,
    val steps: Long? = null,
    val cadenceSpm: Double? = null,
    val speedMps: Double? = null,
    val caloriesKcal: Double? = null,
    val elevationMeters: Double? = null,
    val updatedAtMs: Long,
    val endedAtMs: Long? = null,
    val error: String? = null,
    val heartRateAtMs: Long? = null,
    val cadenceAtMs: Long? = null,
    val speedAtMs: Long? = null,
    val supportedMetrics: String = "",
    val gpsEnabled: Boolean = false,
    val strideLengthMeters: Double? = null,
    val groundContactMillis: Double? = null,
    val verticalOscillationMeters: Double? = null,
    val verticalRatio: Double? = null,
    val dynamicsAtMs: Long? = null,
) {
    val terminal: Boolean get() = state in setOf("completed", "interrupted", "error")
}

data class WatchMetricSample(
    val metric: String,
    val atMs: Long,
    val value: Double,
    // Provider monotonic timestamp supplies replay identity despite wall-clock changes.
    val sourceTimeMs: Long = atMs,
)

/** Shared by UI/tests: an old sample is not a current reading. */
fun isFreshWatchSample(atMs: Long?, nowMs: Long, maxAgeMs: Long = 30_000): Boolean =
    atMs != null && atMs <= nowMs && nowMs - atMs <= maxAgeMs

/** Reject invalid measurements before storing them; unknown remains null. */
fun validWatchMeasurement(value: Double?): Double? =
    value?.takeIf { it.isFinite() && it >= 0.0 }
