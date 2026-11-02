package com.neuron.fitness.workout

import android.content.Context
import android.content.ContextWrapper
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import android.location.Location
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.Assert.*
import java.io.File
import java.util.UUID

class PhoneWorkoutPlayerInstrumentedTest {
  private lateinit var context: IsolatedContext
  private lateinit var locations: WorkoutLocationStore
  private lateinit var player: PhoneWorkoutPlayerStore

  @Before fun setUp() {
    context = IsolatedContext(InstrumentationRegistry.getInstrumentation().targetContext)
    locations = WorkoutLocationStore(context)
    player = PhoneWorkoutPlayerStore(locations)
  }

  @After fun tearDown() { locations.close(); context.removeDatabase() }

  @Test fun versionOneMigrationPreservesRawLocationRowsAndAddsExecutionTable() {
    SQLiteDatabase.openOrCreateDatabase(context.getDatabasePath(WorkoutEngineContract.LOCATION_DATABASE_NAME), null).use { db ->
      db.execSQL("""CREATE TABLE workout_engine_points (
        session_id TEXT NOT NULL, sequence INTEGER NOT NULL, recorded_at_ms INTEGER NOT NULL,
        latitude REAL NOT NULL, longitude REAL NOT NULL, accuracy_meters REAL, altitude_meters REAL,
        speed_mps REAL, bearing_degrees REAL, provider TEXT, PRIMARY KEY(session_id, sequence))""")
      db.execSQL("INSERT INTO workout_engine_points VALUES ('legacy', 0, 2000, 12.97, 77.59, 5, NULL, NULL, NULL, 'gps')")
      db.version = 1
    }
    val point = locations.readAfter("legacy", -1, 20).single()
    assertEquals(12.97, point.latitude, .00001)
    assertEquals(2_000L, point.timestampMs)
    assertEquals(2, locations.readableDatabase.version)
    val execution = initial()
    player.save(execution)
    assertEquals(execution, player.load("session"))
    assertEquals(1, locations.count("legacy"))
  }

  @Test fun executionSurvivesReopenAndOrdinaryPointDrainUntilExplicitScopedDeletion() {
    locations.append("session", Location("gps").apply { latitude = 12.97; longitude = 77.59; accuracy = 5f }, 2_000)
    val e = PhoneWorkoutPlayer.lap(PhoneWorkoutPlayer.observe(initial(), 5_000, 1, true, false, PhonePlayerFix(0, 6_000, 12.97, 77.59, 5.0)))
    player.save(e)
    val other = PhoneWorkoutPlayer.begin("other", 1_000, null)
    player.save(other)
    locations.close()
    locations = WorkoutLocationStore(context); player = PhoneWorkoutPlayerStore(locations)
    assertEquals(e, player.load("session"))
    assertEquals(1, locations.clearSession("session"))
    assertEquals(e, player.load("session"))
    assertEquals(1, player.delete("session"))
    assertNull(player.load("session"))
    assertEquals(other, player.load("other"))
  }

  @Test fun failedStageCommitPreservesPreviousCheckpointForRetry() {
    val e = initial()
    player.save(e)
    locations.writableDatabase.execSQL("""CREATE TRIGGER fail_player_update BEFORE UPDATE ON workout_execution
      BEGIN SELECT RAISE(ABORT, 'Injected execution failure'); END""")
    val next = PhoneWorkoutPlayer.observe(e, 10_000, 1, true, false)
    assertThrows(SQLiteException::class.java) { player.save(next) }
    assertEquals(e, player.load("session"))
    locations.writableDatabase.execSQL("DROP TRIGGER fail_player_update")
    player.save(next)
    assertEquals(next, player.load("session"))
  }

  @Test fun planCodecPreservesTargetsAndRejectsFractionalTimesOrNumericStrings() {
    val p = initial().plan!!
    val encoded = PhoneWorkoutPlanCodec.encode(p).toString()
    assertEquals(p, PhoneWorkoutPlanCodec.decode(encoded))
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlanCodec.decode(encoded.replace("10000", "10000.5")) }
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlanCodec.decode(encoded.replace("10000", "\"10000\"")) }
    assertThrows(IllegalArgumentException::class.java) { PhoneWorkoutPlanCodec.decode(" ".repeat(65_537)) }
  }

  private fun initial() = PhoneWorkoutPlayer.begin("session", 1_000,
    PhonePlayerPlan("revision", "outline", "My workout", "running", listOf(PhonePlayerStage("one", "One", "duration", durationMs = 10_000))))

  private class IsolatedContext(base: Context) : ContextWrapper(base) {
    private val directory = File(base.cacheDir, "phone-player-test-${UUID.randomUUID()}").apply { check(mkdirs()) }
    override fun getApplicationContext(): Context = this
    override fun getDatabasePath(name: String): File {
      require(name == WorkoutEngineContract.LOCATION_DATABASE_NAME)
      return File(directory, name)
    }
    override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?): SQLiteDatabase =
      SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
    override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?, errorHandler: DatabaseErrorHandler?): SQLiteDatabase =
      SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).path, factory, errorHandler)
    fun removeDatabase() {
      SQLiteDatabase.deleteDatabase(getDatabasePath(WorkoutEngineContract.LOCATION_DATABASE_NAME))
      check(directory.delete() || !directory.exists())
    }
  }
}
