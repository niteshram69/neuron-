package com.neuron.fitness.wear

import android.content.Context
import android.content.ContextWrapper
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteException
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import java.util.UUID
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.assertThrows
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith

/** Real SQLite tests use a unique test-only directory; the user's database is never opened. */
@RunWith(AndroidJUnit4::class)
class WatchStoreInstrumentedTest {
    private lateinit var databaseContext: IsolatedDatabaseContext
    private lateinit var store: WatchStore

    @Before fun setUp() {
        databaseContext = IsolatedDatabaseContext(InstrumentationRegistry.getInstrumentation().targetContext)
        store = WatchStore(databaseContext)
    }

    @After fun tearDown() {
        store.close()
        databaseContext.removeTestDatabase()
    }

    @Test fun snapshotUpdatePreservesPreviouslyStoredSamples() {
        val initial = session()
        store.saveUpdate(initial, listOf(sample("heart_rate_bpm", 1000, 141.0)))
        store.save(initial.copy(activeMillis = 30_000, distanceMeters = 100.0, updatedAtMs = 31_000))

        assertEquals(1L, sampleCount())
        assertEquals(30_000L, store.active()?.activeMillis)
        assertEquals(141.0, sampleValue(), 0.0)
    }

    @Test fun replayedProviderSampleKeepsOneRowWhenWallClockChanges() {
        val initial = session()
        store.saveUpdate(initial, listOf(WatchMetricSample("heart_rate_bpm", 5_000, 141.0, sourceTimeMs = 1234)))
        store.saveUpdate(initial.copy(updatedAtMs = 65_000),
            listOf(WatchMetricSample("heart_rate_bpm", 65_000, 141.0, sourceTimeMs = 1234)))

        assertEquals(1L, sampleCount())
        store.readableDatabase.rawQuery("SELECT at_ms, source_time_ms FROM samples", null).use {
            assertTrue(it.moveToFirst())
            assertEquals(5_000L, it.getLong(0))
            assertEquals(1234L, it.getLong(1))
        }
    }

    @Test fun terminalWorkoutAndSamplesSurviveCloseAndReopen() {
        val completed = session().copy(state = "completed", endedAtMs = 61_000,
            updatedAtMs = 61_000, activeMillis = 60_000, distanceMeters = 210.0,
            heartRateBpm = 141.0, heartRateAtMs = 60_000)
        store.saveUpdate(completed, listOf(sample("heart_rate_bpm", 60_000, 141.0)))
        store.close()
        store = WatchStore(databaseContext)

        assertNull(store.active())
        assertEquals(listOf(completed), store.history())
        assertEquals(1L, sampleCount())
    }

    @Test fun historyPagesReachEveryOlderWorkoutDespiteTiesAndNewArrivals() {
        repeat(65) { index -> store.save(session().copy(id = "history-${index.toString().padStart(3, '0')}",
            startedAtMs = 1_000L + index / 3, state = "completed", endedAtMs = 61_000)) }
        val first = store.history(limit = 20)
        val boundary = first.last()
        store.save(session().copy(id = "new-arrival", startedAtMs = 90_000, state = "completed", endedAtMs = 91_000))
        assertTrue(store.deleteTerminal(boundary.id))
        val ids = first.map { it.id }.toMutableList()
        var before = WatchHistoryCursor(boundary.startedAtMs, boundary.id)
        while (true) {
            val page = store.history(before, 20)
            if (page.isEmpty()) break
            ids.addAll(page.map { it.id })
            before = page.last().let { WatchHistoryCursor(it.startedAtMs, it.id) }
        }
        assertEquals(65, ids.size)
        assertEquals(65, ids.toSet().size)
        assertFalse(ids.contains("new-arrival"))
    }

    @Test fun sampleWriteFailureRollsBackTerminalSnapshotAndEntireBatch() {
        val initial = session()
        store.saveUpdate(initial, listOf(sample("heart_rate_bpm", 1000, 141.0)))
        store.writableDatabase.execSQL("""
            CREATE TRIGGER fail_test_sample BEFORE INSERT ON samples
            WHEN NEW.metric = 'test_write_failure'
            BEGIN SELECT RAISE(ABORT, 'Injected test write failure'); END
        """.trimIndent())
        try {
            store.saveUpdate(initial.copy(state = "completed", endedAtMs = 61_000), listOf(
                sample("heart_rate_bpm", 2000, 143.0),
                sample("test_write_failure", 3000, 1.0),
            ))
            fail("The injected SQLite failure must be surfaced to the recorder")
        } catch (_: SQLiteException) {
            // The caller can keep the entire batch and offer Retry save.
        }

        assertEquals(initial, store.active())
        assertTrue(store.history().isEmpty())
        assertEquals(1L, sampleCount())
    }

