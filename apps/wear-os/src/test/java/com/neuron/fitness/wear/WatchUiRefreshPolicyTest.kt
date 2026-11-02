package com.neuron.fitness.wear

import org.junit.Assert.assertEquals
import org.junit.Test

class WatchUiRefreshPolicyTest {
    @Test fun staticPagesWakeAtMinuteBoundariesAndRecordingKeepsFreshnessChecks() {
        assertEquals(60_000L, WatchUiRefreshPolicy.delayMillis(false, 0))
        assertEquals(1L, WatchUiRefreshPolicy.delayMillis(false, 59_999))
        assertEquals(1_000L, WatchUiRefreshPolicy.delayMillis(true, 59_999))
        assertEquals(1L, WatchUiRefreshPolicy.delayMillis(false, -1))
    }

    @Test fun idleTimerWorkDropsWithoutThrottlingRecordingTimer() {
        fun scheduledTicks(recording: Boolean): Int {
            var now = 0L; var ticks = 0
            while (now < 3_600_000L) { now += WatchUiRefreshPolicy.delayMillis(recording, now); ticks++ }
            return ticks
        }
        assertEquals(60, scheduledTicks(false))
        assertEquals(3_600, scheduledTicks(true))
    }
}
