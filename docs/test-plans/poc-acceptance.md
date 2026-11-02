# Neuron standalone Android acceptance plan

This is the release gate for the local-first Android application. A successful
build must record, analyse, and retain a workout with no account, backend,
network connection, or web application. Sync and web validation belong to the
separate companion phase at the end of this document.

`standaloneDebug` exists only for emulator/development review. It needs Metro
network access and may contain debug or dependency-contributed permissions, so
it is not a distributable privacy artifact. Every permission, no-network, and
backup assertion below applies to the freshly assembled `standaloneRelease`
APK only.

## 1. Standalone installation and privacy boundary

- Install the release APK on a clean Android 7+ device. Confirm the packaged
  release does not request `INTERNET`, storage, overlay, boot, or Health Connect
  permissions. It may request foreground location, foreground-service location,
  and notifications only when recording starts.
- Enable airplane mode before first launch. Start, pause, resume, finish, and
  review a workout. No screen may require sign-in, an API URL, or connectivity.
- Inspect the release manifest and verify `android:allowBackup="false"`. Confirm
  an Android backup does not contain `neuron.db` or `neuron_workout_engine.db`.
- Capture outbound traffic during the airplane-mode and normal-network tests.
  The standalone release must make no Neuron network request.
- Confirm the route preview is described as a local route sketch, not a
  downloadable/offline basemap.
- Create at least one completed native workout (including a retained raw safety
  buffer) and one active/recoverable workout, then use **Clear history**.
  Confirm it asks for confirmation, snapshots exact completed IDs, clears each
  matching redundant native buffer before deleting only those canonical
  records, and removes a matching terminal-stop handoff only after the
  canonical deletion commits. It must preserve the active workout and its
  native recovery buffer, and make no network or companion-delete request.
  Force native-buffer cleanup to fail in a test build and confirm no canonical
  completed record is removed.

## 2. Native GPS recorder and durable route handoff

- Start each supported activity type: run, walk, and ride. Confirm activity,
  elapsed time, active recording time, route-point count, distance, and
  pace/speed update locally. “Active time” must exclude manual pauses and must
  not be presented as motion-detected time.
- Verify an active Android foreground-service notification is visible and has
  Pause/Resume and Stop actions while a native workout is recording.
- Feed or walk a known short route, including a deliberately bad-accuracy point
  and an implausible GPS jump. Confirm the jump adds no artificial distance and
  that two nearby later points let route recording recover without drawing a
  misleading long connector.
- While recording, reload/restart the React Native runtime without stopping the
  service. Confirm the ordered native SQLite buffer drains every point exactly
  once after the UI returns, even if no bridge location event was received.
- Pause from both Neuron and the notification. Confirm native pause is
  acknowledged, the final pre-pause point is drained before the local record is
  marked paused, and no paused interval contributes to active time. Delay the
  React Native reconciliation after the notification action and confirm the
  stored native transition timestamp—not the later UI wake-up—sets the pause
  boundary.
- With React Native unloaded or reloading, use the notification to Pause, wait
  a measurable interval, Resume, then record again and Stop (repeat with two
  pause/resume cycles). Reopen Neuron and confirm each full native closed
  pause/recovery interval is excluded once from active time, while GPS points
  after Resume remain active. Repeat by choosing Finish in Neuron after the
  notification Stop; the retained terminal pause ledger must produce the same
  result without using the later JS wake-up time.
- Start a workout and immediately choose Finish before the foreground service
  has visibly started. Then start a different workout and exercise delayed old
  notification Pause, Resume, and Stop actions if the device exposes them.
  Neither a queued old Start nor a stale action may pause, stop, replace, or
  reopen the newer/finished session.
- In a test build, force the first native-buffer read to fail after Android has
  accepted Start. Confirm the canonical record stays **recording**, the native
  buffer is retried later, and a subsequent native Pause → Resume excludes
  only Android's durable pause interval (not real active time). Also force a
  post-checkpoint Start dispatch failure, immediately grant/retry Resume, and
  confirm its full native recovery interval is excluded from active time.
- Finish from both Neuron and the notification. Confirm Android stops location
  callbacks before the final native-buffer drain, the completed local workout
  contains the final point, and its native raw-point buffer is removed only
  after canonical Expo SQLite has committed successfully. Trigger notification
  Stop while JavaScript is unavailable, relaunch later, and confirm the
  terminal session ID/timestamp still bounds active time before finalization.

## 3. Recovery and lifecycle

