package com.neuron.fitness.wear

import org.junit.Assert.*
import org.junit.Test

class WatchSessionTest {
    @Test fun oldFutureAndMissingSamplesAreNotLive() {
        assertFalse(isFreshWatchSample(null, 40_000))
        assertFalse(isFreshWatchSample(9_999, 40_000))
        assertFalse(isFreshWatchSample(40_001, 40_000))
        assertTrue(isFreshWatchSample(10_000, 40_000))
    }

    @Test fun unknownMeasurementsNeverBecomeZero() {
        assertNull(validWatchMeasurement(null))
        assertNull(validWatchMeasurement(Double.NaN))
        assertNull(validWatchMeasurement(Double.POSITIVE_INFINITY))
        assertNull(validWatchMeasurement(-1.0))
        assertEquals(0.0, validWatchMeasurement(0.0)!!, 0.0)
    }

    @Test fun interruptedSessionIsHistoryWhilePausedRemainsRecoverable() {
        val active = WatchSession("one", "running", 1, "active", updatedAtMs = 2)
        assertFalse(active.terminal)
        assertFalse(active.copy(state = "paused").terminal)
        assertTrue(active.copy(state = "interrupted").terminal)
        assertTrue(active.copy(state = "completed").terminal)
        assertTrue(active.copy(state = "error").terminal)
    }
}
