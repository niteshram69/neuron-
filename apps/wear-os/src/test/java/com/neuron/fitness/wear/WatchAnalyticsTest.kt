package com.neuron.fitness.wear

import org.junit.Assert.*
import org.junit.Test

class WatchAnalyticsTest {
    @Test fun unknownReadingsRemainUnknownAndZeroCadenceIsARecordedValue() {
        val result = WatchAnalytics.summarize(listOf(
            point(1_000, Double.NaN), point(2_000, 0.0), point(3_000, -10.0),
            point(4_000, 150.0).copy(atMs = -1),
            WatchMetricSample("cadence_spm", 1_000, 0.0, 1_000),
        ))
        assertEquals(0, result.heartRate.sampleCount)
        assertEquals(4, result.heartRate.rejectedCount)
        assertNull(result.heartRate.sampleMean)
        assertNull(result.heartRate.minimum)
        assertEquals(1, result.cadence.sampleCount)
        assertEquals(0.0, result.cadence.sampleMean!!, 0.0)
        assertTrue(result.zoneSampleCounts.isEmpty())
    }

    @Test fun summaryIsASampleMeanAndDoesNotInterpolateIrregularIntervals() {
        val result = WatchAnalytics.summarize(listOf(
            point(0, 100.0), point(1_000, 200.0), point(30_000, 100.0),
        ))
        assertEquals(3, result.heartRate.sampleCount)
        assertEquals(400.0 / 3, result.heartRate.sampleMean!!, 1e-10)
        assertEquals(100.0, result.heartRate.minimum!!, 0.0)
        assertEquals(200.0, result.heartRate.maximum!!, 0.0)
    }

    @Test fun replayIdentityIgnoresWallClockWhileConflictingIdentityIsExcluded() {
        val result = WatchAnalytics.summarize(listOf(
            point(1_000, 120.0), point(1_000, 120.0).copy(atMs = 61_000),
            point(2_000, 140.0), point(2_000, 180.0), point(3_000, 160.0),
        ))
        assertEquals(2, result.heartRate.sampleCount)
        assertEquals(140.0, result.heartRate.sampleMean!!, 0.0)
        assertEquals(1, result.heartRate.duplicateCount)
        assertEquals(2, result.heartRate.conflictingCount)
    }

    @Test fun gapsAndClockShiftsAreFlagsNotMadeUpZoneDurations() {
        val result = WatchAnalytics.summarize(listOf(
            point(40_001, 160.0).copy(atMs = 100_001),
            point(0, 100.0),
            point(1_000, 120.0),
        ), listOf(100, 120, 140, 160), truncated = true)
        assertEquals(1, result.heartRate.gapCount)
        assertEquals(1, result.heartRate.clockChangeCount)
        assertEquals(listOf(1, 1, 0, 1, 0), result.zoneSampleCounts)
        assertEquals(result.heartRate.sampleCount, result.zoneSampleCounts.sum())
        assertTrue(result.truncated)
        assertEquals("watch-sample-distribution-v1", result.calculationVersion)
    }

    @Test fun customZoneBoundariesAreInclusiveAndNeverUseAgeBasedDefaults() {
        val values = listOf(100.0, 101.0, 120.0, 121.0, 140.0, 141.0, 160.0, 161.0)
        val samples = values.mapIndexed { index, value -> point(index * 1_000L, value) }
        assertEquals(listOf(1, 2, 2, 2, 1),
            WatchAnalytics.summarize(samples, listOf(100, 120, 140, 160)).zoneSampleCounts)
        assertTrue(WatchAnalytics.summarize(samples).zoneSampleCounts.isEmpty())
        for (limits in listOf(listOf(100), listOf(100, 100, 140, 160), listOf(120, 110, 140, 160),
            listOf(0, 120, 140, 160), listOf(100, 120, 140, 301))) {
            assertThrows(IllegalArgumentException::class.java) { WatchAnalytics.validateZoneUpperBounds(limits) }
        }
    }

    @Test fun finiteLargeInputsDoNotOverflowTheSampleMean() {
        val result = WatchAnalytics.summarize(listOf(point(1, Double.MAX_VALUE), point(2, Double.MAX_VALUE)))
        assertEquals(Double.MAX_VALUE, result.heartRate.sampleMean!!, 0.0)
    }

    private fun point(sourceTime: Long, value: Double) = WatchMetricSample("heart_rate_bpm", sourceTime, value, sourceTime)
}
