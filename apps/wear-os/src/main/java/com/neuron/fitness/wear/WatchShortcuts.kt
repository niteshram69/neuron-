package com.neuron.fitness.wear

/** Shared by launch shortcuts and the home screen. Routing never starts a service. */
object WatchShortcuts {
    const val RUN = "com.neuron.fitness.wear.action.RUN"
    const val WALK = "com.neuron.fitness.wear.action.WALK"
    const val RIDE = "com.neuron.fitness.wear.action.RIDE"
    const val HISTORY = "com.neuron.fitness.wear.action.HISTORY"

    sealed interface Destination {
        data class ConfirmStart(val activity: String) : Destination
        data object Recording : Destination
        data object History : Destination
        data object Home : Destination
    }

    fun destination(action: String?, hasUnfinishedWorkout: Boolean): Destination {
        if (action == HISTORY) return Destination.History
        if (hasUnfinishedWorkout) return Destination.Recording
        return when (action) {
            RUN -> Destination.ConfirmStart("running")
            WALK -> Destination.ConfirmStart("walking")
            RIDE -> Destination.ConfirmStart("cycling")
            else -> Destination.Home
        }
    }
}
