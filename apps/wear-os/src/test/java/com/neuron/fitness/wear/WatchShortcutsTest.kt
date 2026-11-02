package com.neuron.fitness.wear

import org.junit.Assert.assertEquals
import org.junit.Test

class WatchShortcutsTest {
    @Test fun workoutShortcutsSelectTheRequestedConfirmation() {
        assertEquals(WatchShortcuts.Destination.ConfirmStart("running"), WatchShortcuts.destination(WatchShortcuts.RUN, false))
        assertEquals(WatchShortcuts.Destination.ConfirmStart("walking"), WatchShortcuts.destination(WatchShortcuts.WALK, false))
        assertEquals(WatchShortcuts.Destination.ConfirmStart("cycling"), WatchShortcuts.destination(WatchShortcuts.RIDE, false))
    }

    @Test fun anyUnfinishedWorkoutTakesPriorityOverStartingAnother() {
        listOf(WatchShortcuts.RUN, WatchShortcuts.WALK, WatchShortcuts.RIDE, null, "unknown").forEach {
            assertEquals(WatchShortcuts.Destination.Recording, WatchShortcuts.destination(it, true))
        }
    }

    @Test fun historyRemainsAccessibleWhileRecording() {
        assertEquals(WatchShortcuts.Destination.History, WatchShortcuts.destination(WatchShortcuts.HISTORY, true))
        assertEquals(WatchShortcuts.Destination.History, WatchShortcuts.destination(WatchShortcuts.HISTORY, false))
    }

    @Test fun unknownActionsNeverStartAWorkout() {
        assertEquals(WatchShortcuts.Destination.Home, WatchShortcuts.destination("untrusted", false))
        assertEquals(WatchShortcuts.Destination.Home, WatchShortcuts.destination(null, false))
    }
}
