package com.neuron.fitness.wear

import kotlin.math.abs

/** Describes recorded samples, not time-weighted physiology or time in a zone. */
data class WatchMetricStatistics(
    val sampleCount: Int,
    val minimum: Double?,
    val maximum: Double?,
    val sampleMean: Double?,
    val gapCount: Int,
    val clockChangeCount: Int,
    val rejectedCount: Int,
    val duplicateCount: Int,
    val conflictingCount: Int,
)

data class WatchAnalyticsSummary(
    val heartRate: WatchMetricStatistics,
    val cadence: WatchMetricStatistics,
    val zoneUpperBoundsBpm: List<Int>,
    val zoneSampleCounts: List<Int>,
    val truncated: Boolean,
    val calculationVersion: String = "watch-sample-distribution-v1",
)

object WatchAnalytics {
    const val GAP_THRESHOLD_MS = 30_000L
    const val CLOCK_CHANGE_TOLERANCE_MS = 2_000L

    /** Four owner-selected upper bounds define five zones; no default physiological model. */
    fun validateZoneUpperBounds(bounds: List<Int>) {
        require(bounds.isEmpty() || (bounds.size == 4 && bounds.all { it in 1..300 } &&
            bounds.zipWithNext().all { (left, right) -> left < right })) {
            "Enter four increasing zone limits between 1 and 300 bpm, or clear all zones."
        }
    }

    fun summarize(
        samples: List<WatchMetricSample>,
        zoneUpperBoundsBpm: List<Int> = emptyList(),
        truncated: Boolean = false,
    ): WatchAnalyticsSummary {
        validateZoneUpperBounds(zoneUpperBoundsBpm)
        val heart = analyze(samples.filter { it.metric == "heart_rate_bpm" }, strictlyPositive = true)
        val cadence = analyze(samples.filter { it.metric == "cadence_spm" }, strictlyPositive = false)
        val zones = if (zoneUpperBoundsBpm.isEmpty()) emptyList() else {
            val counts = MutableList(5) { 0 }
            heart.accepted.forEach { point ->
                val index = zoneUpperBoundsBpm.indexOfFirst { point.value <= it }.takeIf { it >= 0 } ?: 4
                counts[index]++
            }
            counts.toList()
        }
        return WatchAnalyticsSummary(heart.statistics, cadence.statistics, zoneUpperBoundsBpm.toList(), zones, truncated)
    }

    private data class MetricResult(val statistics: WatchMetricStatistics, val accepted: List<WatchMetricSample>)

    private fun analyze(samples: List<WatchMetricSample>, strictlyPositive: Boolean): MetricResult {
        val valid = samples.filter { it.atMs >= 0 && it.sourceTimeMs >= 0 && it.value.isFinite() &&
            (if (strictlyPositive) it.value > 0 else it.value >= 0) }
        val groups = valid.groupBy { it.sourceTimeMs }
        var duplicateCount = 0
        var conflictingCount = 0
        val accepted = groups.values.mapNotNull { points ->
            if (points.any { it.value != points.first().value }) {
                // A conflicting provider identity has no defensible representative.
                conflictingCount += points.size
                null
            } else {
                duplicateCount += points.size - 1
                points.first()
            }
        }.sortedBy { it.sourceTimeMs }
        var gaps = 0
        var clockChanges = 0
        accepted.zipWithNext().forEach { (previous, current) ->
            val providerGap = current.sourceTimeMs - previous.sourceTimeMs
            val wallGap = current.atMs - previous.atMs
            if (providerGap > GAP_THRESHOLD_MS) gaps++
            if (abs(wallGap.toDouble() - providerGap.toDouble()) > CLOCK_CHANGE_TOLERANCE_MS) clockChanges++
        }
        // An unweighted sample mean is explicit: no interpolation across gaps,
        // clock changes or manual pauses, and no claim about duration coverage.
        // Dividing before summing also avoids overflow from a large finite input.
        val mean = if (accepted.isEmpty()) null else accepted.sumOf { it.value / accepted.size }
        return MetricResult(WatchMetricStatistics(
            sampleCount = accepted.size,
            minimum = accepted.minOfOrNull { it.value },
            maximum = accepted.maxOfOrNull { it.value },
            sampleMean = mean?.takeIf { it.isFinite() },
            gapCount = gaps,
            clockChangeCount = clockChanges,
            rejectedCount = samples.size - valid.size,
            duplicateCount = duplicateCount,
            conflictingCount = conflictingCount,
        ), accepted)
    }
}
