package com.neuron.fitness.workout

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build

/** Handles pause/resume/stop buttons from the ongoing workout notification. */
class WorkoutActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    if (
      action != WorkoutEngineContract.ACTION_PAUSE &&
      action != WorkoutEngineContract.ACTION_RESUME &&
      action != WorkoutEngineContract.ACTION_STOP
    ) {
      return
    }

    // PendingIntents can be delivered long after their notification was
    // replaced. UUID ownership alone is insufficient: a stale Pause/Resume
    // from the same workout could reverse a newer transition. Require the
    // durable compare-and-set token emitted with this notification.
    val expectation = intent.expectedWorkoutAction() ?: return

    val stateStore = WorkoutEngineStore(context)
    // If Android has already killed the service, a notification action must not
    // attempt to start a new location FGS from the background. Mark it for a
    // user-confirmed recovery when the app becomes visible again. The same
    // durable session admission applies here because this path mutates the
    // Store directly rather than handing the intent to the service.
    if (!WorkoutEngineRuntime.isServiceRunning()) {
      synchronized(WorkoutEngineRuntime.locationTransitionLock) {
        if (action == WorkoutEngineContract.ACTION_STOP) {
          stateStore.finishIfExpectedAction(expectation)
        } else {
          stateStore.markRecoveryRequiredIfExpectedAction(expectation)
        }
      }
      return
    }

    // Do not spin up (or enqueue work for) a foreground service for an old
    // notification. The service repeats this admission immediately before its
    // own state transition, so a newer session that wins after this check is
    // also protected.
    val admitted = synchronized(WorkoutEngineRuntime.locationTransitionLock) {
      stateStore.activeStatusForExpectedAction(expectation) != null
    }
    if (!admitted) return

    val serviceIntent = Intent(context, WorkoutTrackingService::class.java).apply {
      this.action = action
      putExpectedWorkoutAction(expectation)
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      context.startForegroundService(serviceIntent)
    } else {
      context.startService(serviceIntent)
    }
  }
}
