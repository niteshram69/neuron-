package com.neuron.fitness.wear

import java.util.UUID

/** An owner-authored target, not a generated training prescription. */
data class WatchWorkoutStage(
    val label: String,
    val durationMillis: Long? = null,
    val distanceMeters: Double? = null,
)

data class WatchWorkoutPlan(
    val revisionId: String,
    val activity: String,
    val stages: List<WatchWorkoutStage>,
)

object WatchWorkoutPlans {
    fun validate(plan: WatchWorkoutPlan): WatchWorkoutPlan {
        require(plan.revisionId.isNotBlank() && plan.revisionId.length <= 100) { "Invalid plan revision." }
        require(plan.activity in setOf("running", "walking", "cycling")) { "Unsupported plan activity." }
        require(plan.stages.size in 1..128) { "A plan needs 1–128 stages." }
        plan.stages.forEach {
            require(it.label.isNotBlank() && it.label.length <= 64) { "A stage needs a short name." }
            require((it.durationMillis == null) != (it.distanceMeters == null)) { "Choose time or distance for each stage." }
            it.durationMillis?.let { value -> require(value in 1_000..21_600_000) { "Stage time must be 1 second–6 hours." } }
            it.distanceMeters?.let { value -> require(value.isFinite() && value in 1.0..100_000.0) { "Stage distance must be 1–100,000 metres." } }
        }
        require(plan.stages.sumOf { it.durationMillis ?: 0 } <= 86_400_000) { "Plan timed stages exceed 24 hours." }
        return plan.copy(stages = plan.stages.toList())
    }

    fun intervals(
        activity: String, warmupSeconds: Int, workSeconds: Int, recoverySeconds: Int,
        repeats: Int, cooldownSeconds: Int,
    ): WatchWorkoutPlan {
        require(workSeconds in 1..21_600)
        return validate(WatchWorkoutPlan(UUID.randomUUID().toString(), activity,
            intervalStages(warmupSeconds, recoverySeconds, repeats, cooldownSeconds) { index ->
                WatchWorkoutStage("Work ${index + 1}/$repeats", workSeconds * 1_000L)
            }))
    }

    fun distanceIntervals(
        activity: String, warmupSeconds: Int, workMeters: Int, recoverySeconds: Int,
        repeats: Int, cooldownSeconds: Int,
    ): WatchWorkoutPlan {
        require(workMeters in 1..100_000)
        return validate(WatchWorkoutPlan(UUID.randomUUID().toString(), activity,
            intervalStages(warmupSeconds, recoverySeconds, repeats, cooldownSeconds) { index ->
                WatchWorkoutStage("Work ${index + 1}/$repeats", distanceMeters = workMeters.toDouble())
            }))
    }

    private fun intervalStages(
        warmupSeconds: Int, recoverySeconds: Int, repeats: Int, cooldownSeconds: Int,
        work: (Int) -> WatchWorkoutStage,
    ): List<WatchWorkoutStage> {
        require(warmupSeconds in 0..21_600 && cooldownSeconds in 0..21_600 && recoverySeconds in 0..21_600)
        require(repeats in 1..50)
        return buildList {
            if (warmupSeconds > 0) add(WatchWorkoutStage("Warm-up", warmupSeconds * 1_000L))
            repeat(repeats) { index ->
                add(work(index))
                if (recoverySeconds > 0 && index < repeats - 1) {
                    add(WatchWorkoutStage("Recovery ${index + 1}", recoverySeconds * 1_000L))
                }
            }
            if (cooldownSeconds > 0) add(WatchWorkoutStage("Cool-down", cooldownSeconds * 1_000L))
        }
    }
}

data class WatchPlayerLap(
    val number: Int,
    val activeMillis: Long,
    val distanceMeters: Double?,
    val endActiveMillis: Long,
    val endDistanceMeters: Double?,
    val source: String = "manual",
)

data class WatchStageEvent(
    val stageIndex: Int,
    val reason: String,
    val activeMillis: Long,
    val distanceMeters: Double?,
)

data class WatchWorkoutExecution(
    val sessionId: String,
    val plan: WatchWorkoutPlan?,
    val stageIndex: Int = 0,
    val stageStartActiveMillis: Long = 0,
    val stageStartDistanceMeters: Double? = 0.0,
    val lastActiveMillis: Long = 0,
    val lastDistanceMeters: Double? = 0.0,
    val lapDistanceBaselineMeters: Double? = 0.0,
    val autoLapDistanceMeters: Double? = null,
    val autoLapBaselineMeters: Double? = 0.0,
    val paused: Boolean = true,
    val ended: Boolean = false,
    val warning: String? = null,
    val laps: List<WatchPlayerLap> = emptyList(),
    val events: List<WatchStageEvent> = emptyList(),
    val transitionSequence: Long = 0,
) {
    val currentStage: WatchWorkoutStage? get() = plan?.stages?.getOrNull(stageIndex)
    val stageProgressMillis: Long get() = (lastActiveMillis - stageStartActiveMillis).coerceAtLeast(0)
    val stageProgressMeters: Double? get() = lastDistanceMeters?.let { end ->
        stageStartDistanceMeters?.let { start -> (end - start).takeIf { it >= 0 } }
    }
    val completed: Boolean get() = plan != null && stageIndex >= plan.stages.size
    val lapCount: Int get() = laps.size
}

