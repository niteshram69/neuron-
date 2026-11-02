package com.neuron.fitness.workout

import android.content.SharedPreferences
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkoutEngineStoreTest {
  @Test
  fun `unknown service loss pauses at last durable point rather than later status read`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)

    now = 99_000L // Represents a much later bridge reload/status read.
    val recovered = store.markRecoveryRequiredIfActive()

    assertEquals(WorkoutEnginePhase.PAUSED, recovered.persistedPhase)
    assertTrue(recovered.recoveryRequired)
    assertEquals(1_450L, recovered.transitionAtMs)
    assertEquals(1_450L, recovered.activeUntilMs)
  }

  @Test
  fun `terminal handoff survives reload and is cleared only by a new begin`() {
    var now = 1_000L
    val preferences = InMemoryPreferences()
    val store = WorkoutEngineStore(preferences) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)
    now = 1_600L
    val stopped = store.finish(nativeTransitionAtMs = now)

    assertFalse(stopped.isActive)
    assertEquals("session-a", stopped.stoppedSessionId)
    assertEquals(1_600L, stopped.stoppedAtMs)
    assertEquals(0L, stopped.stoppedAccumulatedPausedMs)

    now = 90_000L
    val reloaded = WorkoutEngineStore(preferences) { now }
    val handoff = reloaded.status()
    assertEquals(WorkoutEnginePhase.IDLE, handoff.phase)
    assertEquals("session-a", handoff.stoppedSessionId)
    assertEquals(1_600L, handoff.activeUntilMs)
    assertEquals(0L, handoff.stoppedAccumulatedPausedMs)

    val next = reloaded.begin("session-b", 5_000L, 5f)
    assertEquals(WorkoutEnginePhase.RECORDING, next.phase)
    assertNull(next.stoppedSessionId)
    assertNull(next.stoppedAtMs)
    assertNull(next.stoppedAccumulatedPausedMs)
    assertEquals(0L, next.accumulatedPausedMs)
    assertNull(next.pauseStartedAtMs)
  }

  @Test
  fun `finish after recovery preserves the prior recovery boundary`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)

    now = 90_000L // Delayed provider/permission discovery.
    val recovered = store.pauseForRecovery("Location permission was revoked")
    assertEquals(1_450L, recovered.transitionAtMs)

    now = 120_000L // Delayed notification Finish.
    val stopped = store.finish(nativeTransitionAtMs = now)

    assertFalse(stopped.isActive)
    assertEquals("session-a", stopped.stoppedSessionId)
    assertEquals(1_450L, stopped.stoppedAtMs)
    assertEquals(1_450L, stopped.activeUntilMs)
    assertEquals(0L, stopped.stoppedAccumulatedPausedMs)
  }

  @Test
  fun `missed native pause resume interval accumulates durably across reload`() {
    var now = 1_000L
    val preferences = InMemoryPreferences()
    val store = WorkoutEngineStore(preferences) { now }
    store.begin("session-a", 5_000L, 5f)

    now = 2_000L
    val paused = store.pause()
    assertEquals(WorkoutEnginePhase.PAUSED, paused.persistedPhase)
    assertEquals(0L, paused.accumulatedPausedMs)
    assertEquals(2_000L, paused.pauseStartedAtMs)

    now = 7_000L
    val resumed = store.resume()
    assertEquals(WorkoutEnginePhase.RECORDING, resumed.persistedPhase)
    assertFalse(resumed.recoveryRequired)
    assertEquals(5_000L, resumed.accumulatedPausedMs)
    assertNull(resumed.pauseStartedAtMs)

    now = 90_000L // React can reload long after the whole native cycle.
    val reloaded = WorkoutEngineStore(preferences) { now }.status()
    assertEquals(WorkoutEnginePhase.RECORDING, reloaded.persistedPhase)
    assertEquals(5_000L, reloaded.accumulatedPausedMs)
    assertNull(reloaded.pauseStartedAtMs)
  }

  @Test
  fun `recovery pause interval rolls into the same durable pause ledger on resume`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)

    now = 2_000L
    val recovered = store.pauseForRecovery(
      errorMessage = "Location provider is disabled",
      nativeTransitionAtMs = now,
    )
    assertTrue(recovered.recoveryRequired)
    assertEquals(2_000L, recovered.pauseStartedAtMs)
    assertEquals(0L, recovered.accumulatedPausedMs)

    now = 8_000L
    val resumed = store.resume()
    assertEquals(WorkoutEnginePhase.RECORDING, resumed.persistedPhase)
    assertFalse(resumed.recoveryRequired)
    assertEquals(6_000L, resumed.accumulatedPausedMs)
    assertNull(resumed.pauseStartedAtMs)
  }

  @Test
  fun `multiple native pause cycles only advance the cumulative ledger`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)

    now = 2_000L
    store.pause()
    now = 4_000L
    val firstResume = store.resume()
    assertEquals(2_000L, firstResume.accumulatedPausedMs)

    now = 5_000L
    store.pause()
    now = 8_000L
    val secondResume = store.resume()
    assertEquals(5_000L, secondResume.accumulatedPausedMs)
    assertNull(secondResume.pauseStartedAtMs)

    now = 9_000L
    // A duplicate Resume cannot lower or re-add an already closed interval.
    assertEquals(5_000L, store.resume().accumulatedPausedMs)
  }

  @Test
  fun `terminal handoff retains closed native pauses until matching clear`() {
    var now = 1_000L
    val preferences = InMemoryPreferences()
    val store = WorkoutEngineStore(preferences) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 2_000L
    store.pause()
    now = 7_000L
    store.resume()

    now = 9_000L
    val stopped = store.finish(nativeTransitionAtMs = now)
    assertEquals("session-a", stopped.stoppedSessionId)
    assertEquals(9_000L, stopped.stoppedAtMs)
    assertEquals(5_000L, stopped.stoppedAccumulatedPausedMs)

    val reloaded = WorkoutEngineStore(preferences) { 90_000L }
    assertEquals(5_000L, reloaded.status().stoppedAccumulatedPausedMs)
    assertFalse(reloaded.clearTerminalHandoff("session-b"))
    assertEquals(5_000L, reloaded.status().stoppedAccumulatedPausedMs)
    assertTrue(reloaded.clearTerminalHandoff("session-a"))
    assertNull(reloaded.status().stoppedAccumulatedPausedMs)
  }

  @Test
  fun `paused service destruction preserves the original pause boundary`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)
    now = 1_600L
    val paused = store.pause()
    assertEquals(1_600L, paused.transitionAtMs)

    now = 90_000L // Later service teardown after notification Pause.
    val recovered = store.pauseForRecovery(
      errorMessage = "Android stopped the recorder; choose Resume or Finish.",
      nativeTransitionAtMs = now,
    )

    assertEquals(WorkoutEnginePhase.PAUSED, recovered.persistedPhase)
    assertTrue(recovered.recoveryRequired)
    assertEquals(1_600L, recovered.transitionAtMs)
    assertEquals(1_600L, recovered.activeUntilMs)
  }

  @Test
  fun `delayed notification pause retains an existing recovery boundary`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)
    now = 2_000L
    val recovered = store.pauseForRecovery(
      errorMessage = "Location provider is disabled",
      nativeTransitionAtMs = now,
    )
    assertEquals(2_000L, recovered.transitionAtMs)

    now = 90_000L // Delayed notification Pause delivery.
    val paused = store.pause()

    assertTrue(paused.recoveryRequired)
    assertEquals(2_000L, paused.transitionAtMs)
    assertEquals(2_000L, paused.activeUntilMs)
  }

  @Test
  fun `unavailable delayed notification resume retains recovery boundary`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)
    now = 2_000L
    store.pauseForRecovery(
      errorMessage = "Location provider is disabled",
      nativeTransitionAtMs = now,
    )

    now = 90_000L // Delayed notification Resume while provider is still down.
    val unavailable = store.resumeIfAllowed(
      allowed = false,
      unavailableErrorMessage = "Location services are disabled",
      nativeTransitionAtMs = now,
    )

    assertTrue(unavailable.recoveryRequired)
    assertEquals(2_000L, unavailable.transitionAtMs)
    assertEquals(2_000L, unavailable.activeUntilMs)
  }

  @Test
  fun `unavailable resume discovery does not use its delayed delivery time`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)

    now = 90_000L // Stale Resume discovers a silently unavailable provider.
    val unavailable = store.resumeIfAllowed(
      allowed = false,
      unavailableErrorMessage = "Location services are disabled",
      nativeTransitionAtMs = null,
    )

    assertTrue(unavailable.recoveryRequired)
    assertEquals(1_450L, unavailable.transitionAtMs)
    assertEquals(1_450L, unavailable.activeUntilMs)
  }

  @Test
  fun `future GPS time is bounded before the native route buffer is written`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_900L
    store.markLocationRecorded(1_800L)

    now = 2_000L
    val bufferedAtMs = store.sanitizedLocationTimestamp(9_000L)
    assertEquals(2_000L, bufferedAtMs)

    val checkpoint = store.markLocationRecorded(requireNotNull(bufferedAtMs))
    assertEquals(2_000L, checkpoint.lastRecordedAtMs)
  }

  @Test
  fun `terminal handoff clears only for the matching deleted session`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.markLocationRecorded(1_450L)
    store.finish(nativeTransitionAtMs = now)

    assertFalse(store.clearTerminalHandoff("session-b"))
    assertEquals("session-a", store.status().stoppedSessionId)
    assertTrue(store.clearTerminalHandoff("session-a"))
    assertNull(store.status().stoppedSessionId)
    assertNull(store.status().stoppedAtMs)
    assertNull(store.status().stoppedAccumulatedPausedMs)
  }

  @Test
  fun `stale notification session A commands cannot mutate active session B`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-b", 5_000L, 5f)

    now = 2_000L
    assertNull(store.pauseIfActiveSession("session-a"))
    assertNull(
      store.resumeIfAllowedForActiveSession(
        sessionId = "session-a",
        allowed = false,
        unavailableErrorMessage = "Location services are disabled",
      ),
    )
    assertNull(store.finishIfActiveSession("session-a", nativeTransitionAtMs = now))
    assertNull(
      store.pauseForRecoveryIfActiveSession(
        sessionId = "session-a",
        errorMessage = "Android recorder is not running",
      ),
    )
    assertNull(store.markRecoveryRequiredIfActiveSession("session-a"))

    val active = store.status()
    assertTrue(active.isActive)
    assertEquals("session-b", active.sessionId)
    assertEquals(WorkoutEnginePhase.RECORDING, active.persistedPhase)
    assertFalse(active.recoveryRequired)
    assertNull(active.stoppedSessionId)
  }

  @Test
  fun `same session stale notification generations cannot undo a newer transition`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    val initialRecording = store.begin("session-a", 5_000L, 5f)
    val initialExpectation = requireNotNull(initialRecording.actionExpectation())
    assertEquals(1L, initialExpectation.transitionGeneration)

    now = 2_000L
    val paused = requireNotNull(store.pauseIfExpectedAction(initialExpectation))
    val pausedExpectation = requireNotNull(paused.actionExpectation())
    assertEquals(2L, pausedExpectation.transitionGeneration)

    now = 3_000L
    val resumed = requireNotNull(
      store.resumeIfAllowedForExpectedAction(
        expectation = pausedExpectation,
        allowed = true,
      ),
    )
    assertEquals(WorkoutEnginePhase.RECORDING, resumed.persistedPhase)
    assertEquals(3L, resumed.transitionGeneration)

    now = 4_000L
    // These are all for session-a, but each was rendered before a newer
    // native state transition. UUID-only fencing would incorrectly accept
    // them and reverse/finish the resumed recorder.
    assertNull(store.pauseIfExpectedAction(initialExpectation))
    assertNull(
      store.resumeIfAllowedForExpectedAction(
        expectation = pausedExpectation,
        allowed = true,
      ),
    )
    assertNull(store.finishIfExpectedAction(initialExpectation, nativeTransitionAtMs = now))

    val current = store.status()
    assertEquals(WorkoutEnginePhase.RECORDING, current.persistedPhase)
    assertFalse(current.recoveryRequired)
    assertEquals(3L, current.transitionGeneration)
  }

  @Test
  fun `unacknowledged foreground start waits only for persisted native grace`() {
    var now = 1_000L
    val preferences = InMemoryPreferences()
    val store = WorkoutEngineStore(preferences) { now }
    val started = store.begin("session-a", 5_000L, 5f)

    assertEquals(1_000L, started.awaitingServiceStartAtMs)
    now += WorkoutEngineContract.SERVICE_START_GRACE_MS - 1L
    val stillAwaiting = WorkoutEngineStore(preferences) { now }
      .pauseForMissingServiceIfStartGraceExpired()
    assertEquals(WorkoutEnginePhase.RECORDING, stillAwaiting.persistedPhase)
    assertFalse(stillAwaiting.recoveryRequired)
    assertEquals(1_000L, stillAwaiting.awaitingServiceStartAtMs)

    now += 1L
    val recovered = WorkoutEngineStore(preferences) { now }
      .pauseForMissingServiceIfStartGraceExpired()
    assertEquals(WorkoutEnginePhase.PAUSED, recovered.persistedPhase)
    assertTrue(recovered.recoveryRequired)
    // The later liveness poll never becomes timing evidence.
    assertEquals(1_000L, recovered.activeUntilMs)
    assertNull(recovered.awaitingServiceStartAtMs)
  }

  @Test
  fun `foreground acknowledgement clears pending grace and stale liveness recovers conservatively`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    val started = store.begin("session-a", 5_000L, 5f)
    val expectation = requireNotNull(started.actionExpectation())

    now = 1_100L
    val acknowledged = requireNotNull(store.acknowledgeServiceStartIfExpectedAction(expectation))
    assertNull(acknowledged.awaitingServiceStartAtMs)

    now = 90_000L
    val recovered = store.pauseForMissingServiceIfStartGraceExpired()
    assertTrue(recovered.recoveryRequired)
    assertEquals(1_000L, recovered.activeUntilMs)
  }

  @Test
  fun `delayed start admission rejects a session finished before service delivery`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)

    now = 1_500L
    store.finish(nativeTransitionAtMs = now)

    // WorkoutTrackingService.handleStart is admission-only: it must require
    // this active checkpoint rather than calling begin() for its old intent.
    assertNull(store.activeStatusForSession("session-a"))
    val defensiveBegin = store.begin("session-a", 5_000L, 5f)
    assertFalse(defensiveBegin.isActive)
    assertEquals("session-a", defensiveBegin.stoppedSessionId)
    val terminal = store.status()
    assertFalse(terminal.isActive)
    assertEquals("session-a", terminal.stoppedSessionId)
    assertEquals(1_500L, terminal.stoppedAtMs)
  }

  @Test
  fun `delayed old start cannot replace a newer active checkpoint`() {
    var now = 1_000L
    val store = WorkoutEngineStore(InMemoryPreferences()) { now }
    store.begin("session-a", 5_000L, 5f)
    now = 1_500L
    store.finish(nativeTransitionAtMs = now)

    now = 2_000L
    store.begin("session-b", 10_000L, 10f)

    // Both service-start admission and the Store's defensive begin behavior
    // reject the old A command instead of replacing B.
    assertNull(store.activeStatusForSession("session-a"))
    val defensiveBegin = store.begin("session-a", 5_000L, 5f)
    assertEquals("session-b", defensiveBegin.sessionId)

    val active = store.status()
    assertTrue(active.isActive)
    assertEquals("session-b", active.sessionId)
    assertEquals(10_000L, active.intervalMs)
    assertEquals(10f, active.minDistanceMeters)
  }

  private class InMemoryPreferences : SharedPreferences {
    private val values = mutableMapOf<String, Any?>()

    override fun getAll(): MutableMap<String, *> = values.toMutableMap()

    override fun getString(key: String?, defValue: String?): String? =
      (key?.let(values::get) as? String) ?: defValue

    override fun getStringSet(key: String?, defValues: MutableSet<String>?): MutableSet<String>? =
      @Suppress("UNCHECKED_CAST")
      ((key?.let(values::get) as? Set<String>)?.toMutableSet() ?: defValues?.toMutableSet())

    override fun getInt(key: String?, defValue: Int): Int =
      (key?.let(values::get) as? Int) ?: defValue

    override fun getLong(key: String?, defValue: Long): Long =
      (key?.let(values::get) as? Long) ?: defValue

    override fun getFloat(key: String?, defValue: Float): Float =
      (key?.let(values::get) as? Float) ?: defValue

    override fun getBoolean(key: String?, defValue: Boolean): Boolean =
      (key?.let(values::get) as? Boolean) ?: defValue

    override fun contains(key: String?): Boolean = key != null && values.containsKey(key)

    override fun edit(): SharedPreferences.Editor = Editor()

    override fun registerOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

    override fun unregisterOnSharedPreferenceChangeListener(listener: SharedPreferences.OnSharedPreferenceChangeListener?) = Unit

    private inner class Editor : SharedPreferences.Editor {
      private val pending = mutableMapOf<String, Any?>()
      private val removals = mutableSetOf<String>()
      private var clearRequested = false

      override fun putString(key: String?, value: String?): SharedPreferences.Editor = put(key, value)

      override fun putStringSet(key: String?, values: MutableSet<String>?): SharedPreferences.Editor =
        put(key, values?.toSet())

      override fun putInt(key: String?, value: Int): SharedPreferences.Editor = put(key, value)

      override fun putLong(key: String?, value: Long): SharedPreferences.Editor = put(key, value)

      override fun putFloat(key: String?, value: Float): SharedPreferences.Editor = put(key, value)

      override fun putBoolean(key: String?, value: Boolean): SharedPreferences.Editor = put(key, value)

      override fun remove(key: String?): SharedPreferences.Editor {
        if (key != null) {
          pending.remove(key)
          removals += key
        }
        return this
      }

      override fun clear(): SharedPreferences.Editor {
        clearRequested = true
        pending.clear()
        removals.clear()
        return this
      }

      override fun commit(): Boolean {
        if (clearRequested) values.clear()
        removals.forEach(values::remove)
        pending.forEach { (key, value) ->
          if (value == null) values.remove(key) else values[key] = value
        }
        return true
      }

      override fun apply() {
        commit()
      }

      private fun put(key: String?, value: Any?): SharedPreferences.Editor {
        if (key != null) {
          removals.remove(key)
          pending[key] = value
        }
        return this
      }
    }
  }
}
