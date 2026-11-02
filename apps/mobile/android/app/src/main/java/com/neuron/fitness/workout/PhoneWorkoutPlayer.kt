package com.neuron.fitness.workout

import kotlin.math.*

data class PhonePlayerStage(val id: String, val title: String, val rule: String,
  val durationMs: Long? = null, val distanceMeters: Double? = null)
data class PhonePlayerPlan(val revisionId: String, val outlineId: String, val title: String,
  val activity: String, val stages: List<PhonePlayerStage>)
data class PhonePlayerFix(val sequence: Long, val atMs: Long, val latitude: Double,
  val longitude: Double, val accuracyMeters: Double?)
data class PhonePlayerLap(val number: Int, val activeMs: Long, val distanceMeters: Double?,
  val endActiveMs: Long, val endMeasuredMeters: Double)
data class PhonePlayerEvent(val stageIndex: Int, val reason: String, val activeMs: Long)
data class PhonePlayerExecution(
  val sessionId: String, val startedAtMs: Long, val plan: PhonePlayerPlan?,
  val stageIndex: Int = 0, val stageStartActiveMs: Long = 0, val stageStartMeasuredMeters: Double = 0.0,
  val lastActiveMs: Long = 0, val measuredMeters: Double = 0.0,
  val stageDistanceContinuous: Boolean = true, val lapDistanceContinuous: Boolean = true,
  val lastFix: PhonePlayerFix? = null, val lastSequence: Long = -1,
  val transitionGeneration: Long = 1, val paused: Boolean = true, val ended: Boolean = false,
  val warning: String? = null, val laps: List<PhonePlayerLap> = emptyList(),
  val events: List<PhonePlayerEvent> = emptyList(),
) {
  val stage: PhonePlayerStage? get() = plan?.stages?.getOrNull(stageIndex)
  val complete: Boolean get() = plan != null && stageIndex >= plan.stages.size
  val stageActiveMs: Long get() = (lastActiveMs - stageStartActiveMs).coerceAtLeast(0)
  val stageDistanceMeters: Double? get() = if (stageDistanceContinuous && lastFix != null)
    (measuredMeters - stageStartMeasuredMeters).coerceAtLeast(0.0) else null
}

/** Native observations own progression. No React timer, interpolation across gaps, or physiological inference. */
object PhoneWorkoutPlayer {
  fun checkpoint(e: PhonePlayerExecution, status: WorkoutEngineStatus, fix: PhonePlayerFix? = null): PhonePlayerExecution {
    val terminal = status.stoppedSessionId == e.sessionId
    if (!terminal && status.sessionId != e.sessionId) return e
    val boundary = if (terminal) status.stoppedAtMs else if (status.persistedPhase == WorkoutEnginePhase.RECORDING && !status.recoveryRequired)
      maxOf(status.lastRecordedAtMs ?: e.startedAtMs, status.transitionAtMs ?: e.startedAtMs)
    else status.activeUntilMs
    val pausedMs = if (terminal) status.stoppedAccumulatedPausedMs else status.accumulatedPausedMs
    val active = ((boundary ?: e.startedAtMs) - e.startedAtMs - (pausedMs ?: 0L)).coerceAtLeast(0)
    return observe(e, active, status.transitionGeneration ?: e.transitionGeneration,
      !terminal && status.persistedPhase == WorkoutEnginePhase.RECORDING && !status.recoveryRequired,
      terminal, fix)
  }

  fun validate(plan: PhonePlayerPlan): PhonePlayerPlan {
    require(plan.revisionId.isNotBlank() && plan.revisionId.length <= 160)
    require(plan.outlineId.isNotBlank() && plan.outlineId.length <= 160)
    require(plan.title.isNotBlank() && plan.title.length <= 160)
    require(plan.activity in setOf("running", "walking", "cycling"))
    require(plan.stages.size in 1..128)
    require(plan.stages.map { it.id }.toSet().size == plan.stages.size)
    plan.stages.forEach { s ->
      require(s.id.isNotBlank() && s.id.length <= 160 && s.title.isNotBlank() && s.title.length <= 160)
      require(s.rule in setOf("manual", "duration", "distance", "either"))
      s.durationMs?.let { require(it in 1_000..21_600_000) { "Stage time must be 1 second–6 hours." } }
      s.distanceMeters?.let { require(it.isFinite() && it in 1.0..100_000.0) { "Stage distance must be 1–100,000 metres." } }
      require(s.rule != "duration" || s.durationMs != null)
      require(s.rule != "distance" || s.distanceMeters != null)
      require(s.rule != "either" || s.durationMs != null || s.distanceMeters != null)
    }
    require(plan.stages.sumOf { it.durationMs ?: 0 } <= 86_400_000)
    return plan.copy(stages = plan.stages.toList())
  }

  fun begin(sessionId: String, startedAtMs: Long, plan: PhonePlayerPlan?): PhonePlayerExecution {
    require(sessionId.isNotBlank() && startedAtMs > 0)
    return PhonePlayerExecution(sessionId, startedAtMs, plan?.let(::validate))
  }

