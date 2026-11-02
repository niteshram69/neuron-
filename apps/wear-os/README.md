# Neuron for Wear OS

For self-contained installable APKs for both phone and watch, run
`bash scripts/build-preview-apks.sh` from the repository root. Install
`dist/apk/neuron-wearos-preview.apk` on the watch; this **Neuron Preview** app
uses a separate local history and a test signing key. See
[preview installation and verification](../../docs/test-plans/preview-apks.md).

Native Kotlin watch application, built independently from the phone UI. The
initial target is Samsung Galaxy Watch8, with capability-based support for other
Wear OS 3+ watches. **Physical Watch8 validation is pending**; emulator success
does not certify sensor accuracy, battery life, or Samsung firmware behavior.

## Implemented scope

- Explicit Run / Walk / Ride recording through Wear OS Health Services.
- A foreground service and ongoing workout notification own recording while
  the screen is off. Pause, resume, and confirmed finish controls are on-watch.
- Capability- and permission-filtered heart rate, exercise steps, step cadence,
  distance, speed, calories and elevation gain. Optional running dynamics are
  requested only when Health Services reports support. These are platform
  measurements/estimates; missing data is never replaced with invented values.
- App-private SQLite session snapshots and sampled sensor readings; recent
  sessions can be reviewed on the watch without the phone or a server.
- A round-aware black interface, large controls, rotary scrolling, stale-sample
  handling, and rendering only while the activity is resumed. No screen/wake
  lock or high-rate raw-sensor loop is required.
- Current Health Services ownership is checked before starting. Another app's
  workout is not deliberately replaced. Saved Neuron sessions can be restored
  when Health Services still owns the exercise; otherwise interruption is shown.
- **Watch & sensors** shows per-sport device capabilities, permission state and
  an entry to Android app permissions without starting an exercise.
- **Build intervals** creates owner-authored timed or distance work intervals,
  repeats and optional timed warm-up, recovery and cool-down. The native service
  stores the immutable outline and its execution checkpoint. Pause-aware stages,
  explicit skip and manual laps work independently of the phone. Completion of
  the outline leaves recording running until the owner finishes it. Transition
  haptics follow Health Services updates; screen-off batching can delay cues.
  This is not a precise always-on interval alarm or a generated training plan.
- **Workout options** offers optional auto-laps at 500, 1,000, 2,000 or 5,000 m,
  with **Off** as the default. The choice applies to the next workout and is
  included in start review. Automatic laps use recorded cumulative distance and
  end at the observed update; a delayed batch creates at most one lap, without
  interpolating exact-distance crossings. A manual lap restarts the automatic
  target. Missing/reset counters, distance changes while paused, timing
  regression and recorder reconnection require a fresh distance baseline. The
  affected lap's distance remains unknown. Manual and automatic lap sources are
  stored separately, and recording continues if the 1,000-lap limit is reached.
- **Focus view** keeps distance, active time, HR, cadence, guidance and recording
  controls visible. **Show all metrics** restores the complete measurement
  view during recording. Changing the view does not change collected data.
- Saved workouts have sample summaries, configurable HR zone bounds and manual
  and automatic lap detail. Means are sample means; zones count samples, not
  minutes. Missing or reset distance makes the affected lap distance unknown. No readiness,
  recovery, VO2 max or time-weighted HR claim is derived from these samples.
- Paged history reaches older workouts. **Delete workout** confirms deletion of
  one completed/interrupted/error session and cascades its samples/execution.
  An active, paused or save-failed session is protected.
- **Export workout** creates a bounded version-2 JSON archive through a chosen
  Android document destination. This requires a compatible document provider;
  many watches do not include one. It is a plaintext file containing times,
  terminal summary and sensor samples, with unclassified quality. Version 2
  adds available outline revisions/stages, execution checkpoints, observed
  stage events, manual/automatic laps and the auto-lap target. Export reads
  the summary, samples and execution in one SQLite transaction. Execution is
  explicitly marked **ended** or **checkpoint**; an older saved checkpoint is
  never presented as final execution. Routes, pause/availability events and
  per-sample accuracy flags remain absent. Files exceeding 16 MiB or 100,000
  samples are rejected instead of trimmed. The phone accepts both v1 and v2
  archives and retains their versioned semantics.
  Export failure preserves the original workout but may leave a partial file at
  the chosen destination. Providers can retain files or use their own network.

