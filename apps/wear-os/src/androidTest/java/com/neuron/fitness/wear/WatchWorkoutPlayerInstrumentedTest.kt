package com.neuron.fitness.wear

import android.content.Context
import android.content.ContextWrapper
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.Assert.*
import java.io.File
import java.util.UUID

class WatchWorkoutPlayerInstrumentedTest {
    private lateinit var context: PlayerTestContext
    private lateinit var store: WatchStore
    private lateinit var playerStore: WatchWorkoutPlayerStore

    @Before fun setUp() {
        context = PlayerTestContext(InstrumentationRegistry.getInstrumentation().targetContext)
        store = WatchStore(context)
        playerStore = WatchWorkoutPlayerStore(store)
        store.save(WatchSession("player-test", "running", 1_000, "active", updatedAtMs = 1_000))
    }

    @After fun tearDown() {
        store.close()
        context.removeDatabase()
    }

    @Test fun immutablePlanStageCheckpointAndLapsSurviveReopening() {
        val plan = WatchWorkoutPlans.intervals("running", 0, 10, 5, 2, 0)
        var execution = WatchWorkoutPlayer.update(WatchWorkoutPlayer.begin("player-test", plan), 10_000, 30.0, true, false)
        execution = WatchWorkoutPlayer.markLap(execution)
        playerStore.save(execution)
        store.close()
        store = WatchStore(context)
        playerStore = WatchWorkoutPlayerStore(store)
        val restored = playerStore.load("player-test")!!
        assertEquals(execution, restored)
        assertEquals(1, restored.stageIndex)
        assertEquals(1, restored.lapCount)
        assertEquals(restored, WatchWorkoutPlayer.update(restored, 10_000, 30.0, true, false))
    }

    @Test fun failedExecutionCommitRetainsPreviousStageForRetry() {
        val initial = WatchWorkoutPlayer.begin("player-test", WatchWorkoutPlans.intervals("running", 0, 10, 0, 2, 0))
        playerStore.save(initial)
        store.writableDatabase.execSQL("""
            CREATE TRIGGER fail_player_update BEFORE UPDATE ON workout_execution
            BEGIN SELECT RAISE(ABORT, 'Injected execution failure'); END
        """.trimIndent())
        val next = WatchWorkoutPlayer.update(initial, 10_000, 20.0, true, false)
        assertThrows(SQLiteException::class.java) { playerStore.save(next) }
        assertEquals(initial, playerStore.load("player-test"))
        store.writableDatabase.execSQL("DROP TRIGGER fail_player_update")
        playerStore.save(next)
        assertEquals(next, playerStore.load("player-test"))
    }

    @Test fun missingLapBaselineSurvivesReloadAndLegacyRowsStayConservative() {
        var execution = WatchWorkoutPlayer.update(WatchWorkoutPlayer.begin("player-test", null), 1_000, null, true, false)
        execution = WatchWorkoutPlayer.update(execution, 2_000, 20.0, true, false)
        playerStore.save(execution)
        assertNull(WatchWorkoutPlayer.markLap(playerStore.load("player-test")!!).laps.single().distanceMeters)
        val payload = store.readableDatabase.rawQuery("SELECT payload FROM workout_execution", null).use {
            assertTrue(it.moveToFirst()); org.json.JSONObject(it.getString(0))
        }
        payload.remove("lapDistanceBaselineMeters")
        store.writableDatabase.execSQL("UPDATE workout_execution SET payload = ?", arrayOf(payload.toString()))
        assertNull(playerStore.load("player-test")!!.lapDistanceBaselineMeters)
    }