  fun observe(previous: PhonePlayerExecution, activeMs: Long, generation: Long,
    isActive: Boolean, terminal: Boolean, fix: PhonePlayerFix? = null): PhonePlayerExecution {
    if (previous.ended) return previous
    if (activeMs < previous.lastActiveMs || generation < previous.transitionGeneration) {
      return if (terminal) previous.copy(ended = true, paused = true,
        warning = "Recording ended. The device clock changed; the last observed active time was retained.") else previous
    }
    var next = previous.copy(lastActiveMs = activeMs, paused = !isActive, ended = terminal,
      transitionGeneration = generation)
    // A pause/recovery generation cannot bridge a coordinate segment. Distances
    // in the affected lap stay unavailable; a stage restarts its distance
    // target from the first reliable fresh baseline. Time still works.
    if (generation != previous.transitionGeneration) next = breakDistance(next, "A pause or recorder interruption broke distance continuity.")
    if (fix != null && fix.sequence > next.lastSequence) {
      val prior = next.lastFix
      next = next.copy(lastSequence = fix.sequence)
      if (!valid(fix)) {
        next = breakDistance(next, "Waiting for reliable GPS. Stage and lap distance are unknown across this gap.")
      } else {
        if (prior != null) {
          val dt = fix.atMs - prior.atMs
          val segment = distance(prior, fix)
          val limit = when (next.plan?.activity) { "walking" -> 8.0; "cycling" -> 40.0; else -> 15.0 }
          if (dt <= 0 || dt > 30_000 || segment / (dt / 1000.0) > limit) {
            next = breakDistance(next, "GPS gap or jump: affected lap distance remains unknown.")
          } else next = next.copy(measuredMeters = next.measuredMeters + segment)
        }
        if (!next.stageDistanceContinuous) next = next.copy(
          stageStartMeasuredMeters = next.measuredMeters, stageDistanceContinuous = true,
          warning = "Distance target restarted from a fresh GPS baseline. The affected lap distance remains unknown.")
        next = next.copy(lastFix = fix)
      }
    }
    if (!isActive || terminal || next.complete) return next
    val s = next.stage ?: return next
    val timeMet = s.durationMs?.let { next.stageActiveMs >= it } == true
    val distanceMet = s.distanceMeters?.let { target -> next.stageDistanceMeters?.let { it >= target } } == true
    val reached = when (s.rule) { "duration" -> timeMet; "distance" -> distanceMet; "either" -> timeMet || distanceMet; else -> false }
    // A delayed GPS callback crosses at most one observed stage boundary.
    return if (reached) advance(next, "target") else next
  }

  fun skip(e: PhonePlayerExecution): PhonePlayerExecution =
    if (e.paused || e.ended || e.stage == null) e else advance(e, "manual_skip")

  fun lap(e: PhonePlayerExecution): PhonePlayerExecution {
    if (e.paused || e.ended || e.laps.size >= 1_000) return e
    val prior = e.laps.lastOrNull()
    val originTime = prior?.endActiveMs ?: 0
    if (e.lastActiveMs <= originTime) return e
    val metres = if (e.lapDistanceContinuous && e.lastFix != null)
      (e.measuredMeters - (prior?.endMeasuredMeters ?: 0.0)).coerceAtLeast(0.0) else null
    return e.copy(lapDistanceContinuous = e.lastFix != null,
      laps = e.laps + PhonePlayerLap(e.laps.size + 1, e.lastActiveMs - originTime,
        metres, e.lastActiveMs, e.measuredMeters))
  }

  private fun advance(e: PhonePlayerExecution, reason: String) = e.copy(stageIndex = e.stageIndex + 1,
    stageStartActiveMs = e.lastActiveMs, stageStartMeasuredMeters = e.measuredMeters,
    stageDistanceContinuous = e.lastFix != null, warning = null,
    events = e.events + PhonePlayerEvent(e.stageIndex, reason, e.lastActiveMs))

  private fun breakDistance(e: PhonePlayerExecution, warning: String) = e.copy(
    lastFix = null, stageDistanceContinuous = false, lapDistanceContinuous = false, warning = warning)
  private fun valid(f: PhonePlayerFix) = f.atMs > 0 && f.latitude.isFinite() && f.longitude.isFinite() &&
    f.latitude in -90.0..90.0 && f.longitude in -180.0..180.0 &&
    f.accuracyMeters?.let { it.isFinite() && it in 0.0..35.0 } == true
  private fun distance(a: PhonePlayerFix, b: PhonePlayerFix): Double {
    val lat = Math.toRadians(b.latitude - a.latitude)
    val lon = Math.toRadians(b.longitude - a.longitude)
    val h = sin(lat / 2).pow(2) + cos(Math.toRadians(a.latitude)) * cos(Math.toRadians(b.latitude)) * sin(lon / 2).pow(2)
    return 6_371_000.0 * 2 * asin(sqrt(h.coerceIn(0.0, 1.0)))
  }
}