The watch and phone currently have separate authoritative stores. **Watch/phone
automatic transfer is not implemented.** A manually copied watch JSON archive
can be imported through the phone's Settings, with explicit consent and separate
storage. This APK shares the phone package identity and
development certificate in preparation for an opt-in Wear Data Layer protocol;
it does not contain a Data Layer sender, receiver, or backend client.

GPS can improve Health Services distance/speed when precise location is allowed.
This increment does not store a watch GPS route or offer watch GPX export. Step
cadence is not cycling pedal cadence. Steps refer to the workout, not a 24-hour
daily activity counter. Calorie totals are platform estimates. Saved instantaneous
readings are labelled as last recorded values, not workout averages.

## Build and install

From the repository root:

```bash
source scripts/android-env.sh
cd apps/mobile/android
./gradlew :wear:testDebugUnitTest :wear:assembleDebug :wear:assembleRelease
```

Artifacts are under `apps/wear-os/build/outputs/apk/`. Debug is installable for
testing; release is deliberately unsigned. No Metro, login, phone connection,
or backend is required by the watch application.

Release and Preview use R8 code optimization and resource shrinking. Health
Services and coroutines provide consumer rules; the local
[`proguard-rules.pro`](proguard-rules.pro) preserves Guava's narrow atomic-future
reflection boundary. Debug remains unminified. Keep the matching
`build/outputs/mapping/<variant>/mapping.txt` with each optimized artifact so
its crash traces can be decoded. Release signing remains separate from the
test-key-signed Preview.

Once a watch/emulator is connected through ADB, use its exact serial:

```bash
source scripts/android-env.sh
adb devices -l
adb -s WATCH_SERIAL install -r apps/wear-os/build/outputs/apk/debug/wear-debug.apk
adb -s WATCH_SERIAL shell am start -n com.neuron.fitness/com.neuron.fitness.wear.MainActivity
```

Alternatively `ANDROID_SERIAL=WATCH_SERIAL bash scripts/run-wear-os.sh` builds,
checks the device has the watch feature, installs and launches it.

Only use a Wear OS target for this APK: the package name matches the phone app.
Installing it onto a phone would attempt to replace the phone edition.

## Permissions and storage

Ask for permissions at workout start: activity recognition, optional heart rate,
optional precise location, and notifications. Android 16 / Wear OS 6 uses
`android.permission.health.READ_HEART_RATE`; older watches use `BODY_SENSORS`
(manifest limited to API 35). Recording uses foreground health/location service
types as appropriate. No passive/background health permission, Samsung proprietary
permission, Health Connect import permission, or Internet permission is requested.

Backups and device transfer are disabled. Uninstalling this watch application
removes its local records. Local deletion does not delete exported copies or a
phone's imported copy. These remain preview builds; the
[physical Watch8 acceptance checklist](../../docs/test-plans/watch8-acceptance.md)
is still open.

## Runtime efficiency

Static screens schedule clock refreshes at minute boundaries. Recording keeps
one-second freshness checks, and recorder state/command transitions trigger
immediate refreshes. The timer and state observers stop when the activity is
not resumed. Metric formatting is reused when its inputs and freshness have
not changed; unchanged text is not reassigned to views. Recording-screen
rebuilds preserve scroll position, and date/time formatters are reused.

Each sensor batch reuses a prepared SQLite insert statement inside the existing
transaction. Samples are still committed before a successful update is shown;
optimization adds no deferred sample buffer or weaker durability mode. A
comparative batch benchmark is included in instrumentation tests. These changes
reduce avoidable work and package contents; physical Watch8 battery and speed
claims still require device measurements.

## Advanced feature delivery

The [watch capability plan](../../docs/product/wear-os-galaxy-watch8.md) distinguishes
implemented recording and workout execution from later automatic phone transfer,
watch routes, daily activity, raw sensor integration and validated analytics. Samsung's own feature
list is not a list of automatically available third-party APIs.

## References

- [Health Services exercise recording](https://developer.android.com/health-and-fitness/health-services/active-data)
- [Wear OS sensor permissions](https://developer.android.com/health-and-fitness/health-services/permissions)
- [Health Services 1.1.0](https://developer.android.com/jetpack/androidx/releases/health)
- [Samsung Health Sensor SDK process](https://developer.samsung.com/health/sensor/process.html)

