package com.neuron.fitness.wear

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.location.LocationManager
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import androidx.core.app.NotificationCompat
import androidx.health.services.client.ExerciseUpdateCallback
import androidx.health.services.client.HealthServices
import androidx.health.services.client.data.Availability
import androidx.health.services.client.data.DataType
import androidx.health.services.client.data.DataTypeAvailability
import androidx.health.services.client.data.ExerciseConfig
import androidx.health.services.client.data.ExerciseEndReason
import androidx.health.services.client.data.ExerciseLapSummary
import androidx.health.services.client.data.ExerciseState
import androidx.health.services.client.data.ExerciseTrackedStatus
import androidx.health.services.client.data.ExerciseType
import androidx.health.services.client.data.ExerciseUpdate
import androidx.health.services.client.data.HeartRateAccuracy
import androidx.health.services.client.data.SampleDataPoint
import androidx.wear.ongoing.OngoingActivity
import com.google.common.util.concurrent.ListenableFuture
import java.util.UUID
import java.util.concurrent.Executor
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The watch owns its exercise independently of the Activity and phone. Health
 * Services is the source of truth for state, active duration and sensor totals.
 * Commands and callbacks are serialized; every accepted batch is saved locally.
 */
class WatchExerciseService : Service() {
    private val serviceJob = SupervisorJob()
    private val scope = CoroutineScope(serviceJob + Dispatchers.Main.immediate)
    private val work = Channel<suspend () -> Unit>(Channel.UNLIMITED)
    private val client by lazy { HealthServices.getClient(this).exerciseClient }
    private val storeDelegate = lazy { WatchStore(this) }
    private val store by storeDelegate
    private val playerStore by lazy { WatchWorkoutPlayerStore(store) }
    private var execution: WatchWorkoutExecution? = null
    // Summary distance may retain its last known total; guidance must wait for
    // a fresh aggregate after a declared dropout or recorder reconnection.
    private var distanceGuidanceUnavailable = true
    private var registration: CompletableDeferred<Unit>? = null
    private var registered = false
    private var session: WatchSession? = null
    private var commandTimeout: Job? = null
    private var commandGeneration = 0L
    private var pendingCommand: String? = null
        set(value) {
            field = value
            mutableCommandInFlight.value = value
            commandTimeout?.cancel()
            val generation = ++commandGeneration
            if (value != null) commandTimeout = scope.launch {
                delay(15_000L)
                work.trySend {
                    if (commandGeneration == generation && pendingCommand == value) {
                        pendingCommand = null
                        mutableMessage.value = "The watch has not confirmed that action. Check the workout state before trying again."
                    }
                }
            }
        }
    private var pendingFinal: Pair<WatchSession, List<WatchMetricSample>>? = null
    private var foreground = false