- Lock a physical Android 12+ device for at least 20 minutes during a workout.
  Confirm the foreground notification remains visible and capture point count,
  battery change, manufacturer, Android version, and any service restart.
- Swipe the application task away while recording. Confirm the foreground
  service retains the route and a subsequent app launch reconnects to its
  durable session.
- Kill the service/process or reboot during a recording. The next launch must
  present a recoverable local session; it must never silently resume GPS or mark
  an incomplete workout as complete/synced. Confirm time between the last
  durable native point (or native transition) and the later app launch is not
  added to active time.
- Disable the selected location provider or revoke foreground location while
  recording. Confirm Android moves to a recoverable paused state, stops native
  location updates, never auto-resumes when the provider returns, and excludes
  the unavailable interval from active time.
- Exercise notification Stop while the app is visible and while it is not.
  Confirm the local record can be safely reviewed and finished, without an
  `E_NO_ACTIVE_SESSION` error or loss of the final buffered points.
- Force a canonical SQLite write failure in a test build. Confirm the native
  buffer remains intact and the in-memory high-water sequence does not skip the
  uncommitted point on retry.

## 4. Deterministic local analytics and safety

- Run `cd apps/mobile && npm run test:analytics`. The checked-in fixed-date
  regression suite covers inclusive 7/28-day windows, explicit device timezone
  grouping, invalid/incomplete record exclusion, load withholding, personal-best
  qualification, continuous GPS split eligibility/withholding, and elevated-load
  coaching safety.
- Unit-test fixed GPS records for route distance, pace/speed, active time,
  streaks, personal bests, continuous kilometre splits, and the conservative
  GPS/effort load estimate. A pause, GPS reacquisition, long point gap, or
  malformed trace must withhold split pace instead of bridging it.
  Outputs must be stable across reruns and device time zones.
- Verify 7-day/28-day summaries and coach suggestions continue to work with
  networking disabled and after an app restart.
- Confirm all estimated load is visibly labelled as GPS/effort-derived local
  analysis. With no compatible, approved sensor data, HRV, sleep, readiness,
  recovery, VO2 max, power, race predictions, and injury claims must remain
  unavailable rather than inferred.
- Finish a local session, add and clear a 1–10 self-reported exertion rating,
  then relaunch the app. Confirm it persists only with that local workout,
  appears separately from GPS/effort load, and never changes the displayed
  load, coach suggestion, or unavailable physiology/recovery boundaries.
- Confirm the standalone release requests no Health Connect permission. Any
  future import must be a separately consented phase and cannot alter historical
  local metrics silently.
- Assemble `standaloneRelease` and verify its merged manifest and runtime
  classpath contain no `android.permission.health.*`, Health Connect client, or
  `NeuronHealthImport` module. Test the experimental `healthImport` flavor
  separately: its preview-only bridge must not create or alter a local workout,
  analytics result, sync queue, or server request.

## 5. Device-quality evidence

- Compare a recorded outdoor route with a known reference route. Record device,
  OS version, route length, accuracy setting, point count, and distance variance.
- Repeat once with battery optimisation enabled and once with the documented
  exclusion applied, if applicable to the device maker.
- Test denied location permission, disabled location services, denied
  notifications, low storage, and interrupted app installation. Each must leave
  a clear local recovery path and must not fabricate a successful recording.
- Deny initial native recording permission or notification access, then grant
  it and choose Resume. Confirm the already-saved local session starts the
  matching native recorder instead of failing with a missing-native-session
  error, and the permission-wait interval stays excluded from active time.

## Future companion sync and web phase (not a standalone release gate)

Only after standalone acceptance is complete may a separate sync-enabled build
introduce authenticated, explicitly enabled upload. That phase must validate
per-user authorization isolation, encrypted/signed/idempotent uploads,
conflict/deletion/export policy, and matching Android/web records. The current
FastAPI and web workspace are development scaffolding for that later phase;
they must never become a dependency of this release.

## Release evidence

Attach the release APK permission report, mobile type-check and Kotlin compile
results, a real-device foreground/battery log, an airplane-mode recording
capture, a native-buffer reload/finish capture, and a known-route comparison.
CI also assembles the unsigned standalone release and rejects a packaged
`INTERNET`, storage, overlay, or boot permission. That artifact is build
evidence only; distribution additionally requires a private release signing
key and final signed-artifact verification.

Use the [standalone release evidence record](standalone-release-evidence.md) to
capture a candidate's device, APK, route, lifecycle, battery, no-network, and
known-limitation evidence in a consistent form.
