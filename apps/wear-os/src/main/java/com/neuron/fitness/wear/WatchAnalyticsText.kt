package com.neuron.fitness.wear

import java.util.Locale

/** UI wording deliberately describes retained samples rather than inferred exercise durations. */
object WatchAnalyticsText {
    fun describe(samples: List<WatchMetricSample>, zoneUpperBoundsBpm: List<Int>, truncated: Boolean): String {
        val summary = WatchAnalytics.summarize(samples, zoneUpperBoundsBpm, truncated)
        return buildString {
            if (summary.truncated) append("Limited sample view. This summary does not cover every recorded sample.\n\n")
            appendMetric("Heart rate", "bpm", summary.heartRate)
            append("\n\n")
            appendMetric("Step cadence", "steps/min", summary.cadence)
            append("\n\nHR zone samples\n")
            when {
                summary.zoneUpperBoundsBpm.isEmpty() -> append("Set your own four zone limits to see the recorded sample distribution.")
                summary.heartRate.sampleCount == 0 -> append("Unavailable: no valid recorded heart-rate samples.")
                else -> summary.zoneSampleCounts.forEachIndexed { index, count ->
                    val range = when (index) {
                        0 -> "≤ ${summary.zoneUpperBoundsBpm.first()}"
                        4 -> "> ${summary.zoneUpperBoundsBpm.last()}"
                        else -> "> ${summary.zoneUpperBoundsBpm[index - 1]}–${summary.zoneUpperBoundsBpm[index]}"
                    }
                    val percent = 100.0 * count / summary.heartRate.sampleCount
                    if (index > 0) append('\n')
                    append("Z${index + 1} ($range bpm): $count · ${number(percent)}%")
                }
            }
            append("\n\nSample means and percentages are not time-weighted. Time in zones and duration coverage are unavailable; gaps and pauses are not filled in.")
        }
    }

    private fun StringBuilder.appendMetric(title: String, unit: String, metric: WatchMetricStatistics) {
        append(title).append('\n')
        if (metric.sampleCount == 0) append("No valid recorded readings.")
        else {
            append("${number(metric.sampleMean)} $unit sample mean\n")
            append("${number(metric.minimum)}–${number(metric.maximum)} $unit recorded range\n")
            append("${metric.sampleCount} readings")
        }
        if (metric.gapCount > 0) append("\n${metric.gapCount} sample gaps longer than 30 seconds")
        if (metric.clockChangeCount > 0) append("\n${metric.clockChangeCount} wall-clock discontinuities")
        if (metric.rejectedCount > 0) append("\n${metric.rejectedCount} invalid readings excluded")
        if (metric.duplicateCount > 0) append("\n${metric.duplicateCount} duplicate readings excluded")
        if (metric.conflictingCount > 0) append("\n${metric.conflictingCount} conflicting readings excluded")
    }

    private fun number(value: Double?): String =
        value?.takeIf { it.isFinite() }?.let { String.format(Locale.getDefault(), "%.1f", it) } ?: "—"
}
