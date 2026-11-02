package com.neuron.fitness.workout

import android.content.ContentValues
import org.json.JSONArray
import org.json.JSONObject

object PhoneWorkoutPlanCodec {
  fun decode(raw: String): PhonePlayerPlan {
    require(raw.length <= 65_536) { "Workout outline is too large." }
    val j = JSONObject(raw)
    require(j.getInt("version") == 1) { "Unsupported phone outline version." }
    val stages = j.getJSONArray("stages")
    require(stages.length() in 1..128)
    return PhoneWorkoutPlayer.validate(PhonePlayerPlan(j.getString("revisionId"), j.getString("outlineId"),
      j.getString("title"), j.getString("activity"), List(stages.length()) { i ->
        val s = stages.getJSONObject(i)
        PhonePlayerStage(s.getString("id"), s.getString("title"), s.getString("rule"),
          s.longOrNull("durationMs"), s.doubleOrNull("distanceMeters"))
      }))
  }
  fun encode(p: PhonePlayerPlan): JSONObject = JSONObject().apply {
    PhoneWorkoutPlayer.validate(p)
    put("version", 1); put("revisionId", p.revisionId); put("outlineId", p.outlineId)
    put("title", p.title); put("activity", p.activity)
    put("stages", JSONArray().apply { p.stages.forEach { s -> put(JSONObject().apply {
      put("id", s.id); put("title", s.title); put("rule", s.rule)
      put("durationMs", s.durationMs ?: JSONObject.NULL); put("distanceMeters", s.distanceMeters ?: JSONObject.NULL)
    }) } })
  }
}

/** Separate table in the native safety database. Ordinary route-buffer draining never deletes execution. */
class PhoneWorkoutPlayerStore(private val locationStore: WorkoutLocationStore) {
  fun load(sessionId: String): PhonePlayerExecution? = locationStore.readableDatabase.query(
    "workout_execution", arrayOf("payload"), "session_id = ?", arrayOf(sessionId), null, null, null, "1",
  ).use { cursor -> if (cursor.moveToFirst()) decode(cursor.getString(0)) else null }

  fun save(e: PhonePlayerExecution) {
    val payload = encode(e)
    require(payload.length <= 1_048_576) { "Execution storage limit reached; recording remains separate." }
    val db = locationStore.writableDatabase
    db.beginTransaction()
    try {
      val values = ContentValues().apply { put("session_id", e.sessionId); put("payload", payload) }
      if (db.update("workout_execution", values, "session_id = ?", arrayOf(e.sessionId)) == 0) {
        db.insertOrThrow("workout_execution", null, values)
      }
      db.setTransactionSuccessful()
    } finally { db.endTransaction() }
  }

  fun delete(sessionId: String) = locationStore.writableDatabase.delete("workout_execution", "session_id = ?", arrayOf(sessionId))

  fun encode(e: PhonePlayerExecution): String = JSONObject().apply {
    put("version", 1); put("sessionId", e.sessionId); put("startedAtMs", e.startedAtMs)
    put("plan", e.plan?.let(PhoneWorkoutPlanCodec::encode) ?: JSONObject.NULL)
    put("stageIndex", e.stageIndex); put("stageStartActiveMs", e.stageStartActiveMs)
    put("stageStartMeasuredMeters", e.stageStartMeasuredMeters); put("lastActiveMs", e.lastActiveMs)
    put("measuredMeters", e.measuredMeters); put("stageDistanceContinuous", e.stageDistanceContinuous)
    put("lapDistanceContinuous", e.lapDistanceContinuous); put("lastSequence", e.lastSequence)
    put("transitionGeneration", e.transitionGeneration); put("paused", e.paused); put("ended", e.ended)
    put("warning", e.warning ?: JSONObject.NULL)
    put("lastFix", e.lastFix?.let { f -> JSONObject().apply {
      put("sequence", f.sequence); put("atMs", f.atMs); put("latitude", f.latitude); put("longitude", f.longitude)
      put("accuracyMeters", f.accuracyMeters ?: JSONObject.NULL)
    } } ?: JSONObject.NULL)
    put("laps", JSONArray().apply { e.laps.forEach { l -> put(JSONObject().apply {
      put("number", l.number); put("activeMs", l.activeMs); put("distanceMeters", l.distanceMeters ?: JSONObject.NULL)
      put("endActiveMs", l.endActiveMs); put("endMeasuredMeters", l.endMeasuredMeters)
    }) } })
    put("events", JSONArray().apply { e.events.forEach { event -> put(JSONObject().apply {
      put("stageIndex", event.stageIndex); put("reason", event.reason); put("activeMs", event.activeMs)
    }) } })
  }.toString()

