package com.neuron.fitness.wear

import org.json.JSONArray
import org.json.JSONObject

/** Explicit bounded export. v2 adds observed laps and execution without inventing a pause ledger. */
object WatchArchiveCodec {
    const val MAX_BYTES = 16 * 1024 * 1024
    const val MAX_SAMPLES = 100_000
    private const val MAX_SAFE = 9_007_199_254_740_991L
    private const val MAX_DATE = 8_640_000_000_000_000L
    val metricUnits = linkedMapOf(
        "heart_rate_bpm" to "bpm", "cadence_spm" to "steps/min", "speed_mps" to "m/s",
        "stride_length_meters" to "m", "ground_contact_millis" to "ms",
        "vertical_oscillation_meters" to "m", "vertical_ratio" to "ratio",
    )

    fun encode(session: WatchSession, samples: List<WatchMetricSample>, deviceId: String, appId: String,
        execution: WatchWorkoutExecution? = null, archiveVersion: Int = 2): String {
        require(archiveVersion in 1..2 && (archiveVersion == 2 || execution == null)) { "Unsupported archive version or execution downgrade." }
        fun id(value: String): String {
            require(Regex("[A-Za-z0-9._:-]{1,128}").matches(value)) { "Invalid archive identifier." }
            return value
        }
        fun integer(value: Long, max: Long = MAX_SAFE): Long {
            require(value in 0..max) { "Archive timing or counter is outside its supported range." }
            return value
        }
        fun value(number: Double?): Any {
            if (number == null) return JSONObject.NULL
            require(number.isFinite() && number >= 0 && number <= MAX_SAFE.toDouble()) { "Invalid archive measurement." }
            return number
        }
        require(session.terminal && session.endedAtMs != null) { "Only ended workouts can be exported." }
        require(session.activity in setOf("running", "walking", "cycling")) { "Unsupported activity." }
        require(samples.size <= MAX_SAMPLES) { "Workout exceeds the export sample limit. No partial export was created." }
        require(samples.all { it.metric in metricUnits }) { "Workout contains unsupported sensor data; export was not truncated." }
        val executionJson = execution?.let { e ->
            require(e.sessionId == session.id && e.lastActiveMillis in 0..session.activeMillis) { "Execution does not match the saved workout." }
            val plan = e.plan?.let(WatchWorkoutPlans::validate)
            require(plan == null || plan.activity == session.activity) { "Plan activity does not match." }
            require(e.stageIndex in 0..(plan?.stages?.size ?: 0) && e.events.size == e.stageIndex) { "Invalid stage checkpoint." }
            require(e.laps.size <= 1_000) { "Too many laps." }
            e.autoLapDistanceMeters?.let { require(it.isFinite() && it in 1.0..100_000.0) { "Invalid auto-lap target." } }
            var lastLapTime = 0L
            val laps = JSONArray().apply { e.laps.forEachIndexed { index, lap ->
                require(lap.number == index + 1 && lap.source in setOf("manual", "auto_distance")) { "Invalid lap order/source." }
                require(lap.endActiveMillis > lastLapTime && lap.endActiveMillis <= e.lastActiveMillis &&
                    lap.activeMillis == lap.endActiveMillis - lastLapTime) { "Inconsistent lap timing." }
                lastLapTime = lap.endActiveMillis
                put(JSONObject().apply {
                    put("number", lap.number); put("source", lap.source); put("activeMillis", integer(lap.activeMillis))
                    put("distanceMeters", value(lap.distanceMeters)); put("endActiveMillis", integer(lap.endActiveMillis))
                    put("endDistanceMeters", value(lap.endDistanceMeters))
                })
            } }
            var lastEventTime = 0L
            val events = JSONArray().apply { e.events.forEachIndexed { index, event ->
                require(event.stageIndex == index && event.reason in setOf("target", "manual_skip") &&
                    event.activeMillis in lastEventTime..e.lastActiveMillis) { "Invalid stage event." }
                lastEventTime = event.activeMillis
                put(JSONObject().apply {
                    put("stageIndex", event.stageIndex); put("reason", event.reason)
                    put("activeMillis", integer(event.activeMillis)); put("distanceMeters", value(event.distanceMeters))
                })
            } }
            JSONObject().apply {
                put("version", 1); put("state", if (e.ended) "ended" else "checkpoint")
                put("activeMillis", integer(e.lastActiveMillis)); put("distanceMeters", value(e.lastDistanceMeters))
                put("stageIndex", e.stageIndex); put("autoLapDistanceMeters", value(e.autoLapDistanceMeters))
                put("plan", plan?.let { p -> JSONObject().apply {
                    put("revisionId", p.revisionId); put("activity", p.activity)
                    put("stages", JSONArray().apply { p.stages.forEach { stage -> put(JSONObject().apply {
                        put("label", stage.label); put("durationMillis", stage.durationMillis?.let { integer(it) } ?: JSONObject.NULL)
                        put("distanceMeters", value(stage.distanceMeters))
                    }) } })
                } } ?: JSONObject.NULL)
                put("laps", laps); put("events", events)
            }
        }
        val streams = JSONArray()
        for ((metric, points) in samples.groupBy { it.metric }.toSortedMap()) {
            var previous = -1L
            val pointsJson = JSONArray()
            for (sample in points.sortedBy { it.sourceTimeMs }) {
                require(sample.sourceTimeMs > previous) { "Duplicate sample identity." }
                previous = integer(sample.sourceTimeMs)
                pointsJson.put(JSONObject().apply {
                    put("atMs", integer(sample.atMs, MAX_DATE))
                    put("sourceTimeMs", sample.sourceTimeMs)
                    put("value", value(sample.value))
                    put("quality", "unclassified")
                })
            }
            streams.put(JSONObject().apply {
                put("metric", metric); put("unit", metricUnits.getValue(metric)); put("samples", pointsJson)
            })
        }
        val encoded = JSONObject().apply {
            put("format", "neuron.watch-archive"); put("version", archiveVersion)
            put("source", JSONObject().apply {
                put("deviceId", id(deviceId)); put("platform", "wear-os"); put("appId", id(appId))
            })
            put("session", JSONObject().apply {
                put("id", id(session.id)); put("activity", session.activity); put("state", session.state)
                put("startedAtMs", integer(session.startedAtMs, MAX_DATE))
                put("endedAtMs", integer(requireNotNull(session.endedAtMs), MAX_DATE))
                put("activeMillis", integer(session.activeMillis)); put("distanceMeters", value(session.distanceMeters))
                put("steps", session.steps?.let { integer(it) } ?: JSONObject.NULL)
                put("caloriesKcal", value(session.caloriesKcal)); put("elevationMeters", value(session.elevationMeters))
                put("gpsEnabled", session.gpsEnabled)
            })
            put("streams", streams)
            if (archiveVersion == 2) put("execution", executionJson ?: JSONObject.NULL)
        }.toString()
        require(encoded.toByteArray(Charsets.UTF_8).size <= MAX_BYTES) { "Archive exceeds 16 MiB. No partial export was created." }
        return encoded
    }
}
