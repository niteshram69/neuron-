package com.neuron.fitness.wear

import android.annotation.SuppressLint
import android.app.Activity
import android.app.Dialog
import android.content.Intent
import android.content.ActivityNotFoundException
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.Icon
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.os.Bundle
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.EditText
import android.text.InputType
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import java.util.Date
import java.util.Locale
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.collect
import kotlin.math.roundToInt

/** Small native watch surface; the foreground service owns recording, never this activity. */
class MainActivity : Activity() {
    private lateinit var store: WatchStore
    private lateinit var scroll: ScrollView
    private lateinit var content: LinearLayout
    private val handler = Handler(Looper.getMainLooper())
    private val ink = Color.rgb(245, 248, 241)
    private val muted = Color.rgb(169, 181, 173)
    private val green = Color.rgb(216, 250, 99)
    private val panel = Color.rgb(25, 34, 29)
    private var screen = "home"
    private var displayedSession: WatchSession? = null
    private var pendingActivity: String? = null
    private var pendingCommand: String? = null
    private var renderKey = ""
    private var history = emptyList<WatchSession>()
    private var historyCursor: WatchHistoryCursor? = null
    private var clock: TextView? = null
    private var statusText: TextView? = null
    private var lastServiceMessage: String? = null
    private var dismissedSummaryId: String? = null
    private val metricViews = linkedMapOf<String, TextView>()
    private var resumed = false
    private var backCallback: OnBackInvokedCallback? = null
    private var startDialog: Dialog? = null
    private var confirmationDialog: Dialog? = null
    private var workoutKeyArmed = false
    private val uiScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private var capabilityRows: List<Pair<String, List<String>>>? = null
    private var capabilityError: String? = null
    private var dataBusy = false
    private var pendingExportId: String? = null
    private var selectedPlanJson: String? = null
    private var analysisText = ""
    private var analysisGeneration = 0
    private val draftNumbers = linkedMapOf<String, EditText>()
    private val intervalDraft = mutableMapOf<String, String>()
    private var draftActivity = "running"
    private var distanceTarget = false
    private var builderError: TextView? = null
    private var playbackText: TextView? = null
    private var autoLapMeters = 0
    private var selectedAutoLapMeters = 0
    private var focusedMetrics = false
    private var optionsReturnScreen = "home"
    private var stateUpdates: Job? = null
    private var clockFormatter: java.text.DateFormat? = null
    private var lastClockMinute = Long.MIN_VALUE
    private var lastMetricSession: WatchSession? = null
    private var lastMetricFreshness = -1
    private var lastMetricScreen = ""
    private var lastRenderedScreen = ""
    private var lastRenderedSessionId: String? = null