    override fun onCreate() {
        super.onCreate()
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Workout recording", NotificationManager.IMPORTANCE_LOW),
        )
        scope.launch {
            for (operation in work) {
                try {
                    operation()
                } catch (error: Exception) {
                    if (error is CancellationException && !scope.isActive) throw error
                    handleFailure(error)
                }
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val action = intent?.action ?: ACTION_RECOVER
        // Saving an already-ended exercise needs no sensor permission, including
        // when permission revocation was what ended the exercise in the first place.
        if (action == ACTION_RETRY_SAVE || (pendingFinal != null && action == ACTION_RECOVER)) {
            work.trySend { retryFinalSave() }
            return START_NOT_STICKY
        }
        if (pendingFinal != null) {
            mutableMessage.value = "Save the finished workout before starting another recording."
            return START_NOT_STICKY
        }
        try {
            check(WearPermissions.hasActivity(this)) { "Allow physical activity access to record a workout." }
            enterForeground()
        } catch (error: Exception) {
            mutableMessage.value = error.message ?: "Could not start the watch recorder."
            stopSelf()
            return START_NOT_STICKY
        }
        val activity = intent?.getStringExtra(EXTRA_ACTIVITY) ?: "running"
        val planJson = intent?.getStringExtra(EXTRA_WORKOUT_PLAN)
        val autoLapMeters = intent?.getDoubleExtra(EXTRA_AUTO_LAP_METERS, 0.0)?.takeUnless { it == 0.0 }
        work.trySend {
            when (action) {
                ACTION_START -> start(activity, planJson, autoLapMeters)
                ACTION_RECOVER -> recover()
                ACTION_PAUSE, ACTION_RESUME, ACTION_FINISH -> control(action)
                ACTION_NEXT_STAGE, ACTION_LAP -> playerControl(action)
                else -> if (session == null) stopRecorder()
            }
        }
        return START_STICKY
    }

    // Health Services 1.1.0 marks these documented IntDef companion constants
    // RestrictTo(LIBRARY), and lint misidentifies Kotlin companion comparisons.
    // Uses match the official ExerciseClient lifetime/termination examples:
    // https://developer.android.com/health-and-fitness/health-services/active-data
    @SuppressLint("WrongConstant", "RestrictedApi")
    private suspend fun start(activity: String, planJson: String?, autoLapMeters: Double?) {
        val exerciseType = typeFor(activity)
        val plan = planJson?.let(WatchWorkoutPlanCodec::decode)
        require(plan == null || plan.activity == activity) { "The workout plan and activity must match." }
        require(autoLapMeters == null || autoLapMeters.isFinite() && autoLapMeters in 100.0..100_000.0) { "Invalid auto-lap distance." }
        val info = client.getCurrentExerciseInfoAsync().awaitResult()
        when (info.exerciseTrackedStatus) {
            ExerciseTrackedStatus.OTHER_APP_IN_PROGRESS -> {
                mutableMessage.value = "Another app is recording. Finish that workout before starting Neuron."
                stopRecorder()
                return
            }
            ExerciseTrackedStatus.OWNED_EXERCISE_IN_PROGRESS -> {
                recover()
                return
            }
            ExerciseTrackedStatus.NO_EXERCISE_IN_PROGRESS -> Unit
            else -> error("Health Services could not confirm whether a workout is active. Try again.")
        }
        // A previous process may have stopped without a final Health Services callback.
        interruptOrphan("The previous recording ended while Neuron was unavailable.")
        val capabilities = client.getCapabilitiesAsync().awaitResult()
        check(exerciseType in capabilities.supportedExerciseTypes) {
            "This watch does not support $activity in Health Services."
        }
        val supported = capabilities.getExerciseTypeCapabilities(exerciseType).supportedDataTypes
        check((autoLapMeters == null && plan?.stages?.none { it.distanceMeters != null } != false) || DataType.DISTANCE_TOTAL in supported) {
            "This watch cannot measure distance targets for this activity. Choose timed stages."
        }
        val requested = linkedSetOf<DataType<*, *>>(
            DataType.DISTANCE_TOTAL, DataType.SPEED, DataType.CALORIES_TOTAL,
            DataType.ELEVATION_GAIN_TOTAL,
        )
        if (activity != "cycling") {
            requested += setOf(DataType.STEPS_TOTAL, DataType.STEPS_PER_MINUTE)
        }
        if (activity == "running") {
            requested += setOf(
                DataType.STRIDE_LENGTH, DataType.GROUND_CONTACT_TIME,
                DataType.VERTICAL_OSCILLATION, DataType.VERTICAL_RATIO,
            )
        }
        if (WearPermissions.hasHeartRate(this)) requested += DataType.HEART_RATE_BPM
        requested.retainAll(supported)
        check(requested.isNotEmpty()) { "No supported workout measurements are available on this device." }
        val now = System.currentTimeMillis()
        val gpsEnabled = canUseGps()
        distanceGuidanceUnavailable = true
        session = WatchSession(
            id = UUID.randomUUID().toString(), activity = activity,
            startedAtMs = now, state = "starting", updatedAtMs = now,
            gpsEnabled = gpsEnabled,
            supportedMetrics = requested.joinToString(",") { it.name },
        )
        persist()
        val initialExecution = WatchWorkoutPlayer.begin(session!!.id, plan, autoLapMeters)
        withContext(Dispatchers.IO) { playerStore.save(initialExecution) }
        execution = initialExecution
        mutablePlayback.value = initialExecution
        registerCallback()
        mutableMessage.value = if (gpsEnabled) null else "GPS unavailable: distance may be estimated by the watch."
        pendingCommand = ACTION_START
        client.startExerciseAsync(
            ExerciseConfig(
                exerciseType = exerciseType,
                dataTypes = requested,
                isAutoPauseAndResumeEnabled = false,
                isGpsEnabled = gpsEnabled,
            ),
        ).awaitResult()
        // Never promote to active from the future: wait for ExerciseUpdate.
    }

    @SuppressLint("WrongConstant", "RestrictedApi")
    private suspend fun recover() {
        if (pendingFinal != null) {
            retryFinalSave()
            return
        }
        val info = client.getCurrentExerciseInfoAsync().awaitResult()
        if (info.exerciseTrackedStatus == ExerciseTrackedStatus.OWNED_EXERCISE_IN_PROGRESS) {
            distanceGuidanceUnavailable = true
            session = session ?: withContext(Dispatchers.IO) { store.active() }
            if (session == null) {
                val now = System.currentTimeMillis()
                session = WatchSession(
                    id = UUID.randomUUID().toString(), activity = activityFor(info.exerciseType),
                    startedAtMs = now, updatedAtMs = now, state = "starting",
                    error = "Recovered watch exercise; earlier individual samples may be missing.",
                )
            }
            persist()
            registerCallback()
            mutableMessage.value = "Reconnecting to the watch workout…"
        } else {
            check(info.exerciseTrackedStatus != ExerciseTrackedStatus.UNKNOWN) {
                "Health Services could not determine the active exercise. Try restoring again."
            }
            interruptOrphan("This workout is no longer active in Health Services. Recorded data was retained.")
            mutableMessage.value = if (info.exerciseTrackedStatus == ExerciseTrackedStatus.OTHER_APP_IN_PROGRESS) {
                "Another app is recording. Neuron's saved progress is retained."
            } else "No running watch workout to restore."
            stopRecorder()
        }
    }

    private suspend fun control(action: String) {
        if (session == null) recover()
        val current = session ?: return
        if (current.state !in setOf("starting", "active", "paused") || pendingCommand != null) return
        pendingCommand = action
        when {
            action == ACTION_PAUSE && current.state == "active" -> client.pauseExerciseAsync().awaitResult()
            action == ACTION_RESUME && current.state == "paused" -> client.resumeExerciseAsync().awaitResult()
            action == ACTION_FINISH -> client.endExerciseAsync().awaitResult()
            else -> pendingCommand = null
        }
    }

    private suspend fun playerControl(action: String) {
        if (session == null) recover()
        val current = session ?: return
        if (current.terminal || pendingCommand != null || current.state !in setOf("active", "paused")) return
        try {
            val previous = execution?.takeIf { it.sessionId == current.id }
                ?: withContext(Dispatchers.IO) { playerStore.load(current.id) }
                ?: WatchWorkoutPlayer.update(WatchWorkoutPlayer.begin(current.id, null), current.activeMillis,
                    current.distanceMeters, current.state == "active", current.terminal)
            val next = if (action == ACTION_NEXT_STAGE) WatchWorkoutPlayer.nextStage(previous)
                else WatchWorkoutPlayer.markLap(previous)
            if (next != previous) {
                withContext(Dispatchers.IO) { playerStore.save(next) }
                execution = next
                mutablePlayback.value = next
                if (!next.paused && !next.ended) cueStage()
            }
        } catch (error: Exception) {
            if (error is CancellationException && !scope.isActive) throw error
            mutableMessage.value = "That lap or stage change could not be saved. Recording continues; try again."
        }
    }

    private suspend fun registerCallback() {
        if (registered) return
        val ready = CompletableDeferred<Unit>()
        registration = ready
        client.setUpdateCallback(callback)
        withTimeout(15_000L) { ready.await() }
        registered = true
    }

    private val callback = object : ExerciseUpdateCallback {
        override fun onRegistered() { registration?.complete(Unit) }
        override fun onRegistrationFailed(throwable: Throwable) {
            registration?.completeExceptionally(throwable)
        }
        override fun onExerciseUpdateReceived(update: ExerciseUpdate) {
            work.trySend { applyUpdate(update) }
        }
        override fun onLapSummaryReceived(lapSummary: ExerciseLapSummary) = Unit
        override fun onAvailabilityChanged(dataType: DataType<*, *>, availability: Availability) {
            if (availability != DataTypeAvailability.AVAILABLE) {
                work.trySend {
                    val current = session ?: return@trySend
                    if (current.terminal || pendingFinal != null) return@trySend
                    session = when (dataType) {
                        DataType.HEART_RATE_BPM -> current.copy(heartRateBpm = null, heartRateAtMs = null)
                        DataType.STEPS_PER_MINUTE -> current.copy(cadenceSpm = null, cadenceAtMs = null)
                        DataType.SPEED -> current.copy(speedMps = null, speedAtMs = null)
                        else -> current
                    }
                    if (dataType == DataType.DISTANCE_TOTAL) distanceGuidanceUnavailable = true
                    persist()
                }
            }
        }
    }

    @SuppressLint("WrongConstant", "RestrictedApi")
    private suspend fun applyUpdate(update: ExerciseUpdate) {
        val current = session ?: return
        if (current.terminal || pendingFinal != null) return
        val now = System.currentTimeMillis()
        val bootMs = now - SystemClock.elapsedRealtime()
        val exerciseState = update.exerciseStateInfo.state
        val ended = exerciseState.isEnded
        val ordinaryEnd = update.exerciseStateInfo.endReason == ExerciseEndReason.USER_END
        val nextState = when {
            ended -> if (ordinaryEnd) "completed" else "interrupted"
            exerciseState.isPaused -> "paused"
            exerciseState == ExerciseState.ACTIVE -> "active"
            else -> current.state
        }
        // Old ACTIVE/PAUSED callbacks may still be queued after a command. Only
        // the requested transition acknowledges it, otherwise keep controls busy.
        val acknowledged = when (pendingCommand) {
            ACTION_START -> nextState in setOf("active", "paused") || ended
            ACTION_PAUSE -> nextState == "paused" || ended
            ACTION_RESUME -> nextState == "active" || ended
            ACTION_FINISH -> ended
            else -> false
        }
        if (acknowledged) pendingCommand = null
        val checkpoint = update.activeDurationCheckpoint
        val activeMillis = checkpoint?.let {
            val delta = if (exerciseState == ExerciseState.ACTIVE) {
                (now - it.time.toEpochMilli()).coerceAtLeast(0L)
            } else 0L
            (it.activeDuration.toMillis() + delta).coerceAtLeast(0L)
        } ?: current.activeMillis
        val metrics = update.latestMetrics
        val reportedDistance = metrics.getData(DataType.DISTANCE_TOTAL)
        if (reportedDistance != null) distanceGuidanceUnavailable = validNonnegative(reportedDistance.total) == null
        val hr = metrics.getData(DataType.HEART_RATE_BPM).maxByOrNull { it.timeDurationFromBoot }
        val cadence = metrics.getData(DataType.STEPS_PER_MINUTE).maxByOrNull { it.timeDurationFromBoot }
        val speed = metrics.getData(DataType.SPEED).maxByOrNull { it.timeDurationFromBoot }
        val stride = metrics.getData(DataType.STRIDE_LENGTH).maxByOrNull { it.timeDurationFromBoot }
        val contact = metrics.getData(DataType.GROUND_CONTACT_TIME).maxByOrNull { it.timeDurationFromBoot }
        val vertical = metrics.getData(DataType.VERTICAL_OSCILLATION).maxByOrNull { it.timeDurationFromBoot }
        val ratio = metrics.getData(DataType.VERTICAL_RATIO).maxByOrNull { it.timeDurationFromBoot }
        val dynamicPoints = listOfNotNull(stride, contact, vertical, ratio)
        val hasDynamics = dynamicPoints.isNotEmpty()
        val endError = if (ended && !ordinaryEnd) {
            when (update.exerciseStateInfo.endReason) {
                ExerciseEndReason.AUTO_END_PERMISSION_LOST -> "Recording ended after a permission was removed."
                ExerciseEndReason.AUTO_END_SUPERSEDED -> "Recording ended because another app started a workout."
                else -> "Health Services ended this recording. Captured data was retained."
            }
        } else current.error
        val nextSession = current.copy(
            startedAtMs = update.startTime?.toEpochMilli() ?: current.startedAtMs,
            state = nextState, activeMillis = activeMillis, updatedAtMs = now,
            endedAtMs = if (ended) now else null, error = endError,
            distanceMeters = validNonnegative(reportedDistance?.total) ?: current.distanceMeters,
            steps = metrics.getData(DataType.STEPS_TOTAL)?.total?.takeIf { it >= 0L } ?: current.steps,
            caloriesKcal = validNonnegative(metrics.getData(DataType.CALORIES_TOTAL)?.total) ?: current.caloriesKcal,
            elevationMeters = validNonnegative(metrics.getData(DataType.ELEVATION_GAIN_TOTAL)?.total) ?: current.elevationMeters,
            heartRateBpm = if (hr == null) current.heartRateBpm else hr.value.takeIf { validHeartRate(hr) },
            heartRateAtMs = if (hr == null) current.heartRateAtMs else sampleTime(hr, bootMs, now),
            cadenceSpm = if (cadence == null) current.cadenceSpm else cadence.value.toDouble().takeIf { it >= 0 },
            cadenceAtMs = if (cadence == null) current.cadenceAtMs else sampleTime(cadence, bootMs, now),
            speedMps = if (speed == null) current.speedMps else validNonnegative(speed.value),
            speedAtMs = if (speed == null) current.speedAtMs else sampleTime(speed, bootMs, now),
            strideLengthMeters = if (hasDynamics) validPointValue(stride, bootMs, now) else current.strideLengthMeters,
            groundContactMillis = if (hasDynamics) validPointValue(contact, bootMs, now) else current.groundContactMillis,
            verticalOscillationMeters = if (hasDynamics) validPointValue(vertical, bootMs, now)?.div(100.0) else current.verticalOscillationMeters,
            verticalRatio = if (hasDynamics) validPointValue(ratio, bootMs, now) else current.verticalRatio,
            // One UI freshness timestamp covers this group: use the oldest
            // sample, so a fresher metric cannot make an older one look live.
            dynamicsAtMs = if (hasDynamics) dynamicPoints.mapNotNull { sampleTime(it, bootMs, now) }.minOrNull() else current.dynamicsAtMs,
            supportedMetrics = update.exerciseConfig?.dataTypes?.joinToString(",") { it.name } ?: current.supportedMetrics,
            gpsEnabled = update.exerciseConfig?.isGpsEnabled ?: current.gpsEnabled,
        )
        val samples = buildList {
            fun <T : Number> append(name: String, points: List<SampleDataPoint<T>>, scale: Double = 1.0) {
                points.forEach { point ->
                    val atMs = sampleTime(point, bootMs, now) ?: return@forEach
                    val value = point.value.toDouble() * scale
                    // Health Services scopes these samples to this exercise.
                    // A wall-clock adjustment must not discard valid monotonic samples.
                    if (value.isFinite() && value >= 0) {
                        add(WatchMetricSample(name, atMs, value, point.timeDurationFromBoot.toMillis()))
                    }
                }
            }
            append("heart_rate_bpm", metrics.getData(DataType.HEART_RATE_BPM).filter(::validHeartRate))
            append("cadence_spm", metrics.getData(DataType.STEPS_PER_MINUTE))
            append("speed_mps", metrics.getData(DataType.SPEED))
            append("stride_length_meters", metrics.getData(DataType.STRIDE_LENGTH))
            append("ground_contact_millis", metrics.getData(DataType.GROUND_CONTACT_TIME))
            append("vertical_oscillation_meters", metrics.getData(DataType.VERTICAL_OSCILLATION), 0.01)
            append("vertical_ratio", metrics.getData(DataType.VERTICAL_RATIO))
        }
        // The summary and its last sensor batch commit atomically before any
        // success is published. A failed final commit retains both for retry.
        commitSnapshot(nextSession, samples)
        mutableMessage.value = endError
        if (ended) stopRecorder() else if (current.state != nextState) updateNotification()
    }

    private suspend fun interruptOrphan(reason: String) {
        val old = session ?: withContext(Dispatchers.IO) { store.active() }
        if (old != null && old.state in setOf("starting", "active", "paused")) {
            commitSnapshot(old.copy(state = "interrupted", endedAtMs = System.currentTimeMillis(), error = reason))
        }
    }

    private suspend fun persist() {
        val value = session ?: return
        commitSnapshot(value)
    }

    private suspend fun commitSnapshot(value: WatchSession, samples: List<WatchMetricSample> = emptyList()) {
        if (value.terminal) pendingFinal = value to samples
        withContext(Dispatchers.IO) { store.saveUpdate(value, samples) }
        session = value
        mutableState.value = value
        if (value.terminal) pendingFinal = null
        updatePlayback(value)
    }

    private suspend fun updatePlayback(value: WatchSession) {
        try {
            val previous = execution?.takeIf { it.sessionId == value.id }
                ?: withContext(Dispatchers.IO) { playerStore.load(value.id) }
                ?: return
            val next = WatchWorkoutPlayer.update(previous, value.activeMillis, if (distanceGuidanceUnavailable) null else value.distanceMeters,
                value.state == "active", value.terminal)
            if (next != previous) withContext(Dispatchers.IO) { playerStore.save(next) }
            execution = next
            mutablePlayback.value = next
            // Commit the transition before attempting a cue. A crash between the
            // commit and vibration can miss a cue; it must never replay one.
            if ((next.transitionSequence > previous.transitionSequence || next.lapCount > previous.lapCount) && !next.paused && !next.ended) cueStage()
        } catch (error: Exception) {
            if (error is CancellationException && !scope.isActive) throw error
            mutablePlayback.value = execution?.copy(warning = "Workout guidance could not be saved. GPS and sensors keep recording.")
        }
    }

    @Suppress("DEPRECATION") // API 30 watches use the same Vibrator service.
    private fun cueStage() {
        runCatching {
            val vibrator = getSystemService(Vibrator::class.java)
            if (vibrator?.hasVibrator() == true) vibrator.vibrate(
                VibrationEffect.createOneShot(120L, VibrationEffect.DEFAULT_AMPLITUDE),
            )
        }
    }

    private suspend fun retryFinalSave() {
        val pending = pendingFinal
        if (pending == null) {
            mutableMessage.value = "No pending save in memory. Reopen the last saved workout to review retained data."
            if (session == null || session?.terminal == true) stopRecorder()
            return
        }
        commitSnapshot(pending.first, pending.second)
        mutableMessage.value = pending.first.error
        stopRecorder()
    }

    private fun publishSaveFailure(reason: String) {
        val final = pendingFinal?.first ?: return
        val warning = "Workout ended, but saving failed. Tap Retry save. Keep Neuron open until saved; " +
            "unsaved final data may be lost if the app closes. $reason"
        mutableState.value = final.copy(state = "save_failed", error = warning)
        mutableMessage.value = warning
        pendingCommand = null
        runCatching { updateNotification() }
    }

    @SuppressLint("WrongConstant", "RestrictedApi")
    private suspend fun handleFailure(error: Exception) {
        pendingCommand = null
        val reason = error.cause?.message ?: error.message ?: "Watch recording failed."
        if (pendingFinal != null) {
            publishSaveFailure(reason)
            return
        }
        mutableMessage.value = reason
        // Keep a recoverable local record when the platform may still be recording.
        val current = session
        if (current != null) {
            val ownership = try {
                withTimeout(5_000L) {
                    client.getCurrentExerciseInfoAsync().awaitResult().exerciseTrackedStatus
                }
            } catch (_: Exception) { ExerciseTrackedStatus.UNKNOWN }
            val nextState = when {
                current.terminal -> current.state
                ownership == ExerciseTrackedStatus.OTHER_APP_IN_PROGRESS -> "interrupted"
                ownership == ExerciseTrackedStatus.NO_EXERCISE_IN_PROGRESS ->
                    if (current.state == "starting") "error" else "interrupted"
                else -> current.state
            }
            val terminal = nextState in setOf("completed", "interrupted", "error")
            val failedSession = current.copy(
                error = reason,
                state = nextState,
                endedAtMs = if (terminal) current.endedAtMs ?: System.currentTimeMillis() else null,
            )
            try {
                commitSnapshot(failedSession)
                if (terminal) stopRecorder()
            } catch (saveError: Exception) {
                if (saveError is CancellationException && !scope.isActive) throw saveError
                if (pendingFinal != null) publishSaveFailure(saveError.message ?: reason)
                else mutableState.value = current.copy(error = "Could not save latest update: $reason")
            }
        }
        if (current == null) stopRecorder()
    }

    private fun canUseGps(): Boolean = WearPermissions.hasLocation(this) &&
        getSystemService(LocationManager::class.java).isProviderEnabled(LocationManager.GPS_PROVIDER)

    private fun enterForeground() {
        var type = if (Build.VERSION.SDK_INT >= 34) ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH else 0
        if (WearPermissions.hasLocation(this)) type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION
        startForeground(NOTIFICATION_ID, notification(), type)
        foreground = true
    }

    private fun notification(): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val builder = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentTitle("Neuron workout")
            .setContentText(when {
                pendingFinal != null -> "Workout ended · tap to retry saving"
                session?.state == "paused" -> "Paused · tap to resume or finish"
                else -> "Recording on your watch · tap to open"
            })
            .setContentIntent(open).setOngoing(true).setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_WORKOUT)
        OngoingActivity.Builder(this, NOTIFICATION_ID, builder)
            .setStaticIcon(android.R.drawable.ic_media_play)
            .setTouchIntent(open)
            .build().apply(this)
        return builder.build()
    }

    private fun updateNotification() {
        if (foreground) getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification())
    }

    private fun stopRecorder() {
        pendingCommand = null
        if (registered) {
            runCatching { client.clearUpdateCallbackAsync(callback) }
            registered = false
        }
        stopForeground(STOP_FOREGROUND_REMOVE)
        foreground = false
        stopSelf()
    }

    override fun onDestroy() {
        if (registered) runCatching { client.clearUpdateCallbackAsync(callback) }
        pendingCommand = null
        if (session?.terminal != true) {
            mutableState.value = null
            mutablePlayback.value = null
        }
        // Completion runs only after an in-flight IO transaction has returned.
        serviceJob.invokeOnCompletion {
            if (storeDelegate.isInitialized()) store.close()
        }
        scope.cancel()
        work.close()
        super.onDestroy()
    }

    companion object {
        const val ACTION_START = "com.neuron.fitness.wear.START"
        const val ACTION_PAUSE = "com.neuron.fitness.wear.PAUSE"
        const val ACTION_RESUME = "com.neuron.fitness.wear.RESUME"
        const val ACTION_FINISH = "com.neuron.fitness.wear.FINISH"
        const val ACTION_RECOVER = "com.neuron.fitness.wear.RECOVER"
        const val ACTION_RETRY_SAVE = "com.neuron.fitness.wear.RETRY_SAVE"
        const val ACTION_NEXT_STAGE = "com.neuron.fitness.wear.NEXT_STAGE"
        const val ACTION_LAP = "com.neuron.fitness.wear.LAP"
        const val EXTRA_ACTIVITY = "activity"
        const val EXTRA_WORKOUT_PLAN = "workout_plan_json"
        const val EXTRA_AUTO_LAP_METERS = "auto_lap_meters"
        private const val CHANNEL = "neuron_watch_workout"
        private const val NOTIFICATION_ID = 8201
        private val mutableState = MutableStateFlow<WatchSession?>(null)
        val state: StateFlow<WatchSession?> = mutableState.asStateFlow()
        private val mutableMessage = MutableStateFlow<String?>(null)
        val message: StateFlow<String?> = mutableMessage.asStateFlow()
        private val mutablePlayback = MutableStateFlow<WatchWorkoutExecution?>(null)
        val playback: StateFlow<WatchWorkoutExecution?> = mutablePlayback.asStateFlow()
        private val mutableCommandInFlight = MutableStateFlow<String?>(null)
        val commandInFlight: StateFlow<String?> = mutableCommandInFlight.asStateFlow()

        private fun typeFor(activity: String): ExerciseType = when (activity) {
            "running" -> ExerciseType.RUNNING
            "walking" -> ExerciseType.WALKING
            "cycling" -> ExerciseType.BIKING
            else -> throw IllegalArgumentException("Unsupported activity: $activity")
        }
        private fun activityFor(type: ExerciseType): String = when (type) {
            ExerciseType.WALKING -> "walking"
            ExerciseType.BIKING -> "cycling"
            else -> "running"
        }
        private fun validNonnegative(value: Double?): Double? = value?.takeIf { it.isFinite() && it >= 0.0 }
        private fun validHeartRate(point: SampleDataPoint<Double>): Boolean {
            val status = (point.accuracy as? HeartRateAccuracy)?.sensorStatus
            return point.value.isFinite() && point.value > 0 &&
                status != HeartRateAccuracy.SensorStatus.NO_CONTACT && status != HeartRateAccuracy.SensorStatus.UNRELIABLE
        }
        private fun sampleTime(point: SampleDataPoint<*>, bootMs: Long, now: Long): Long? {
            val timestamp = bootMs + point.timeDurationFromBoot.toMillis()
            return timestamp.takeIf { it in bootMs..now }
        }
        private fun validPointValue(point: SampleDataPoint<out Number>?, bootMs: Long, now: Long): Double? {
            if (point == null || sampleTime(point, bootMs, now) == null) return null
            return validNonnegative(point.value.toDouble())
        }
        private suspend fun <T> ListenableFuture<T>.awaitResult(): T = withTimeout(15_000L) {
            suspendCancellableCoroutine { continuation ->
                addListener({
                    try { if (continuation.isActive) continuation.resume(get()) }
                    catch (error: Exception) { if (continuation.isActive) continuation.resumeWithException(error) }
                }, Executor { it.run() })
                continuation.invokeOnCancellation { cancel(false) }
            }
        }
    }
}
