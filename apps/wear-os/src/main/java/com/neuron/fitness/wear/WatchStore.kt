package com.neuron.fitness.wear

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONObject

/** App-private, transactional snapshots plus idempotent measured samples. No cloud dependency. */
class WatchStore(context: Context) : SQLiteOpenHelper(context.applicationContext, "neuron-watch.db", null, 2) {
    override fun onConfigure(db: SQLiteDatabase) {
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, terminal INTEGER NOT NULL, payload TEXT NOT NULL)")
        db.execSQL("CREATE TABLE samples (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, metric TEXT NOT NULL, source_time_ms INTEGER NOT NULL, at_ms INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY(session_id, metric, source_time_ms))")
        db.execSQL("CREATE INDEX sessions_started ON sessions(started_at DESC)")
        createExecutionTable(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        check(oldVersion == 1 && newVersion == 2) { "Unsupported watch database upgrade $oldVersion → $newVersion" }
        createExecutionTable(db)
    }

    private fun createExecutionTable(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE workout_execution (session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, payload TEXT NOT NULL)")
    }

    @Synchronized fun save(session: WatchSession) = saveUpdate(session, emptyList())

    @Synchronized fun saveUpdate(session: WatchSession, samples: List<WatchMetricSample>) {
        require(session.id.isNotBlank())
        val values = ContentValues().apply {
            put("id", session.id)
            put("started_at", session.startedAtMs)
            put("terminal", if (session.terminal) 1 else 0)
            put("payload", encode(session).toString())
        }
        val db = writableDatabase
        db.beginTransaction()
        try {
            // UPDATE keeps sample foreign keys intact (REPLACE would delete them).
            if (db.update("sessions", values, "id = ?", arrayOf(session.id)) == 0) {
                db.insertOrThrow("sessions", null, values)
            }
            insertSamples(db, session.id, samples)
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    @Synchronized fun saveSamples(sessionId: String, samples: List<WatchMetricSample>) {
        if (samples.isEmpty()) return
        val db = writableDatabase
        db.beginTransaction()
        try {
            insertSamples(db, sessionId, samples)
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    private fun insertSamples(db: SQLiteDatabase, sessionId: String, samples: List<WatchMetricSample>) {
        if (samples.isEmpty()) return
        // Bind one statement for the whole provider batch. The surrounding
        // transaction and replay identity are unchanged; no sample is deferred.
        db.compileStatement("INSERT OR IGNORE INTO samples(session_id, metric, source_time_ms, at_ms, value) VALUES (?, ?, ?, ?, ?)").use { insert ->
            for (sample in samples) {
                if (sample.metric.isBlank() || sample.atMs < 0 || sample.sourceTimeMs < 0 || validWatchMeasurement(sample.value) == null) continue
                insert.bindString(1, sessionId)
                insert.bindString(2, sample.metric)
                insert.bindLong(3, sample.sourceTimeMs)
                insert.bindLong(4, sample.atMs)
                insert.bindDouble(5, sample.value)
                insert.executeInsert()
            }
        }
    }

    fun active(): WatchSession? = query("terminal = 0", 1).firstOrNull()
    fun latest(): WatchSession? = query(null, 1).firstOrNull()
    fun history(before: WatchHistoryCursor? = null, limit: Int = 21): List<WatchSession> {
        require(limit in 1..100)
        val selection = if (before == null) "terminal = 1" else
            "terminal = 1 AND (started_at < ? OR (started_at = ? AND id < ?))"
        val args = before?.let { arrayOf(it.startedAtMs.toString(), it.startedAtMs.toString(), it.id) }
        return readableDatabase.query("sessions", arrayOf("payload"), selection, args, null, null,
            "started_at DESC, id DESC", limit.toString()).use { cursor ->
            buildList { while (cursor.moveToNext()) add(decode(JSONObject(cursor.getString(0)))) }
        }
    }

    fun get(id: String): WatchSession? = readableDatabase.query("sessions", arrayOf("payload"),
        "id = ?", arrayOf(id), null, null, null, "1").use { cursor ->
        if (cursor.moveToFirst()) decode(JSONObject(cursor.getString(0))) else null
    }

    /** Bounded view for analysis. The caller must disclose [WatchSamplePage.truncated]. */
    @Synchronized fun readSamples(id: String, limit: Int = MAX_SAMPLE_READ): WatchSamplePage {
        require(limit in 1..MAX_SAMPLE_READ) { "Sample limit must be between 1 and $MAX_SAMPLE_READ" }
        val db = readableDatabase
        db.beginTransactionNonExclusive()
        try {
            val result = readSamplePage(db, id, limit)
            db.setTransactionSuccessful()
            return result
        } finally { db.endTransaction() }
    }

    /** Export observes one committed session/sample snapshot and never silently truncates. */
    @Synchronized fun readTerminalSnapshot(id: String, maxSamples: Int = MAX_SAMPLE_READ): WatchSessionSnapshot {
        require(maxSamples in 1..MAX_SAMPLE_READ) { "Sample limit must be between 1 and $MAX_SAMPLE_READ" }
        val db = readableDatabase
        db.beginTransactionNonExclusive()
        try {
            val session = db.query("sessions", arrayOf("payload", "terminal"), "id = ?", arrayOf(id),
                null, null, null, "1").use { cursor ->
                check(cursor.moveToFirst()) { "This saved workout is no longer available." }
                val saved = decode(JSONObject(cursor.getString(0)))
                check(cursor.getInt(1) == 1 && saved.terminal) { "Finish and save this workout before exporting it." }
                saved
            }
            val page = readSamplePage(db, id, maxSamples)
            check(!page.truncated) { "This workout exceeds the current $maxSamples-sample export limit. No partial archive was created." }
            val execution = WatchWorkoutPlayerStore(this).load(id)
            db.setTransactionSuccessful()
            return WatchSessionSnapshot(session, page.samples, execution)
        } finally { db.endTransaction() }
    }

    /**
     * The caller supplies its current in-memory recording/save-failure ID as an
     * additional guard. SQLite rechecks persisted terminal state under the same
     * transaction as deletion; a stale history view cannot delete a resumed row.
     */
    @Synchronized fun deleteTerminal(id: String, protectedSessionId: String? = null): Boolean {
        if (id == protectedSessionId) return false
        val db = writableDatabase
        db.beginTransaction()
        try {
            val deletable = db.query("sessions", arrayOf("payload", "terminal"), "id = ?", arrayOf(id),
                null, null, null, "1").use { cursor ->
                cursor.moveToFirst() && cursor.getInt(1) == 1 && decode(JSONObject(cursor.getString(0))).terminal
            }
            val deleted = deletable && db.delete("sessions", "id = ? AND terminal = 1", arrayOf(id)) == 1
            // Foreign-key cascades remove only this session's samples/execution.
            // A failed child delete rolls the entire transaction back.
            db.setTransactionSuccessful()
            return deleted
        } finally { db.endTransaction() }
    }

    private fun readSamplePage(db: SQLiteDatabase, id: String, limit: Int): WatchSamplePage {
        val total = db.rawQuery("SELECT COUNT(*) FROM samples WHERE session_id = ?", arrayOf(id)).use {
            it.moveToFirst()
            it.getLong(0)
        }
        // The existing composite primary key supplies this order without a
        // second large index. Provider time orders each metric independently.
        val samples = db.query("samples", arrayOf("metric", "at_ms", "value", "source_time_ms"),
            "session_id = ?", arrayOf(id), null, null, "metric ASC, source_time_ms ASC", limit.toString()).use { cursor ->
            buildList {
                while (cursor.moveToNext()) add(WatchMetricSample(cursor.getString(0), cursor.getLong(1),
                    cursor.getDouble(2), cursor.getLong(3)))
            }
        }
        return WatchSamplePage(samples, total, total > samples.size)
    }

    private fun query(selection: String?, limit: Int): List<WatchSession> =
        readableDatabase.query("sessions", arrayOf("payload"), selection, null, null, null,
            "started_at DESC", limit.toString()).use { cursor ->
            buildList { while (cursor.moveToNext()) add(decode(JSONObject(cursor.getString(0)))) }
        }

    private fun encode(s: WatchSession) = JSONObject().apply {
        put("id", s.id); put("activity", s.activity); put("startedAtMs", s.startedAtMs)
        put("state", s.state); put("activeMillis", s.activeMillis); put("updatedAtMs", s.updatedAtMs)
        put("endedAtMs", s.endedAtMs); put("error", s.error); put("steps", s.steps)
        put("heartRateAtMs", s.heartRateAtMs); put("cadenceAtMs", s.cadenceAtMs); put("speedAtMs", s.speedAtMs)
        put("supportedMetrics", s.supportedMetrics); put("gpsEnabled", s.gpsEnabled)
        put("dynamicsAtMs", s.dynamicsAtMs)
        mapOf("distanceMeters" to s.distanceMeters, "heartRateBpm" to s.heartRateBpm,
            "cadenceSpm" to s.cadenceSpm, "speedMps" to s.speedMps,
            "caloriesKcal" to s.caloriesKcal, "elevationMeters" to s.elevationMeters,
            "strideLengthMeters" to s.strideLengthMeters, "groundContactMillis" to s.groundContactMillis,
            "verticalOscillationMeters" to s.verticalOscillationMeters, "verticalRatio" to s.verticalRatio
        ).forEach { (key, value) -> put(key, validWatchMeasurement(value)) }
    }

    private fun decode(j: JSONObject) = WatchSession(
        id = j.getString("id"), activity = j.getString("activity"), startedAtMs = j.getLong("startedAtMs"),
        state = j.getString("state"), activeMillis = j.getLong("activeMillis"),
        distanceMeters = j.number("distanceMeters"), heartRateBpm = j.number("heartRateBpm"),
        steps = j.longOrNull("steps"), cadenceSpm = j.number("cadenceSpm"), speedMps = j.number("speedMps"),
        caloriesKcal = j.number("caloriesKcal"), elevationMeters = j.number("elevationMeters"),
        updatedAtMs = j.getLong("updatedAtMs"), endedAtMs = j.longOrNull("endedAtMs"),
        error = if (j.isNull("error")) null else j.getString("error"),
        heartRateAtMs = j.longOrNull("heartRateAtMs"), cadenceAtMs = j.longOrNull("cadenceAtMs"),
        speedAtMs = j.longOrNull("speedAtMs"), supportedMetrics = j.optString("supportedMetrics", ""),
        gpsEnabled = j.optBoolean("gpsEnabled", false),
        strideLengthMeters = j.number("strideLengthMeters"), groundContactMillis = j.number("groundContactMillis"),
        verticalOscillationMeters = j.number("verticalOscillationMeters"), verticalRatio = j.number("verticalRatio"),
        dynamicsAtMs = j.longOrNull("dynamicsAtMs"),
    )

    private fun JSONObject.longOrNull(key: String): Long? = if (isNull(key)) null else getLong(key)
    private fun JSONObject.number(key: String): Double? = if (isNull(key)) null else validWatchMeasurement(getDouble(key))

    companion object {
        const val MAX_SAMPLE_READ = 100_000
    }
}

data class WatchSamplePage(val samples: List<WatchMetricSample>, val totalCount: Long, val truncated: Boolean)
data class WatchSessionSnapshot(val session: WatchSession, val samples: List<WatchMetricSample>, val execution: WatchWorkoutExecution? = null)
data class WatchHistoryCursor(val startedAtMs: Long, val id: String)