    @Test fun planCodecKeepsUnitsAndRejectsTruncatingOrOversizedInput() {
        val plan = WatchWorkoutPlan("plan-revision", "running", listOf(
            WatchWorkoutStage("Distance", distanceMeters = 200.5), WatchWorkoutStage("Time", durationMillis = 30_000),
        ))
        assertEquals(plan, WatchWorkoutPlanCodec.decode(WatchWorkoutPlanCodec.encode(plan)))
        val encoded = WatchWorkoutPlanCodec.encode(plan)
        assertThrows(IllegalArgumentException::class.java) {
            WatchWorkoutPlanCodec.decode(encoded.replace("30000", "30000.5"))
        }
        assertThrows(IllegalArgumentException::class.java) {
            WatchWorkoutPlanCodec.decode(encoded.replace("200.5", "\"200.5\""))
        }
        assertThrows(IllegalArgumentException::class.java) { WatchWorkoutPlanCodec.decode(" ".repeat(65_537)) }
    }

    @Test fun autoLapPreferencesSourcesAndGapBaselinesSurviveReopening() {
        var execution = WatchWorkoutPlayer.begin("player-test", null, 500.0)
        execution = WatchWorkoutPlayer.update(execution, 10_000, 520.0, true, false)
        execution = WatchWorkoutPlayer.update(execution, 11_000, null, true, false)
        playerStore.save(execution)
        store.close()
        store = WatchStore(context); playerStore = WatchWorkoutPlayerStore(store)
        val restored = playerStore.load("player-test")!!
        assertEquals(execution, restored)
        assertEquals("auto_distance", restored.laps.single().source)
        assertNull(restored.autoLapBaselineMeters)
        val fresh = WatchWorkoutPlayer.update(restored, 12_000, 1_200.0, true, false)
        assertEquals(1, fresh.lapCount)
        assertEquals(2, WatchWorkoutPlayer.update(fresh, 13_000, 1_700.0, true, false).lapCount)
    }

    @Test fun terminalSnapshotKeepsExecutionCheckpointWithoutPretendingItIsFinal() {
        val checkpoint = WatchWorkoutPlayer.update(WatchWorkoutPlayer.begin("player-test", null, 500.0), 1_000, 20.0, true, false)
        playerStore.save(checkpoint)
        store.save(store.get("player-test")!!.copy(state = "completed", activeMillis = 2_000, endedAtMs = 3_000))
        val snapshot = store.readTerminalSnapshot("player-test")
        assertEquals(checkpoint, snapshot.execution)
        assertFalse(snapshot.execution!!.ended)
        assertEquals(2_000L, snapshot.session.activeMillis)
    }

    @Test fun legacyLapRowsDefaultToManualWithAutoLapsOff() {
        val execution = WatchWorkoutPlayer.markLap(WatchWorkoutPlayer.update(WatchWorkoutPlayer.begin("player-test", null), 1_000, 20.0, true, false))
        playerStore.save(execution)
        val raw = store.readableDatabase.rawQuery("SELECT payload FROM workout_execution", null).use {
            assertTrue(it.moveToFirst()); org.json.JSONObject(it.getString(0))
        }
        raw.remove("autoLapDistanceMeters"); raw.remove("autoLapBaselineMeters")
        raw.getJSONArray("laps").getJSONObject(0).remove("source")
        store.writableDatabase.execSQL("UPDATE workout_execution SET payload = ?", arrayOf(raw.toString()))
        val restored = playerStore.load("player-test")!!
        assertNull(restored.autoLapDistanceMeters)
        assertEquals("manual", restored.laps.single().source)
    }

    private class PlayerTestContext(base: Context) : ContextWrapper(base) {
        private val directory = File(base.cacheDir, "watch-player-test-${UUID.randomUUID()}").apply { check(mkdirs()) }
        override fun getApplicationContext(): Context = this
        override fun getDatabasePath(name: String): File {
            require(name == "neuron-watch.db")
            return File(directory, name)
        }
        override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?): SQLiteDatabase =
            SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name), factory)
        override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?,
            errorHandler: DatabaseErrorHandler?): SQLiteDatabase =
            SQLiteDatabase.openOrCreateDatabase(getDatabasePath(name).path, factory, errorHandler)
        fun removeDatabase() {
            SQLiteDatabase.deleteDatabase(getDatabasePath("neuron-watch.db"))
            check(directory.delete() || !directory.exists())
        }
    }
}