    private val tick = object : Runnable {
        override fun run() {
            if (!resumed) return
            val live = WatchExerciseService.state.value
            if (live != null && screen in setOf("home", "recording", "summary") &&
                (live.state in LIVE_STATES || live.id != dismissedSummaryId)) {
                displayedSession = live
                screen = if (live.state in LIVE_STATES) "recording" else "summary"
            }
            render()
            handler.postDelayed(this, WatchUiRefreshPolicy.delayMillis(screen == "recording", System.currentTimeMillis()))
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        store = WatchStore(this)
        autoLapMeters = getPreferences(MODE_PRIVATE).getInt("auto-lap-metres", 0).takeIf { it in AUTO_LAP_OPTIONS } ?: 0
        focusedMetrics = getPreferences(MODE_PRIVATE).getBoolean("focused-metrics", false)
        pendingActivity = savedInstanceState?.getString("pendingActivity")
        pendingCommand = savedInstanceState?.getString("pendingCommand")
        dismissedSummaryId = savedInstanceState?.getString("dismissedSummaryId")
        pendingExportId = savedInstanceState?.getString("pendingExportId")
        selectedPlanJson = savedInstanceState?.getString("selectedPlanJson")
        selectedAutoLapMeters = savedInstanceState?.getInt("selectedAutoLapMeters") ?: 0
        draftActivity = savedInstanceState?.getString("draftActivity") ?: "running"
        distanceTarget = savedInstanceState?.getBoolean("distanceTarget") ?: getPreferences(MODE_PRIVATE).getBoolean("interval-distance-mode", false)
        savedInstanceState?.getBundle("intervalDraft")?.let { saved -> saved.keySet().forEach { intervalDraft[it] = saved.getString(it).orEmpty() } }
        window.statusBarColor = Color.BLACK
        window.navigationBarColor = Color.BLACK
        scroll = ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            isFillViewport = true
            isVerticalScrollBarEnabled = true
            clipToPadding = false
        }
        val display = resources.displayMetrics
        val side = if (resources.configuration.isScreenRound) (display.widthPixels * .11f).roundToInt() else dp(18)
        val topCap = if (resources.configuration.isScreenRound) (display.heightPixels * .08f).roundToInt() else dp(12)
        val bottomCap = if (resources.configuration.isScreenRound) (display.heightPixels * .20f).roundToInt() else dp(20)
        content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(side, topCap, side, bottomCap)
        }
        scroll.addView(content, FrameLayout.LayoutParams(-1, -2))
        setContentView(scroll)
        readStoredState()
        publishShortcuts()
        if (savedInstanceState == null) handleLaunchIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleLaunchIntent(intent)
    }

    private fun handleLaunchIntent(launch: Intent) {
        val action = launch.action
        // A shortcut is a navigation request, never permission to record. Consume it
        // before showing consent so recreation cannot replay the start request.
        launch.action = Intent.ACTION_MAIN
        openDestination(action)
    }

    private fun openDestination(action: String?) {
        confirmationDialog?.dismiss()
        val unfinished = try {
            WatchExerciseService.state.value?.takeIf { it.state in LIVE_STATES } ?: store.active()
        } catch (_: Exception) {
            lastServiceMessage = "Could not check the current workout. Reopen Neuron before starting another."
            renderKey = ""
            render()
            return
        }
        when (val destination = WatchShortcuts.destination(action, unfinished != null)) {
            WatchShortcuts.Destination.Recording -> {
                startDialog?.dismiss()
                displayedSession = unfinished
                screen = "recording"
            }
            WatchShortcuts.Destination.History -> {
                startDialog?.dismiss()
                readStoredState()
                screen = "history"
                displayedSession = null
            }
            is WatchShortcuts.Destination.ConfirmStart -> {
                showHome()
                explainStart(destination.activity)
            }
            WatchShortcuts.Destination.Home -> showHome()
        }
        renderKey = ""
        render()
    }

    private fun publishShortcuts() {
        // Wear launchers vary in whether they expose app shortcuts. The same
        // destinations always remain available in the watch's own home screen.
        try {
            val manager = getSystemService(ShortcutManager::class.java) ?: return
            val actions = listOf(
                Triple("run", "Run", WatchShortcuts.RUN),
                Triple("walk", "Walk", WatchShortcuts.WALK),
                Triple("ride", "Ride", WatchShortcuts.RIDE),
                Triple("history", "History", WatchShortcuts.HISTORY),
            )
            if (manager.dynamicShortcuts.map { it.id }.toSet() == actions.map { it.first }.toSet()) return
            manager.dynamicShortcuts = actions.take(manager.maxShortcutCountPerActivity).mapIndexed { rank, (id, title, action) ->
                ShortcutInfo.Builder(this, id)
                    .setShortLabel(title)
                    .setLongLabel(if (id == "history") "Watch workout history" else "Open $title workout")
                    .setIcon(Icon.createWithResource(this, R.drawable.ic_neuron))
                    .setIntent(Intent(this, MainActivity::class.java).setAction(action))
                    .setRank(rank)
                    .build()
            }
        } catch (_: Exception) {
            // Shortcut support must never prevent the standalone recorder opening.
        }
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        clockFormatter = DateFormat.getTimeFormat(this)
        lastClockMinute = Long.MIN_VALUE
        stateUpdates?.cancel()
        stateUpdates = uiScope.launch {
            combine(WatchExerciseService.state, WatchExerciseService.playback,
                WatchExerciseService.commandInFlight, WatchExerciseService.message) { state, player, pending, message ->
                "${state?.id}:${state?.state}:${player?.stageIndex}:$pending:$message"
            }.distinctUntilChanged().collect { if (resumed) scheduleTick() }
        }
        readStoredState()
        if (screen == "capabilities") renderKey = ""
        handler.removeCallbacks(tick)
        handler.post(tick)
    }

    override fun onStart() {
        super.onStart()
        if (Build.VERSION.SDK_INT >= 33) {
            val callback = OnBackInvokedCallback { navigateBack() }
            backCallback = callback
            onBackInvokedDispatcher.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, callback)
        }
    }

    override fun onStop() {
        if (Build.VERSION.SDK_INT >= 33) {
            backCallback?.let { onBackInvokedDispatcher.unregisterOnBackInvokedCallback(it) }
            backCallback = null
        }
        super.onStop()
    }

    override fun onPause() {
        resumed = false
        stateUpdates?.cancel(); stateUpdates = null
        workoutKeyArmed = false
        handler.removeCallbacks(tick)
        super.onPause()
    }

    override fun onDestroy() {
        confirmationDialog?.dismiss()
        handler.removeCallbacks(tick)
        uiScope.cancel()
        store.close()
        super.onDestroy()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        outState.putString("pendingActivity", pendingActivity)
        outState.putString("pendingCommand", pendingCommand)
        outState.putString("dismissedSummaryId", dismissedSummaryId)
        outState.putString("pendingExportId", pendingExportId)
        outState.putString("selectedPlanJson", selectedPlanJson)
        outState.putInt("selectedAutoLapMeters", selectedAutoLapMeters)
        draftNumbers.forEach { (key, input) -> intervalDraft[key] = input.text.toString() }
        outState.putString("draftActivity", draftActivity)
        outState.putBoolean("distanceTarget", distanceTarget)
        outState.putBundle("intervalDraft", Bundle().apply { intervalDraft.forEach { (key, value) -> putString(key, value) } })
        super.onSaveInstanceState(outState)
    }

    override fun onGenericMotionEvent(event: MotionEvent): Boolean {
        if (event.action == MotionEvent.ACTION_SCROLL && event.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
            val pixels = -event.getAxisValue(MotionEvent.AXIS_SCROLL) *
                ViewConfiguration.get(this).scaledVerticalScrollFactor
            scroll.smoothScrollBy(0, pixels.roundToInt())
            return true
        }
        return super.onGenericMotionEvent(event)
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean {
        // Only Wear's app-assignable multifunction key. Home/power/Back and
        // Samsung's system double-press choices remain under OS control.
        if (keyCode != KeyEvent.KEYCODE_STEM_1) return super.onKeyDown(keyCode, event)
        workoutKeyArmed = event.repeatCount == 0
        return true
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent): Boolean {
        if (keyCode != KeyEvent.KEYCODE_STEM_1) return super.onKeyUp(keyCode, event)
        val tap = workoutKeyArmed && !event.isCanceled && !event.isLongPress &&
            event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout()
        workoutKeyArmed = false
        if (!tap) return true
        val action = when (WatchExerciseService.state.value?.state) {
            "active" -> WatchExerciseService.ACTION_PAUSE
            "paused" -> WatchExerciseService.ACTION_RESUME
            else -> null
        }
        if (action != null) {
            openDestination(null)
            command(action)
        } else openDestination(WatchShortcuts.RUN)
        return true
    }

    @SuppressLint("GestureBackNavigation") // API 30–32 fallback; API 33+ uses the registered dispatcher.
    @Deprecated("Only used by API 30–32")
    override fun onBackPressed() {
        navigateBack()
    }

    private fun navigateBack() {
        if (screen == "options") {
            screen = optionsReturnScreen; renderKey = ""; render()
        } else if (screen == "analysis" || screen == "zones") {
            screen = "detail"
            renderKey = ""
            render()
        } else if (screen == "capabilities" || screen == "builder") {
            openDestination(null)
        } else if (screen == "detail") {
            openDestination(WatchShortcuts.HISTORY)
        } else if (screen in setOf("history", "summary")) {
            openDestination(null)
        } else {
            finish()
        }
    }

    private fun readStoredState() {
        try {
            history = store.history(historyCursor)
            if (screen in setOf("home", "recording", "summary")) {
                val saved = store.active()
                if (saved != null) {
                    displayedSession = WatchExerciseService.state.value ?: saved
                    screen = "recording"
                }
            }
        } catch (_: Exception) {
            lastServiceMessage = "Watch history could not be opened. Try reopening Neuron."
        }
    }

    private fun render() {
        val session = displayedSession
        val live = WatchExerciseService.state.value
        val hasDynamics = session != null && (session.strideLengthMeters != null || session.groundContactMillis != null ||
            session.verticalOscillationMeters != null || session.verticalRatio != null)
        val pending = WatchExerciseService.commandInFlight.value
        val player = WatchExerciseService.playback.value
        val recordingKey = if (screen in setOf("home", "recording", "summary")) "${live?.state}:$pending:${player?.plan?.revisionId}:${player?.stageIndex}" else ""
        val key = "$screen:${session?.id}:${session?.state}:${session?.error}:$hasDynamics:$recordingKey:$dataBusy:$analysisGeneration:$focusedMetrics"
        if (key != renderKey) {
            val restoreScroll = if (screen == "recording" && lastRenderedScreen == screen && lastRenderedSessionId == session?.id) scroll.scrollY else 0
            lastRenderedScreen = screen; lastRenderedSessionId = session?.id
            renderKey = key
            content.removeAllViews()
            metricViews.clear()
            lastMetricSession = null
            lastClockMinute = Long.MIN_VALUE
            statusText = null
            playbackText = null
            clock = label("", 10f, muted)
            when (screen) {
                "recording", "summary", "detail" -> if (session != null) sessionScreen(session) else homeScreen()
                "history" -> historyScreen()
                "capabilities" -> capabilitiesScreen()
                "analysis" -> analysisScreen()
                "zones" -> zoneSettingsScreen()
                "builder" -> builderScreen()
                "options" -> optionsScreen()
                else -> homeScreen()
            }
            if (statusText == null) statusText = label("", 12f, muted)
            scroll.post { scroll.scrollTo(0, restoreScroll) }
        }
        val now = System.currentTimeMillis()
        if (lastClockMinute != now / 60_000L) {
            clock?.setChangedText((clockFormatter ?: DateFormat.getTimeFormat(this)).format(Date(now)))
            lastClockMinute = now / 60_000L
        }
        session?.let { updateMetrics(it) }
        updatePlayback()
        val message = lastServiceMessage ?: WatchExerciseService.message.value
        statusText?.apply {
            setChangedText(message.orEmpty())
            val nextVisibility = if (message.isNullOrBlank()) View.GONE else View.VISIBLE
            if (visibility != nextVisibility) visibility = nextVisibility
        }
    }

    private fun homeScreen() {
        label("neuron", 23f, ink, bold = true)
        button("Start run  ›", primary = true) { openDestination(WatchShortcuts.RUN) }
        val quickActions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        quickActions.addView(actionButton("Walk") { openDestination(WatchShortcuts.WALK) },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(3) })
        quickActions.addView(actionButton("Ride") { openDestination(WatchShortcuts.RIDE) },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(3) })
        content.addView(quickActions, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(2); bottomMargin = dp(2) })
        statusText = label("", 12f, muted)
        button("History  ›") { openDestination(WatchShortcuts.HISTORY) }
        button("Build intervals") {
            try {
                if (store.active() != null || WatchExerciseService.state.value?.state in LIVE_STATES) {
                    openDestination(null)
                } else {
                    screen = "builder"; displayedSession = null; renderKey = ""; render()
                }
            } catch (_: Exception) {
                lastServiceMessage = "Could not check the current workout. Reopen Neuron before starting another."
                render()
            }
        }
        button("Watch & sensors") { openCapabilities() }
        button("Workout options") { openOptions() }
        label("ON THIS WATCH", 10f, green, bold = true)
        label("Record without your phone. Your workouts stay here.", 12f, muted)
    }

    private fun showHome() {
        dismissedSummaryId = WatchExerciseService.state.value?.takeIf { it.state !in LIVE_STATES }?.id
        screen = "home"
        displayedSession = null
    }

    private fun sessionScreen(session: WatchSession) {
        val isLive = screen == "recording"
        val hasLiveReadings = isLive && session.state != "save_failed"
        val stateLabel = when {
            screen == "detail" -> "SAVED ON WATCH"
            session.state == "save_failed" -> "SAVE NEEDED"
            session.state == "completed" -> "WORKOUT SAVED"
            session.state == "paused" -> "PAUSED"
            session.state == "starting" -> "GETTING READY"
            session.state == "interrupted" -> "INTERRUPTED"
            session.state == "error" -> "RECORDING STOPPED"
            WatchExerciseService.state.value == null -> "RESTORE WORKOUT"
            else -> "RECORDING"
        }
        label("${activityName(session.activity).uppercase()} · $stateLabel", 11f,
            if (session.state == "paused") Color.rgb(255, 202, 129) else green, bold = true)
        metricRow("distance", "Distance · km", "time", "Active time")
        if (isLive) {
            val live = WatchExerciseService.state.value
            when {
                session.state == "save_failed" -> {
                    label("The workout ended, but its latest data could not be saved. Keep Neuron open and retry.", 12f, muted)
                    button("Retry save", primary = true) { command(WatchExerciseService.ACTION_RETRY_SAVE) }
                }
                live == null -> button("Restore workout", primary = true) {
                    requestWorkoutPermissions(session.activity, WatchExerciseService.ACTION_RECOVER)
                }
                session.state == "active" || session.state == "paused" -> {
                    val controls = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
                    val paused = session.state == "paused"
                    controls.addView(actionButton(if (paused) "Resume" else "Pause", primary = true) {
                        command(if (paused) WatchExerciseService.ACTION_RESUME else WatchExerciseService.ACTION_PAUSE)
                    }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(3) })
                    controls.addView(actionButton("Finish") { confirmFinish() },
                        LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(3) })
                    content.addView(controls, LinearLayout.LayoutParams(-1, -2).apply {
                        topMargin = dp(6); bottomMargin = dp(6)
                    })
                    val pending = WatchExerciseService.commandInFlight.value
                    if (pending != null) {
                        for (index in 0 until controls.childCount) controls.getChildAt(index).apply { isEnabled = false; alpha = .45f }
                        label(when (pending) {
                            WatchExerciseService.ACTION_FINISH -> "Saving workout…"
                            WatchExerciseService.ACTION_PAUSE -> "Pausing…"
                            WatchExerciseService.ACTION_RESUME -> "Resuming…"
                            else -> "Updating workout…"
                        }, 12f, green)
                    }
                }
                else -> label("Waiting for the watch…", 12f, muted)
            }
            if (live != null && session.state in setOf("active", "paused")) {
                if (session.error != null) {
                    button("Reconnect recording") {
                        requestWorkoutPermissions(session.activity, WatchExerciseService.ACTION_RECOVER)
                    }
                }
            }
        }
        metricRow("heart", if (hasLiveReadings) "Heart · bpm" else "Last HR · bpm",
            "cadence", if (hasLiveReadings) "Steps / min" else "Last steps / min")
        statusText = label("", 12f, muted)
        if (isLive) {
            playbackText = label("", 13f, green)
            val canControlPlayer = session.state == "active" && WatchExerciseService.state.value?.id == session.id &&
                WatchExerciseService.commandInFlight.value == null
            if (canControlPlayer && WatchExerciseService.playback.value?.let { it.sessionId == session.id && it.plan != null && !it.completed } == true) {
                button("Next stage") {
                    showRoundConfirmation("Skip stage?", "Advance to the next stage. Recording continues.", "Next") {
                        command(WatchExerciseService.ACTION_NEXT_STAGE)
                    }
                }
            }
            if (canControlPlayer) button("Mark lap") { command(WatchExerciseService.ACTION_LAP) }
            button(if (focusedMetrics) "Show all metrics" else "Use focus view") {
                focusedMetrics = !focusedMetrics
                getPreferences(MODE_PRIVATE).edit().putBoolean("focused-metrics", focusedMetrics).apply()
                renderKey = ""; render()
            }
            button("Watch & sensors") { openCapabilities() }
        }
        session.error?.let { label(it, 12f, muted) }
        if (isLive && focusedMetrics) {
            label("— means no fresh reading. The full view keeps all supported workout metrics available.", 12f, muted)
            return
        }
        label("WORKOUT DETAILS", 10f, green, bold = true)
        metricRow("steps", "Workout steps", "pace", if (hasLiveReadings) "Pace · /km" else "Last pace · /km")
        metricRow("calories", "Energy · kcal", "elevation", "Ascent · m")
        if (session.strideLengthMeters != null || session.groundContactMillis != null ||
            session.verticalOscillationMeters != null || session.verticalRatio != null) {
            label("RUNNING DYNAMICS", 11f, green, bold = true)
            metricRow("stride", "Stride · m", "contact", "Contact · ms")
            metricRow("oscillation", "Vertical · cm", "ratio", "Vertical ratio")
        }
        label(if (hasLiveReadings) {
            "— means no fresh reading. Sensor readings can pause when the screen sleeps."
        } else {
            "— means no recorded reading. Last readings are individual samples, not workout averages."
        }, 12f, muted)
        label("Energy is estimated by the watch.", 11f, muted)
        label(if (session.gpsEnabled) "GPS enabled for this workout." else "GPS is off for this workout. Distance may use motion sensors.", 12f, muted)
        if (!isLive) {
            button("Sensor summary") { openAnalysis(session.id) }
            button(if (dataBusy) "Working…" else "Export workout") { if (!dataBusy) confirmExport(session.id) }
            button("Delete workout") { if (!dataBusy) confirmDelete(session.id) }
            button("Done", primary = true) {
                showHome()
                dismissedSummaryId = session.id
                renderKey = ""
                render()
            }
        }
    }

    private fun historyScreen() {
        label("Your workouts", 21f, ink, bold = true)
        val saved = history.filter { it.state !in LIVE_STATES }
        if (saved.isEmpty()) label("Your completed watch workouts will appear here.", 14f, muted)
        val dateFormatter = DateFormat.getMediumDateFormat(this)
        saved.take(20).forEach { session ->
            val date = dateFormatter.format(Date(session.startedAtMs))
            val distance = session.distanceMeters?.let { String.format(Locale.getDefault(), "%.2f km", it / 1000) } ?: "No distance"
            button("${activityName(session.activity)} · $distance\n$date · ${duration(session.activeMillis)}") {
                displayedSession = session
                screen = "detail"
                render()
            }
        }
        if (saved.size > 20) button("Older workouts") {
            saved[19].let { historyCursor = WatchHistoryCursor(it.startedAtMs, it.id) }
            readStoredState(); renderKey = ""; render()
        }
        if (historyCursor != null) button("Most recent workouts") {
            historyCursor = null
            readStoredState(); renderKey = ""; render()
        }
        button(if (WatchExerciseService.state.value?.state in LIVE_STATES) "Back to workout" else "Home") {
            openDestination(null)
        }
    }

    private fun openCapabilities() {
        screen = "capabilities"
        capabilityRows = null
        capabilityError = null
        renderKey = ""; render()
        uiScope.launch {
            try {
                capabilityRows = withContext(Dispatchers.IO) { WatchCapabilities.read(applicationContext) }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                capabilityError = "Could not read watch capabilities. Try again."
            }
            if (screen == "capabilities") { renderKey = ""; render() }
        }
    }

    private fun capabilitiesScreen() {
        label("Watch & sensors", 20f, ink, true)
        label("${Build.MANUFACTURER} ${Build.MODEL}\nAndroid ${Build.VERSION.RELEASE}", 12f, muted)
        label("PERMISSIONS", 11f, green, true)
        label("Activity: ${if (WearPermissions.hasActivity(this)) "allowed" else "needed to record"}", 12f, ink)
        label("Heart rate: ${if (WearPermissions.hasHeartRate(this)) "allowed" else "not allowed"}", 12f, ink)
        label("Precise location: ${if (WearPermissions.hasLocation(this)) "allowed" else "not allowed"}", 12f, ink)
        button("App permissions") {
            startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
        }
        label("DEVICE SUPPORT", 11f, green, true)
        val rows = capabilityRows
        when {
            capabilityError != null -> label(capabilityError!!, 12f, muted)
            rows == null -> label("Checking this watch…", 12f, muted)
            else -> rows.forEach { (activity, metrics) ->
                label(activity, 16f, ink, true)
                label(if (metrics.isEmpty()) "No supported measurements reported." else metrics.joinToString(" · "), 12f, muted)
            }
        }
        label("Support does not guarantee a current reading. Contact, permissions and GPS reception still matter.", 12f, muted)
        button("Refresh") { openCapabilities() }
        button("Back") { openDestination(null) }
    }

    private fun openAnalysis(sessionId: String) {
        if (displayedSession?.id != sessionId) return
        screen = "analysis"
        analysisText = "Reading recorded samples…"
        renderKey = ""; render()
        val generation = ++analysisGeneration
        uiScope.launch {
            val result = try {
                withContext(Dispatchers.IO) {
                    WatchStore(applicationContext).use { db ->
                        check(db.get(sessionId)?.terminal == true) { "This saved workout is no longer available." }
                        val page = db.readSamples(sessionId)
                        val summary = WatchAnalyticsText.describe(page.samples, loadZoneBounds(), page.truncated)
                        var executionUnreadable = false
                        val execution = try { WatchWorkoutPlayerStore(db).load(sessionId) } catch (error: Exception) {
                            if (error is CancellationException) throw error
                            executionUnreadable = true
                            null
                        }
                        if (executionUnreadable) return@use summary + "\n\nLaps and outline could not be read. Sensor samples are still available."
                        summary + if (execution == null) "" else buildString {
                            append("\n\nLAPS & OUTLINE\n${execution.laps.count { it.source == "manual" }} manual · ${execution.laps.count { it.source == "auto_distance" }} automatic laps")
                            execution.laps.takeLast(20).forEach { lap ->
                                append("\nLap ${lap.number}${if (lap.source == "auto_distance") " (auto)" else ""}: ${duration(lap.activeMillis)}")
                                lap.distanceMeters?.let { append(String.format(Locale.getDefault(), " · %.0f m", it)) }
                            }
                            if (execution.lapCount > 20) append("\nShowing the last 20 laps.")
                            execution.plan?.let { append("\n${execution.stageIndex}/${it.stages.size} stages advanced at observed updates.") }
                            execution.warning?.let { append("\n$it") }
                            if (execution.autoLapDistanceMeters != null) append("\nAuto-laps end at recorded updates; late batches are not interpolated into exact splits.")
                        }
                    }
                }
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                "Recorded samples could not be read. Your workout is retained. Try again."
            }
            if (generation == analysisGeneration && screen == "analysis") {
                analysisText = result; renderKey = ""; render()
            }
        }
    }

    private fun analysisScreen() {
        label("Sensor summary", 20f, ink, true)
        label(analysisText, 13f, ink)
        label("Based on recorded samples, not continuous monitoring. Zones count samples, not minutes.", 12f, muted)
        button("Set HR zones") { screen = "zones"; renderKey = ""; render() }
        button("Back to workout") { screen = "detail"; renderKey = ""; render() }
    }

    private fun loadZoneBounds(): List<Int> = WatchAnalyticsPreferences(applicationContext).loadZoneUpperBoundsBpm()

    private fun zoneSettingsScreen() {
        label("Your HR zones", 20f, ink, true)
        label("Enter four increasing upper bounds in bpm, separated by commas. Values on a bound stay in the lower zone. Choose your own limits.", 12f, muted)
        val input = EditText(this).apply {
            setText(loadZoneBounds().joinToString(","))
            hint = "100,120,140,160"
            contentDescription = "Four heart rate zone upper bounds"
            setTextColor(ink); setHintTextColor(muted); textSize = 14f
            inputType = InputType.TYPE_CLASS_TEXT
            setSingleLine(true)
            imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE
            minHeight = dp(48)
        }
        content.addView(input, LinearLayout.LayoutParams(-1, -2))
        val errorLabel = label("", 12f, muted)
        button("Save zones", true) {
            val values = input.text.toString().split(',').map { it.trim().toIntOrNull() }
            if (values.size != 4 || values.any { it == null || it !in 1..300 } ||
                values.filterNotNull().zipWithNext().any { (a, b) -> a >= b }) {
                errorLabel.text = "Enter four increasing whole numbers from 1 to 300."
            } else {
                try {
                    WatchAnalyticsPreferences(applicationContext).saveZoneUpperBoundsBpm(values.filterNotNull())
                    displayedSession?.id?.let(::openAnalysis)
                } catch (_: Exception) { errorLabel.text = "Could not save zones. Your inputs remain here; try again." }
            }
        }
        button("Clear zones") {
            try {
                WatchAnalyticsPreferences(applicationContext).saveZoneUpperBoundsBpm(emptyList())
                displayedSession?.id?.let(::openAnalysis)
            } catch (_: Exception) { errorLabel.text = "Could not clear zones. Try again." }
        }
        button("Cancel") { displayedSession?.id?.let(::openAnalysis) }
    }

    private fun confirmDelete(sessionId: String) {
        showRoundConfirmation("Delete workout?", "Remove this workout and its samples from this watch only. Exported copies remain.", "Delete") {
            dataBusy = true; renderKey = ""; render()
            uiScope.launch {
                try {
                    val deleted = withContext(Dispatchers.IO) {
                        WatchStore(applicationContext).use { db ->
                            val protectedId = WatchExerciseService.state.value?.takeIf { it.state in LIVE_STATES }?.id
                            db.deleteTerminal(sessionId, protectedId)
                        }
                    }
                    check(deleted) { "This workout is still active or is no longer available." }
                    dismissedSummaryId = sessionId
                    history = store.history(historyCursor)
                    if (displayedSession?.id == sessionId && screen in setOf("detail", "summary", "analysis", "zones")) {
                        displayedSession = null
                        screen = "history"
                    }
                    lastServiceMessage = "Deleted from this watch."
                } catch (error: Exception) {
                    if (error is CancellationException) throw error
                    lastServiceMessage = error.message ?: "Could not delete this workout. Try again."
                }
                dataBusy = false; renderKey = ""; render()
                revealStatus()
            }
        }
    }

    private fun confirmExport(sessionId: String) {
        showRoundConfirmation("Export workout?", "Unencrypted times, sensor readings, laps and interval targets. Choose a trusted destination.", "Export") {
            val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "application/json"
                putExtra(Intent.EXTRA_TITLE, "neuron-$sessionId.json")
            }
            try {
                pendingExportId = sessionId
                startActivityForResult(intent, EXPORT_REQUEST)
            } catch (_: ActivityNotFoundException) {
                pendingExportId = null
                lastServiceMessage = "This watch has no document destination. Export needs a compatible document app; your workout remains on this watch."
                render()
                revealStatus()
            }
        }
    }

    @Deprecated("Legacy activity result is retained for this native Activity")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != EXPORT_REQUEST) return
        val sessionId = pendingExportId
        pendingExportId = null
        if (sessionId == null) return
        if (resultCode != RESULT_OK) {
            lastServiceMessage = "No archive saved. No document destination was selected. A compatible document app is needed on this watch."
            render(); revealStatus()
            return
        }
        val uri = data?.data?.takeIf { it.scheme == "content" }
        if (uri == null) {
            lastServiceMessage = "No archive saved. The destination did not return a supported document. Your workout is retained."
            render(); revealStatus()
            return
        }
        dataBusy = true; renderKey = ""; render()
        uiScope.launch {
            try {
                withContext(Dispatchers.IO) {
                    val prefs = getSharedPreferences("archive-source", MODE_PRIVATE)
                    val deviceId = synchronized(MainActivity::class.java) {
                        prefs.getString("id", null) ?: UUID.randomUUID().toString().also {
                            check(prefs.edit().putString("id", it).commit()) { "Could not save archive source identity." }
                        }
                    }
                    val json = WatchStore(applicationContext).use { db ->
                        val snapshot = db.readTerminalSnapshot(sessionId)
                        WatchArchiveCodec.encode(snapshot.session, snapshot.samples, deviceId, packageName, execution = snapshot.execution)
                    }
                    contentResolver.openOutputStream(uri, "wt")?.use { it.write(json.toByteArray(Charsets.UTF_8)) }
                        ?: error("The destination could not be opened.")
                }
                lastServiceMessage = "Workout archive saved to your chosen destination."
            } catch (error: Exception) {
                if (error is CancellationException) throw error
                lastServiceMessage = "Export failed. A partial file may remain at the destination. Your original workout is safe."
            }
            dataBusy = false; renderKey = ""; render()
            revealStatus()
        }
    }

    private fun revealStatus() {
        scroll.post { statusText?.let { scroll.smoothScrollTo(0, (it.top - dp(40)).coerceAtLeast(0)) } }
    }

    private fun builderScreen() {
        label("Build intervals", 20f, ink, true)
        label("Your own outline, not a training prescription. Targets advance at recorded updates; screen-off batching can delay cues.", 12f, muted)
        button("Auto-lap: ${autoLapLabel()}") { openOptions() }
        button("Activity: ${activityName(draftActivity)}") {
            draftNumbers.forEach { (key, value) -> intervalDraft[key] = value.text.toString() }
            draftActivity = when (draftActivity) { "running" -> "walking"; "walking" -> "cycling"; else -> "running" }
            renderKey = ""; render()
        }
        button(if (distanceTarget) "Work target: metres" else "Work target: seconds") {
            draftNumbers.forEach { (key, value) -> intervalDraft[key] = value.text.toString() }
            // Targets with different units must be entered deliberately.
            intervalDraft["work"] = ""
            distanceTarget = !distanceTarget
            renderKey = ""; render()
        }
        draftNumbers.clear()
        val prefs = getPreferences(MODE_PRIVATE)
        listOf("warmup" to "Warm-up seconds (0 skips)", "work" to if (distanceTarget) "Work metres" else "Work seconds", "recovery" to "Recovery seconds (0 skips)",
            "repeats" to "Number of work stages", "cooldown" to "Cool-down seconds (0 skips)").forEach { (key, title) ->
            label(title, 12f, muted)
            val input = EditText(this).apply {
                inputType = InputType.TYPE_CLASS_NUMBER; textSize = 16f; setTextColor(ink)
                setSingleLine(true)
                imeOptions = android.view.inputmethod.EditorInfo.IME_ACTION_DONE
                contentDescription = title; minHeight = dp(48)
                val preferenceKey = if (key == "work") "interval-work-${if (distanceTarget) "m" else "s"}" else "interval-$key"
                setText(intervalDraft[key] ?: prefs.getString(preferenceKey, if (key in setOf("warmup", "recovery", "cooldown")) "0" else ""))
            }
            draftNumbers[key] = input
            content.addView(input, LinearLayout.LayoutParams(-1, -2))
        }
        builderError = label("", 12f, muted)
        button("Review & start", true) {
            try {
                fun number(key: String): Int = draftNumbers.getValue(key).text.toString().toIntOrNull()
                    ?: error("Enter whole numbers in every field.")
                val plan = if (distanceTarget) WatchWorkoutPlans.distanceIntervals(draftActivity, number("warmup"), number("work"), number("recovery"), number("repeats"), number("cooldown"))
                    else WatchWorkoutPlans.intervals(draftActivity, number("warmup"), number("work"), number("recovery"), number("repeats"), number("cooldown"))
                prefs.edit().apply {
                    putBoolean("interval-distance-mode", distanceTarget)
                    draftNumbers.forEach { (key, value) ->
                        val preferenceKey = if (key == "work") "interval-work-${if (distanceTarget) "m" else "s"}" else "interval-$key"
                        putString(preferenceKey, value.text.toString())
                    }
                }.apply()
                explainStart(draftActivity, WatchWorkoutPlanCodec.encode(plan))
            } catch (error: Exception) { builderError?.text = error.message ?: "Check your interval targets." }
        }
        button("Cancel") { openDestination(null) }
    }

    private fun updatePlayback() {
        val execution = WatchExerciseService.playback.value?.takeIf { it.sessionId == displayedSession?.id } ?: return
        val stage = execution.currentStage
        val body = when {
            execution.plan == null -> "Laps: ${execution.lapCount}"
            execution.completed -> "Outline complete · recording continues\nLaps: ${execution.lapCount}"
            stage != null -> "Stage ${execution.stageIndex + 1}/${execution.plan.stages.size} · ${stage.label}\n" +
                (stage.durationMillis?.let { "${duration(execution.stageProgressMillis)} / ${duration(it)}" }
                    ?: "${execution.stageProgressMeters?.toInt()?.toString() ?: "—"} / ${stage.distanceMeters?.toInt()} m") +
                "\nLaps: ${execution.lapCount}"
            else -> ""
        }
        playbackText?.setChangedText(body + (execution.autoLapDistanceMeters?.let { "\nAuto-lap: ${it.toInt()} m at recorded updates" } ?: "") +
            (execution.warning?.let { "\n$it" } ?: ""))
    }

    private fun updateMetrics(session: WatchSession) {
        if (metricViews.isEmpty()) return
        val live = screen == "recording" && session.state != "save_failed"
        val now = System.currentTimeMillis()
        fun fresh(at: Long?) = !live || (session.state == "active" && isFreshWatchSample(at, now))
        val freshness = (if (fresh(session.heartRateAtMs)) 1 else 0) or
            (if (fresh(session.cadenceAtMs)) 2 else 0) or (if (fresh(session.speedAtMs)) 4 else 0) or
            (if (fresh(session.dynamicsAtMs)) 8 else 0)
        if (lastMetricSession == session && lastMetricFreshness == freshness && lastMetricScreen == screen) return
        lastMetricSession = session; lastMetricFreshness = freshness; lastMetricScreen = screen
        fun number(value: Double?, places: Int = 0) = validWatchMeasurement(value)
            ?.let { String.format(Locale.getDefault(), "%.${places}f", it) } ?: "—"
        fun metric(key: String, text: String) { metricViews[key]?.setChangedText(text) }
        metric("distance", number(session.distanceMeters?.div(1000), 2))
        metric("time", duration(session.activeMillis))
        metric("heart", if (fresh(session.heartRateAtMs)) number(session.heartRateBpm) else "—")
        metric("cadence", if (fresh(session.cadenceAtMs)) number(session.cadenceSpm) else "—")
        metric("steps", session.steps?.takeIf { it >= 0 }?.toString() ?: "—")
        val speed = session.speedMps?.takeIf { it.isFinite() && it > 0.0 }
        metric("pace", if (fresh(session.speedAtMs) && speed != null) {
            val seconds = (1000.0 / speed).roundToInt()
            if (seconds in 1..3599) String.format(Locale.getDefault(), "%d:%02d", seconds / 60, seconds % 60) else "—"
        } else "—")
        metric("calories", number(session.caloriesKcal))
        metric("elevation", number(session.elevationMeters))
        val dynamics = fresh(session.dynamicsAtMs)
        metric("stride", if (dynamics) number(session.strideLengthMeters, 2) else "—")
        metric("contact", if (dynamics) number(session.groundContactMillis) else "—")
        metric("oscillation", if (dynamics) number(session.verticalOscillationMeters?.times(100), 1) else "—")
        metric("ratio", if (dynamics) number(session.verticalRatio, 2) else "—")
    }

    private fun explainStart(activity: String, planJson: String? = null) {
        // A newer launch shortcut replaces the old confirmation; never leave a
        // Walk dialog visible after the person explicitly chose Ride.
        startDialog?.dismiss()
        selectedPlanJson = planJson
        selectedAutoLapMeters = autoLapMeters
        val outlineReview = planJson?.let { raw ->
            WatchWorkoutPlanCodec.decode(raw).stages.groupBy { it.label.substringBefore(' ') }.entries.joinToString("\n") { (kind, stages) ->
                val first = stages.first()
                val target = first.durationMillis?.let(::duration)
                    ?: String.format(Locale.getDefault(), "%.0f m", first.distanceMeters)
                "${stages.size} × $target ${kind.lowercase()}"
            }
        }
        startDialog = showRoundConfirmation(
            title = "Start ${activityName(activity).lowercase()}?",
            message = (if (planJson == null) "Activity access is required.\nHeart rate and GPS are optional."
                else "$outlineReview\nCues follow recorded updates and may be delayed.") + "\nAuto-lap: ${autoLapLabel()}",
            positive = "Start",
            onDismiss = { startDialog = null },
        ) { requestWorkoutPermissions(activity, WatchExerciseService.ACTION_START) }
    }

    private fun confirmFinish() {
        showRoundConfirmation(
            title = "Finish workout?",
            message = "End recording and save\nto this watch.",
            positive = "Save",
        ) { command(WatchExerciseService.ACTION_FINISH) }
    }

    /** A full-screen watch dialog avoids handset alert-button clipping at round edges. */
    private fun showRoundConfirmation(
        title: String,
        message: String,
        positive: String,
        negative: String = "Cancel",
        onDismiss: () -> Unit = {},
        onConfirm: () -> Unit,
    ): Dialog {
        confirmationDialog?.dismiss()
        val display = resources.displayMetrics
        val round = resources.configuration.isScreenRound
        val body = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            val side = if (round) (display.widthPixels * .15f).roundToInt() else dp(18)
            val cap = if (round) (display.heightPixels * .10f).roundToInt() else dp(16)
            setPadding(side, cap, side, cap)
        }
        val dialogScroll = ScrollView(this).apply {
            setBackgroundColor(Color.BLACK)
            isFillViewport = true
            isVerticalScrollBarEnabled = true
            addView(body, FrameLayout.LayoutParams(-1, -2))
        }
        val dialog = object : Dialog(this, android.R.style.Theme_Material_NoActionBar) {
            override fun onGenericMotionEvent(event: MotionEvent): Boolean {
                if (event.action == MotionEvent.ACTION_SCROLL && event.isFromSource(InputDevice.SOURCE_ROTARY_ENCODER)) {
                    val pixels = -event.getAxisValue(MotionEvent.AXIS_SCROLL) *
                        ViewConfiguration.get(context).scaledVerticalScrollFactor
                    dialogScroll.smoothScrollBy(0, pixels.roundToInt())
                    return true
                }
                return super.onGenericMotionEvent(event)
            }
        }
        body.addView(TextView(this).apply {
            text = title
            textSize = 18f
            setTextColor(ink)
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            gravity = Gravity.CENTER
            isAccessibilityHeading = true
            includeFontPadding = false
        }, LinearLayout.LayoutParams(-1, -2))
        body.addView(TextView(this).apply {
            text = message
            textSize = 12f
            setTextColor(muted)
            gravity = Gravity.CENTER
            includeFontPadding = false
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(7); bottomMargin = dp(10) })
        val actions = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        actions.addView(actionButton(negative) { dialog.dismiss() }.apply { textSize = 13f },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = dp(3) })
        actions.addView(actionButton(positive, primary = true) {
            dialog.dismiss()
            onConfirm()
        }.apply { textSize = 13f }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = dp(3) })
        body.addView(actions, LinearLayout.LayoutParams(-1, -2))
        dialog.setContentView(dialogScroll)
        dialog.setOnDismissListener {
            if (confirmationDialog === dialog) confirmationDialog = null
            onDismiss()
        }
        confirmationDialog = dialog
        dialog.show()
        dialog.window?.apply {
            setBackgroundDrawable(ColorDrawable(Color.BLACK))
            decorView.setPadding(0, 0, 0, 0)
            setLayout(-1, -1)
        }
        return dialog
    }

    private fun requestWorkoutPermissions(activity: String, action: String) {
        pendingActivity = activity
        pendingCommand = action
        val permissions = WearPermissions.required(this).filter {
            checkSelfPermission(it) != android.content.pm.PackageManager.PERMISSION_GRANTED
        }
        if (permissions.isEmpty()) startPendingWorkout() else requestPermissions(permissions.toTypedArray(), PERMISSION_REQUEST)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == PERMISSION_REQUEST) startPendingWorkout()
    }

    private fun startPendingWorkout() {
        val activity = pendingActivity ?: return
        val action = pendingCommand ?: return
        pendingActivity = null
        pendingCommand = null
        if (!WearPermissions.hasActivity(this)) {
            showRoundConfirmation(
                title = "Activity access",
                message = "Allow physical activity in app settings to record.",
                positive = "Settings",
                negative = "Close",
            ) { startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName"))) }
            return
        }
        command(action, activity)
    }

    private fun command(action: String, activity: String? = null) {
        try {
            val intent = Intent(this, WatchExerciseService::class.java).setAction(action)
            activity?.let { intent.putExtra(WatchExerciseService.EXTRA_ACTIVITY, it) }
            if (action == WatchExerciseService.ACTION_START) {
                intent.putExtra(WatchExerciseService.EXTRA_AUTO_LAP_METERS, selectedAutoLapMeters.toDouble())
                selectedPlanJson?.let { intent.putExtra(WatchExerciseService.EXTRA_WORKOUT_PLAN, it) }
                selectedPlanJson = null
            }
            if (action == WatchExerciseService.ACTION_START || action == WatchExerciseService.ACTION_RECOVER) {
                startForegroundService(intent)
                if (action == WatchExerciseService.ACTION_START) {
                    screen = "home"
                    displayedSession = null
                    renderKey = ""
                }
            } else {
                startService(intent)
            }
            lastServiceMessage = null
        } catch (_: Exception) {
            lastServiceMessage = "The watch could not start that action. Check app permissions and try again."
        }
        render()
        if (resumed) scheduleTick()
    }

    private fun scheduleTick() {
        handler.removeCallbacks(tick)
        handler.post(tick)
    }

    private fun TextView.setChangedText(value: String) {
        if (!text.contentEquals(value)) text = value
    }

    private fun autoLapLabel() = if (autoLapMeters == 0) "Off" else "$autoLapMeters m"

    private fun openOptions() {
        if (screen == "builder") draftNumbers.forEach { (key, input) -> intervalDraft[key] = input.text.toString() }
        optionsReturnScreen = screen
        screen = "options"; renderKey = ""; render()
    }

    private fun optionsScreen() {
        label("Workout options", 20f, ink, true)
        label("Auto-lap applies to your next workout. A lap ends at a measured update; delayed batches are not exact-distance splits. Manual laps restart the distance target. After missing/reset distance, the target restarts and the affected lap distance stays unknown.", 12f, muted)
        label("Auto-lap: ${autoLapLabel()}", 14f, green, true)
        AUTO_LAP_OPTIONS.forEach { metres ->
            button(if (metres == 0) "Auto-lap off" else "Every $metres m", primary = metres == autoLapMeters) {
                if (getPreferences(MODE_PRIVATE).edit().putInt("auto-lap-metres", metres).commit()) {
                    autoLapMeters = metres; lastServiceMessage = null; renderKey = ""; render()
                } else { lastServiceMessage = "Could not save auto-lap preference. Try again."; render(); revealStatus() }
            }
        }
        label("Focus view keeps distance, active time, HR, cadence and recording controls on-screen. Full metrics remain available during recording.", 12f, muted)
        button(if (focusedMetrics) "Default view: Focus" else "Default view: Full") {
            focusedMetrics = !focusedMetrics
            getPreferences(MODE_PRIVATE).edit().putBoolean("focused-metrics", focusedMetrics).apply()
            renderKey = ""; render()
        }
        button("Back") { screen = optionsReturnScreen; renderKey = ""; render() }
    }

    private fun metricRow(leftKey: String, leftTitle: String, rightKey: String, rightTitle: String) {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = GradientDrawable().apply {
                cornerRadius = dp(14).toFloat()
                setColor(panel)
            }
            setPadding(dp(3), dp(3), dp(3), dp(3))
        }
        fun cell(key: String, title: String) {
            val column = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                gravity = Gravity.CENTER
                setPadding(dp(2), dp(2), dp(2), dp(2))
            }
            val value = TextView(this).apply {
                text = "—"
                setTextColor(if (key == "distance") green else ink)
                gravity = Gravity.CENTER
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                includeFontPadding = false
                maxLines = 1
                setAutoSizeTextTypeUniformWithConfiguration(14, 24, 1, TypedValue.COMPLEX_UNIT_SP)
            }
            column.addView(value, LinearLayout.LayoutParams(-1, dp(29)))
            metricViews[key] = value
            // Keep the unit attached to the value when TalkBack focuses this cell.
            column.isScreenReaderFocusable = true
            column.addView(TextView(this).apply {
                text = title
                textSize = 10f
                setTextColor(muted)
                gravity = Gravity.CENTER
                includeFontPadding = false
            }, LinearLayout.LayoutParams(-1, -2))
            row.addView(column, LinearLayout.LayoutParams(0, -2, 1f))
        }
        cell(leftKey, leftTitle)
        cell(rightKey, rightTitle)
        content.addView(row, LinearLayout.LayoutParams(-1, -2).apply {
            topMargin = dp(3)
            bottomMargin = dp(3)
        })
    }

    private fun label(value: String, size: Float, color: Int, bold: Boolean = false): TextView {
        return TextView(this).apply {
            text = value
            textSize = size
            setTextColor(color)
            gravity = Gravity.CENTER
            setPadding(0, dp(3), 0, dp(3))
            if (bold) typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            content.addView(this, LinearLayout.LayoutParams(-1, -2))
        }
    }

    private fun button(title: String, primary: Boolean = false, action: () -> Unit) {
        content.addView(actionButton(title, primary, action), LinearLayout.LayoutParams(-1, -2).apply {
            topMargin = dp(5); bottomMargin = dp(5)
        })
    }

    private fun actionButton(title: String, primary: Boolean = false, action: () -> Unit): Button {
        return Button(this).apply {
            text = title
            textSize = 14f
            typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            isAllCaps = false
            minimumHeight = dp(48)
            minHeight = dp(48)
            setPadding(dp(6), dp(8), dp(6), dp(8))
            setTextColor(if (primary) Color.BLACK else ink)
            backgroundTintList = null
            val shape = GradientDrawable().apply {
                cornerRadius = dp(28).toFloat()
                setColor(if (primary) green else panel)
            }
            background = RippleDrawable(ColorStateList.valueOf(if (primary) 0x33000000 else 0x33FFFFFF), shape, null)
            setOnClickListener { action() }
        }
    }

    private fun dp(value: Int) = (value * resources.displayMetrics.density).roundToInt()
    private fun activityName(value: String) = when (value) { "walking" -> "Walk"; "cycling" -> "Ride"; else -> "Run" }
    private fun duration(millis: Long): String {
        val seconds = millis.coerceAtLeast(0) / 1000
        return if (seconds >= 3600) String.format(Locale.getDefault(), "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
        else String.format(Locale.getDefault(), "%02d:%02d", seconds / 60, seconds % 60)
    }

    companion object {
        private val AUTO_LAP_OPTIONS = listOf(0, 500, 1_000, 2_000, 5_000)
        private const val PERMISSION_REQUEST = 42
        private const val EXPORT_REQUEST = 43
        private val LIVE_STATES = setOf("starting", "active", "paused", "save_failed")
    }
}