/**
 * Pure, conservative execution. Only provider active duration/distance advances
 * progress. A late batch crosses at most one stage, at the observed boundary:
 * it cannot invent intermediate crossings or replay a queue of old cues.
 */
object WatchWorkoutPlayer {
    fun begin(sessionId: String, plan: WatchWorkoutPlan?, autoLapDistanceMeters: Double? = null): WatchWorkoutExecution {
        require(sessionId.isNotBlank())
        require(autoLapDistanceMeters == null || autoLapDistanceMeters.isFinite() && autoLapDistanceMeters in 100.0..100_000.0) {
            "Auto-lap distance must be 100–100,000 metres."
        }
        return WatchWorkoutExecution(sessionId, plan?.let(WatchWorkoutPlans::validate), autoLapDistanceMeters = autoLapDistanceMeters)
    }

    fun update(
        previous: WatchWorkoutExecution, activeMillis: Long, distanceMeters: Double?,
        isActive: Boolean, isTerminal: Boolean,
    ): WatchWorkoutExecution {
        if (previous.ended) return previous
        if (activeMillis < previous.lastActiveMillis) {
            return previous.copy(paused = !isActive, ended = isTerminal,
                lapDistanceBaselineMeters = null, autoLapBaselineMeters = null, stageStartDistanceMeters = null,
                warning = "Waiting for consistent active timing. Recording is retained.")
        }
        val distance = distanceMeters?.takeIf { it.isFinite() && it >= 0 }
        val counterReset = distance != null && previous.lastDistanceMeters != null && distance < previous.lastDistanceMeters
        var next = previous.copy(
            lastActiveMillis = activeMillis,
            lastDistanceMeters = distance,
            paused = !isActive,
            ended = isTerminal,
            warning = when {
                counterReset -> "Distance changed unexpectedly. Distance targets need a new measured baseline."
                distance == null && (previous.autoLapDistanceMeters != null || previous.currentStage?.distanceMeters != null) ->
                    "Waiting for measured distance. Distance targets resume from a fresh baseline."
                else -> null
            },
        )
        val changedWhileInactive = !isActive && distance != previous.lastDistanceMeters
        if (counterReset || distance == null || changedWhileInactive) {
            next = next.copy(lapDistanceBaselineMeters = null, autoLapBaselineMeters = null)
        } else if (next.autoLapBaselineMeters == null) {
            next = next.copy(autoLapBaselineMeters = distance)
        }
        // A missing/reset cumulative reading cannot be used to bridge a distance
        // interval. Time stages continue from the independently known clock.
        if (counterReset || distance == null || changedWhileInactive) next = next.copy(stageStartDistanceMeters = null)
        else if (next.stageStartDistanceMeters == null) next = next.copy(stageStartDistanceMeters = distance)
        if (!isActive || isTerminal) return next
        val stage = next.currentStage
        val met = stage?.durationMillis?.let { next.stageProgressMillis >= it }
            ?: stage?.distanceMeters?.let { target -> next.stageProgressMeters?.let { it >= target } == true }
            ?: false
        if (met) next = advance(next, "target")
        val autoDistance = next.autoLapDistanceMeters
        val autoOrigin = next.autoLapBaselineMeters
        // A late batch creates one observed lap, never an invented sequence of
        // exact-distance crossings. Its next target starts at that observation.
        if (autoDistance != null && autoOrigin != null && distance != null && distance - autoOrigin >= autoDistance) {
            next = appendLap(next, "auto_distance")
        }
        return next
    }

    fun nextStage(previous: WatchWorkoutExecution): WatchWorkoutExecution {
        if (previous.ended || previous.completed || previous.currentStage == null) return previous
        return advance(previous, "manual_skip")
    }

    fun markLap(previous: WatchWorkoutExecution): WatchWorkoutExecution = appendLap(previous, "manual")

    private fun appendLap(previous: WatchWorkoutExecution, source: String): WatchWorkoutExecution {
        if (previous.ended || previous.paused) return previous
        if (previous.laps.size >= 1_000) return previous.copy(warning = "The 1,000-lap limit was reached. Recording continues without additional laps.")
        val last = previous.laps.lastOrNull()
        val originTime = last?.endActiveMillis ?: 0L
        val originDistance = previous.lapDistanceBaselineMeters
        // Repeated button delivery at the same provider checkpoint is idempotent.
        if (previous.lastActiveMillis <= originTime) return previous
        val distance = previous.lastDistanceMeters?.let { end -> originDistance?.let { start ->
            (end - start).takeIf { it >= 0 }
        } }
        return previous.copy(lapDistanceBaselineMeters = previous.lastDistanceMeters, autoLapBaselineMeters = previous.lastDistanceMeters,
            laps = previous.laps + WatchPlayerLap(previous.laps.size + 1,
                previous.lastActiveMillis - originTime, distance, previous.lastActiveMillis, previous.lastDistanceMeters, source))
    }

    private fun advance(previous: WatchWorkoutExecution, reason: String): WatchWorkoutExecution = previous.copy(
        stageIndex = previous.stageIndex + 1,
        stageStartActiveMillis = previous.lastActiveMillis,
        stageStartDistanceMeters = previous.lastDistanceMeters,
        transitionSequence = previous.transitionSequence + 1,
        events = previous.events + WatchStageEvent(previous.stageIndex, reason, previous.lastActiveMillis, previous.lastDistanceMeters),
    )
}