  private fun decode(raw: String): PhonePlayerExecution {
    require(raw.length <= 1_048_576)
    val j = JSONObject(raw)
    require(j.getInt("version") == 1)
    val laps = j.getJSONArray("laps"); val events = j.getJSONArray("events")
    require(laps.length() <= 1_000 && events.length() <= 128)
    val e = PhonePlayerExecution(j.getString("sessionId"), j.strictLong("startedAtMs"),
      if (j.isNull("plan")) null else PhoneWorkoutPlanCodec.decode(j.getJSONObject("plan").toString()),
      stageIndex = j.getInt("stageIndex"), stageStartActiveMs = j.strictLong("stageStartActiveMs"),
      stageStartMeasuredMeters = j.getDouble("stageStartMeasuredMeters"), lastActiveMs = j.strictLong("lastActiveMs"),
      measuredMeters = j.getDouble("measuredMeters"), stageDistanceContinuous = j.getBoolean("stageDistanceContinuous"),
      lapDistanceContinuous = j.getBoolean("lapDistanceContinuous"), lastSequence = j.getLong("lastSequence"),
      transitionGeneration = j.strictLong("transitionGeneration"), paused = j.getBoolean("paused"), ended = j.getBoolean("ended"),
      warning = if (j.isNull("warning")) null else j.getString("warning"),
      lastFix = if (j.isNull("lastFix")) null else j.getJSONObject("lastFix").let { f -> PhonePlayerFix(
        f.strictLong("sequence"), f.strictLong("atMs"), f.getDouble("latitude"), f.getDouble("longitude"), f.doubleOrNull("accuracyMeters")) },
      laps = List(laps.length()) { i -> laps.getJSONObject(i).let { l -> PhonePlayerLap(l.getInt("number"),
        l.strictLong("activeMs"), l.doubleOrNull("distanceMeters"), l.strictLong("endActiveMs"), l.getDouble("endMeasuredMeters")) } },
      events = List(events.length()) { i -> events.getJSONObject(i).let { event -> PhonePlayerEvent(
        event.getInt("stageIndex"), event.getString("reason"), event.strictLong("activeMs")) } })
    require(e.stageIndex in 0..(e.plan?.stages?.size ?: 0) && e.lastActiveMs >= e.stageStartActiveMs)
    require(e.measuredMeters.isFinite() && e.measuredMeters >= 0 && e.stageStartMeasuredMeters in 0.0..e.measuredMeters)
    return e
  }
}

private fun JSONObject.strictLong(key: String): Long {
  val raw = get(key)
  require(raw is Number) { "$key must be a number." }
  val value = raw.toDouble()
  require(value.isFinite() && value in 0.0..9_007_199_254_740_991.0 && value == raw.toLong().toDouble())
  return raw.toLong()
}
private fun JSONObject.longOrNull(key: String): Long? = if (isNull(key)) null else strictLong(key)
private fun JSONObject.doubleOrNull(key: String): Double? = if (isNull(key)) null else get(key).let { value ->
  require(value is Number)
  value.toDouble().also { require(it.isFinite() && it >= 0) }
}
