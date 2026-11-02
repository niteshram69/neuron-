package com.neuron.fitness.wear

/** Static pages only need their clock refreshed; native state changes wake the UI separately. */
object WatchUiRefreshPolicy {
    fun delayMillis(recordingScreen: Boolean, nowMs: Long): Long =
        if (recordingScreen) 1_000L else 60_000L - Math.floorMod(nowMs, 60_000L)
}
