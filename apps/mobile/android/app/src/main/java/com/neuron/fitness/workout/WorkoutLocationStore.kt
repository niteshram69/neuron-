package com.neuron.fitness.workout

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.location.Location

/**
 * Native crash-safe buffer for raw points captured by the foreground service.
 *
 * The React Native layer can drain points by their monotonic [sequence] after it
 * is alive again. This database is deliberately separate from Expo SQLite: the
 * service must keep recording even if the JavaScript runtime is unavailable.
 */
class WorkoutLocationStore(context: Context) : SQLiteOpenHelper(
  context.applicationContext,
  WorkoutEngineContract.LOCATION_DATABASE_NAME,
  null,
  DATABASE_VERSION,
) {
  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """
      CREATE TABLE $TABLE_POINTS (
        session_id TEXT NOT NULL,
        sequence INTEGER NOT NULL,
        recorded_at_ms INTEGER NOT NULL,
        latitude REAL NOT NULL,
        longitude REAL NOT NULL,
        accuracy_meters REAL,
        altitude_meters REAL,
        speed_mps REAL,
        bearing_degrees REAL,
        provider TEXT,
        PRIMARY KEY (session_id, sequence)
      )
      """.trimIndent(),
    )
    db.execSQL(
      "CREATE INDEX index_workout_engine_points_session_time " +
        "ON $TABLE_POINTS(session_id, recorded_at_ms)",
    )
    createExecutionTable(db)
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    check(oldVersion == 1 && newVersion == 2) { "Unsupported native workout database upgrade." }
    createExecutionTable(db)
  }

  private fun createExecutionTable(db: SQLiteDatabase) {
    db.execSQL("CREATE TABLE workout_execution (session_id TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL)")
  }

  /**
   * Inserts and returns the exact durable payload emitted to React Native.
   * [recordedAtMs] is the recorder-sanitized timestamp, not raw
   * [Location.time], so an invalid/future GPS clock cannot inflate canonical
   * JavaScript elapsed time after the bridge drains this buffer.
   */
  @Synchronized
  fun append(
    sessionId: String,
    location: Location,
    recordedAtMs: Long,
  ): WorkoutLocationPoint {
    require(recordedAtMs > 0L) { "recordedAtMs must be positive" }
    val database = writableDatabase
    database.beginTransaction()
    try {
      val sequence = nextSequence(database, sessionId)
      val point = WorkoutLocationPoint(
        sessionId = sessionId,
        sequence = sequence,
        timestampMs = recordedAtMs,
        latitude = location.latitude,
        longitude = location.longitude,
        accuracyMeters = location.accuracyOrNull(),
        altitudeMeters = location.altitudeOrNull(),
        speedMps = location.speedOrNull(),
        bearingDegrees = location.bearingOrNull(),
        provider = location.provider,
      )
      database.insertOrThrow(TABLE_POINTS, null, point.toContentValues())
      database.setTransactionSuccessful()
      return point
    } finally {
      database.endTransaction()
    }
  }

  @Synchronized
  fun readAfter(
    sessionId: String,
    afterSequence: Long,
    limit: Int,
  ): List<WorkoutLocationPoint> {
    val safeLimit = WorkoutLocationBufferPolicy.boundedReadLimit(limit)
    val points = mutableListOf<WorkoutLocationPoint>()
    readableDatabase.query(
      TABLE_POINTS,
      POINT_COLUMNS,
      "session_id = ? AND sequence > ?",
      arrayOf(sessionId, afterSequence.toString()),
      null,
      null,
      "sequence ASC",
      safeLimit.toString(),
    ).use { cursor ->
      while (cursor.moveToNext()) {
        points += WorkoutLocationPoint(
          sessionId = cursor.getString(COLUMN_SESSION_ID),
          sequence = cursor.getLong(COLUMN_SEQUENCE),
          timestampMs = cursor.getLong(COLUMN_RECORDED_AT_MS),
          latitude = cursor.getDouble(COLUMN_LATITUDE),
          longitude = cursor.getDouble(COLUMN_LONGITUDE),
          accuracyMeters = cursor.doubleOrNull(COLUMN_ACCURACY_METERS),
          altitudeMeters = cursor.doubleOrNull(COLUMN_ALTITUDE_METERS),
          speedMps = cursor.doubleOrNull(COLUMN_SPEED_MPS),
          bearingDegrees = cursor.doubleOrNull(COLUMN_BEARING_DEGREES),
          provider = cursor.stringOrNull(COLUMN_PROVIDER),
        )
      }
    }
    return points
  }

  @Synchronized
  fun count(sessionId: String): Int {
    readableDatabase.rawQuery(
      "SELECT COUNT(*) FROM $TABLE_POINTS WHERE session_id = ?",
      arrayOf(sessionId),
    ).use { cursor ->
      return if (cursor.moveToFirst()) cursor.getInt(0) else 0
    }
  }

  /**
   * Call only after JS has durably copied the points into its canonical workout
   * store or after the completed workout has been safely uploaded.
   */
  @Synchronized
  fun clearSession(sessionId: String): Int =
    writableDatabase.delete(TABLE_POINTS, "session_id = ?", arrayOf(sessionId))

  private fun nextSequence(database: SQLiteDatabase, sessionId: String): Long {
    database.rawQuery(
      "SELECT MAX(sequence) FROM $TABLE_POINTS WHERE session_id = ?",
      arrayOf(sessionId),
    ).use { cursor ->
      val highestSequence = if (cursor.moveToFirst() && !cursor.isNull(0)) {
        cursor.getLong(0)
      } else {
        null
      }
      return WorkoutLocationBufferPolicy.nextSequenceAfter(highestSequence)
    }
  }

  private fun WorkoutLocationPoint.toContentValues() = ContentValues().apply {
    put("session_id", sessionId)
    put("sequence", sequence)
    put("recorded_at_ms", timestampMs)
    put("latitude", latitude)
    put("longitude", longitude)
    putNullableDouble("accuracy_meters", accuracyMeters)
    putNullableDouble("altitude_meters", altitudeMeters)
    putNullableDouble("speed_mps", speedMps)
    putNullableDouble("bearing_degrees", bearingDegrees)
    put("provider", provider)
  }

  private fun ContentValues.putNullableDouble(key: String, value: Double?) {
    if (value == null) putNull(key) else put(key, value)
  }

  private fun Location.accuracyOrNull(): Double? = if (hasAccuracy()) accuracy.toDouble() else null

  private fun Location.altitudeOrNull(): Double? = if (hasAltitude()) altitude else null

  private fun Location.speedOrNull(): Double? = if (hasSpeed()) speed.toDouble() else null

  private fun Location.bearingOrNull(): Double? = if (hasBearing()) bearing.toDouble() else null

  private fun android.database.Cursor.doubleOrNull(columnIndex: Int): Double? =
    if (isNull(columnIndex)) null else getDouble(columnIndex)

  private fun android.database.Cursor.stringOrNull(columnIndex: Int): String? =
    if (isNull(columnIndex)) null else getString(columnIndex)

  private companion object {
    const val DATABASE_VERSION = 2
    const val TABLE_POINTS = "workout_engine_points"

    const val COLUMN_SESSION_ID = 0
    const val COLUMN_SEQUENCE = 1
    const val COLUMN_RECORDED_AT_MS = 2
    const val COLUMN_LATITUDE = 3
    const val COLUMN_LONGITUDE = 4
    const val COLUMN_ACCURACY_METERS = 5
    const val COLUMN_ALTITUDE_METERS = 6
    const val COLUMN_SPEED_MPS = 7
    const val COLUMN_BEARING_DEGREES = 8
    const val COLUMN_PROVIDER = 9

    val POINT_COLUMNS = arrayOf(
      "session_id",
      "sequence",
      "recorded_at_ms",
      "latitude",
      "longitude",
      "accuracy_meters",
      "altitude_meters",
      "speed_mps",
      "bearing_degrees",
      "provider",
    )
  }
}

data class WorkoutLocationPoint(
  val sessionId: String,
  val sequence: Long,
  val timestampMs: Long,
  val latitude: Double,
  val longitude: Double,
  val accuracyMeters: Double?,
  val altitudeMeters: Double?,
  val speedMps: Double?,
  val bearingDegrees: Double?,
  val provider: String?,
)