    @Test fun unknownSessionCannotAcquireOrphanedSamples() {
        store.save(session())
        try {
            store.saveSamples("missing-session", listOf(sample("heart_rate_bpm", 1000, 141.0)))
            fail("A foreign-key violation must reject the sample")
        } catch (_: SQLiteException) {
            // No orphaned health data remains after a failed insert.
        }

        assertEquals(0L, sampleCount())
        assertNotNull(store.active())
    }

    @Test fun selectedTerminalDeletionCascadesSamplesAndExecutionButKeepsOtherWorkouts() {
        val finished = session().copy(id = "completed", state = "completed", endedAtMs = 2_000)
        val active = session().copy(id = "active")
        val other = finished.copy(id = "other")
        listOf(finished, active, other).forEach {
            store.saveUpdate(it, listOf(sample("heart_rate_bpm", 1_000, 141.0)))
            store.writableDatabase.execSQL("INSERT INTO workout_execution(session_id,payload) VALUES (?,?)",
                arrayOf(it.id, "{}"))
        }

        assertTrue(store.deleteTerminal(finished.id, protectedSessionId = active.id))
        assertNull(store.get(finished.id))
        assertEquals(active, store.get(active.id))
        assertEquals(other, store.get(other.id))
        assertEquals(2L, sampleCount())
        assertEquals(2L, executionCount())
        assertFalse(store.deleteTerminal("missing"))
    }

    @Test fun activePausedPendingSaveAndExplicitlyProtectedRowsCannotBeDeleted() {
        for (state in listOf("starting", "active", "paused", "save_failed")) {
            val saved = session().copy(id = state, state = state)
            store.saveUpdate(saved, listOf(sample("heart_rate_bpm", 1_000, 141.0)))
            assertFalse(store.deleteTerminal(saved.id))
            assertEquals(saved, store.get(saved.id))
        }
        val finished = session().copy(id = "protected", state = "completed", endedAtMs = 2_000)
        store.save(finished)
        assertFalse(store.deleteTerminal(finished.id, protectedSessionId = finished.id))
        assertEquals(finished, store.get(finished.id))
        assertEquals(4L, sampleCount())
    }

    @Test fun deletionFailureRollsBackSessionSamplesAndExecutionTogether() {
        val finished = session().copy(state = "completed", endedAtMs = 2_000)
        store.saveUpdate(finished, listOf(sample("heart_rate_bpm", 1_000, 141.0)))
        store.writableDatabase.execSQL("INSERT INTO workout_execution(session_id,payload) VALUES (?,?)",
            arrayOf(finished.id, "{}"))
        store.writableDatabase.execSQL("""
            CREATE TRIGGER fail_test_delete BEFORE DELETE ON samples
            BEGIN SELECT RAISE(ABORT, 'Injected delete failure'); END
        """.trimIndent())

        try {
            store.deleteTerminal(finished.id)
            fail("A failed cascade must not report a successful deletion")
        } catch (_: SQLiteException) {
            // SQLite must retain both canonical and child records for a retry.
        }
        assertEquals(finished, store.get(finished.id))
        assertEquals(1L, sampleCount())
        assertEquals(1L, executionCount())
    }

    @Test fun boundedReadsDiscloseTruncationAndArchiveSnapshotRejectsPartialData() {
        val finished = session().copy(state = "completed", endedAtMs = 5_000)
        val samples = listOf(sample("heart_rate_bpm", 3_000, 143.0),
            sample("heart_rate_bpm", 1_000, 141.0), sample("heart_rate_bpm", 2_000, 142.0))
        store.saveUpdate(finished, samples)
        val page = store.readSamples(finished.id, limit = 2)
        assertEquals(3L, page.totalCount)
        assertTrue(page.truncated)
        assertEquals(listOf(1_000L, 2_000L), page.samples.map { it.sourceTimeMs })
        assertThrows(IllegalStateException::class.java) { store.readTerminalSnapshot(finished.id, maxSamples = 2) }
        val snapshot = store.readTerminalSnapshot(finished.id)
        assertEquals(finished, snapshot.session)
        assertEquals(samples.sortedBy { it.sourceTimeMs }, snapshot.samples)
        store.save(session().copy(id = "active"))
        assertThrows(IllegalStateException::class.java) { store.readTerminalSnapshot("active") }
        assertThrows(IllegalStateException::class.java) { store.readTerminalSnapshot("missing") }
    }

