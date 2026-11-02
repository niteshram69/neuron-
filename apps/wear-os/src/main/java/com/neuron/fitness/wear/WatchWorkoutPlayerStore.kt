package com.neuron.fitness.wear

import android.content.ContentValues
import org.json.JSONArray
import org.json.JSONObject

/** Bounded JSON boundary shared by the start intent and persisted immutable plan snapshot. */
object WatchWorkoutPlanCodec {
    fun encode(plan: WatchWorkoutPlan): String = toJson(WatchWorkoutPlans.validate(plan)).toString()

    fun decode(raw: String): WatchWorkoutPlan {
        require(raw.length <= 65_536) { "Workout plan is too large." }
        return fromJson(JSONObject(raw))
    }

    internal fun toJson(plan: WatchWorkoutPlan): JSONObject = JSONObject().apply {
        put("version", 1); put("revisionId", plan.revisionId); put("activity", plan.activity)
        put("stages", JSONArray().apply { plan.stages.forEach { stage -> put(JSONObject().apply {
            put("label", stage.label); put("durationMillis", stage.durationMillis); put("distanceMeters", stage.distanceMeters)
        }) } })
    }

    internal fun fromJson(j: JSONObject): WatchWorkoutPlan {
        require(j.strictLong("version") == 1L) { "Unsupported workout plan version." }
        val stages = j.getJSONArray("stages")
        require(stages.length() in 1..128)
        return WatchWorkoutPlans.validate(WatchWorkoutPlan(j.getString("revisionId"), j.getString("activity"),
            List(stages.length()) { index -> stages.getJSONObject(index).let {
                WatchWorkoutStage(it.getString("label"), if (it.isNull("durationMillis")) null else it.strictLong("durationMillis"),
                    it.doubleOrNull("distanceMeters"))
            } }))
    }
}

/** Uses the canonical watch DB: workout deletion cascades to execution atomically. */
class WatchWorkoutPlayerStore(private val store: WatchStore) {
    fun load(sessionId: String): WatchWorkoutExecution? = store.readableDatabase.query(
        "workout_execution", arrayOf("payload"), "session_id = ?", arrayOf(sessionId), null, null, null,
    ).use { cursor -> if (cursor.moveToFirst()) decode(JSONObject(cursor.getString(0))) else null }

    fun save(value: WatchWorkoutExecution) {
        require(value.sessionId.isNotBlank())
        val db = store.writableDatabase
        val values = ContentValues().apply { put("session_id", value.sessionId); put("payload", encode(value).toString()) }
        db.beginTransaction()
        try {
            if (db.update("workout_execution", values, "session_id = ?", arrayOf(value.sessionId)) == 0) {
                db.insertOrThrow("workout_execution", null, values)
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun encode(e: WatchWorkoutExecution) = JSONObject().apply {
        put("version", 1); put("sessionId", e.sessionId); put("plan", e.plan?.let(WatchWorkoutPlanCodec::toJson))
        put("stageIndex", e.stageIndex); put("stageStartActiveMillis", e.stageStartActiveMillis)
        put("stageStartDistanceMeters", e.stageStartDistanceMeters); put("lastActiveMillis", e.lastActiveMillis)
        put("lastDistanceMeters", e.lastDistanceMeters); put("paused", e.paused); put("ended", e.ended)
        put("lapDistanceBaselineMeters", e.lapDistanceBaselineMeters)
        put("autoLapDistanceMeters", e.autoLapDistanceMeters); put("autoLapBaselineMeters", e.autoLapBaselineMeters)
        put("warning", e.warning); put("transitionSequence", e.transitionSequence)
        put("laps", JSONArray().apply { e.laps.forEach { lap -> put(JSONObject().apply {
            put("number", lap.number); put("activeMillis", lap.activeMillis); put("distanceMeters", lap.distanceMeters)
            put("endActiveMillis", lap.endActiveMillis); put("endDistanceMeters", lap.endDistanceMeters)
            put("source", lap.source)
        }) } })
        put("events", JSONArray().apply { e.events.forEach { event -> put(JSONObject().apply {
            put("stageIndex", event.stageIndex); put("reason", event.reason); put("activeMillis", event.activeMillis)
            put("distanceMeters", event.distanceMeters)
        }) } })
    }

    private fun decode(j: JSONObject): WatchWorkoutExecution {
        require(j.getInt("version") == 1)
        val laps = j.getJSONArray("laps"); val events = j.getJSONArray("events")
        require(laps.length() <= 1_000 && events.length() <= 128)
        return WatchWorkoutExecution(
            sessionId = j.getString("sessionId"), plan = if (j.isNull("plan")) null else WatchWorkoutPlanCodec.fromJson(j.getJSONObject("plan")),
            stageIndex = j.getInt("stageIndex"), stageStartActiveMillis = j.getLong("stageStartActiveMillis"),
            stageStartDistanceMeters = j.doubleOrNull("stageStartDistanceMeters"), lastActiveMillis = j.getLong("lastActiveMillis"),
            lastDistanceMeters = j.doubleOrNull("lastDistanceMeters"), paused = j.getBoolean("paused"), ended = j.getBoolean("ended"),
            lapDistanceBaselineMeters = j.doubleOrNull("lapDistanceBaselineMeters"),
            autoLapDistanceMeters = j.doubleOrNull("autoLapDistanceMeters"),
            autoLapBaselineMeters = j.doubleOrNull("autoLapBaselineMeters"),
            warning = if (j.isNull("warning")) null else j.getString("warning"), transitionSequence = j.getLong("transitionSequence"),
            laps = List(laps.length()) { i -> laps.getJSONObject(i).let {
                WatchPlayerLap(it.getInt("number"), it.getLong("activeMillis"), it.doubleOrNull("distanceMeters"),
                    it.getLong("endActiveMillis"), it.doubleOrNull("endDistanceMeters"), it.optString("source", "manual"))
            } },
            events = List(events.length()) { i -> events.getJSONObject(i).let {
                WatchStageEvent(it.getInt("stageIndex"), it.getString("reason"), it.getLong("activeMillis"), it.doubleOrNull("distanceMeters"))
            } },
        ).also {
            require(it.stageIndex in 0..(it.plan?.stages?.size ?: 0))
            require(it.lastActiveMillis >= it.stageStartActiveMillis && it.stageStartActiveMillis >= 0)
            require(it.transitionSequence >= 0)
            require(it.autoLapDistanceMeters == null || it.autoLapDistanceMeters in 100.0..100_000.0)
            require(it.laps.all { lap -> lap.source in setOf("manual", "auto_distance") })
        }
    }
}

private fun JSONObject.strictLong(key: String): Long {
    val raw = get(key)
    require(raw is Number) { "$key must be a number." }
    val value = raw.toDouble()
    require(value.isFinite() && value >= 0 && value <= 9_007_199_254_740_991.0 && value == raw.toLong().toDouble()) {
        "$key must be a nonnegative whole number."
    }
    return raw.toLong()
}
private fun JSONObject.doubleOrNull(key: String): Double? = if (isNull(key)) null else get(key).let { raw ->
    require(raw is Number) { "$key must be a number." }
    raw.toDouble().also { require(it.isFinite() && it >= 0) }
}