    @Test fun versionOneMigrationPreservesSessionsAndSamplesAndAddsExecutionStorage() {
        store.close()
        SQLiteDatabase.deleteDatabase(databaseContext.getDatabasePath("neuron-watch.db"))
        val old = SQLiteDatabase.openOrCreateDatabase(databaseContext.getDatabasePath("neuron-watch.db"), null)
        old.execSQL("CREATE TABLE sessions (id TEXT PRIMARY KEY, started_at INTEGER NOT NULL, terminal INTEGER NOT NULL, payload TEXT NOT NULL)")
        old.execSQL("CREATE TABLE samples (session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, metric TEXT NOT NULL, source_time_ms INTEGER NOT NULL, at_ms INTEGER NOT NULL, value REAL NOT NULL, PRIMARY KEY(session_id, metric, source_time_ms))")
        old.execSQL("CREATE INDEX sessions_started ON sessions(started_at DESC)")
        old.execSQL("INSERT INTO sessions VALUES ('old',1000,1,?)", arrayOf("""
            {"id":"old","activity":"running","startedAtMs":1000,"state":"completed",
             "activeMillis":1000,"updatedAtMs":2000,"endedAtMs":2000}
        """.trimIndent()))
        old.execSQL("INSERT INTO samples VALUES ('old','heart_rate_bpm',1000,1000,141)")
        old.version = 1
        old.close()

        store = WatchStore(databaseContext)
        assertEquals("old", store.get("old")?.id)
        assertEquals(1L, sampleCount())
        assertEquals(2, store.readableDatabase.version)
        store.writableDatabase.execSQL("INSERT INTO workout_execution(session_id,payload) VALUES ('old','{}')")
        assertEquals(1L, executionCount())
        assertTrue(store.deleteTerminal("old"))
        assertEquals(0L, executionCount())
    }

    @Test fun preparedBatchBenchmarkRetainsIdenticalRows() {
        val batch = List(2_000) { index -> sample("heart_rate_bpm", index.toLong(), (100 + index % 40).toDouble()) }
        val preparedNanos = mutableListOf<Long>()
        val legacyNanos = mutableListOf<Long>()
        repeat(3) { round ->
            val preparedId = "prepared-$round"; val legacyId = "legacy-$round"
            store.save(session().copy(id = preparedId)); store.save(session().copy(id = legacyId))
            fun prepared() { preparedNanos += kotlin.system.measureNanoTime { store.saveSamples(preparedId, batch) } }
            fun legacy() { legacyNanos += kotlin.system.measureNanoTime {
                val db = store.writableDatabase
                db.beginTransaction()
                try {
                    batch.forEach { sample -> db.insertWithOnConflict("samples", null, android.content.ContentValues().apply {
                        put("session_id", legacyId); put("metric", sample.metric); put("source_time_ms", sample.sourceTimeMs)
                        put("at_ms", sample.atMs); put("value", sample.value)
                    }, SQLiteDatabase.CONFLICT_IGNORE) }
                    db.setTransactionSuccessful()
                } finally { db.endTransaction() }
            } }
            if (round % 2 == 0) { legacy(); prepared() } else { prepared(); legacy() }
            assertEquals(store.readSamples(legacyId).samples, store.readSamples(preparedId).samples)
        }
        assertEquals(12_000L, sampleCount())
        android.util.Log.i("NeuronBatchBenchmark", "samples=2000 rounds=3 median_legacy_ms=${legacyNanos.sorted()[1] / 1_000_000.0} median_prepared_ms=${preparedNanos.sorted()[1] / 1_000_000.0}")
        // No timing assertion: emulator load varies. Report medians as a local
        // benchmark only, never as a battery or physical-device speed claim.
    }

    private fun session() = WatchSession(id = "test-workout", activity = "running",
        startedAtMs = 1_000, state = "active", updatedAtMs = 1_000)

    private fun sample(metric: String, atMs: Long, value: Double) =
        WatchMetricSample(metric, atMs, value, sourceTimeMs = atMs)

    private fun sampleCount(): Long = store.readableDatabase.rawQuery("SELECT COUNT(*) FROM samples", null).use {
        it.moveToFirst()
        it.getLong(0)
    }

    private fun sampleValue(): Double = store.readableDatabase.rawQuery("SELECT value FROM samples LIMIT 1", null).use {
        it.moveToFirst()
        it.getDouble(0)
    }

    private fun executionCount(): Long = store.readableDatabase.rawQuery("SELECT COUNT(*) FROM workout_execution", null).use {
        it.moveToFirst()
        it.getLong(0)
    }

    private class IsolatedDatabaseContext(base: Context) : ContextWrapper(base) {
        private val directory = File(base.cacheDir, "watch-store-test-${UUID.randomUUID()}").apply {
            check(mkdirs()) { "Could not create isolated test database directory" }
        }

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

        fun removeTestDatabase() {
            SQLiteDatabase.deleteDatabase(getDatabasePath("neuron-watch.db"))
            check(directory.delete() || !directory.exists()) { "Could not remove test database directory" }
        }
    }
}
