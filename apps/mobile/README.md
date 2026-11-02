# Neuron mobile

Neuron mobile is a standalone, Android-first fitness application. It does not
require a login, cloud account, FastAPI server, or active internet connection to
record a workout, keep its history, or calculate its local metrics. The phone's
SQLite data is authoritative unless its owner deliberately enables a future
sync destination.

## Local data and recording model

1. The native Kotlin foreground service owns active GPS recording and writes
   location points to a small crash-safe native SQLite buffer.
2. The React Native app drains those points into its canonical on-device SQLite
   workout store, which also keeps workout state, pause timing, and local
   history.
3. The UI and local analytics read that store. A completed workout stays on the
   phone even when there is no network.
   Native workout outlines and lap checkpoints occupy a separate table in the
   native recorder database; routine route-buffer draining does not remove them.
4. A future companion-web sync will be explicitly enabled, encrypted and
   signed, and use stable IDs so retries cannot duplicate a workout. It is not a
   dependency of the recorder.

The source tree retains an authenticated companion-sync client for future
contract testing, but the standalone mobile entry point does not import it, so
the standalone release bundle contains no companion API client. The release
also intentionally has no Android `INTERNET` permission, so neither recording
nor a production release can silently contact a companion service. A
sync-enabled release must be a separate, user-consented product choice with its
own account and consent flow.

## Run on Android without a backend

For an installable phone APK that includes the application bundle, run
`bash scripts/build-preview-apks.sh` from the repository root. This produces
`dist/apk/neuron-android-preview.apk` and the corresponding Wear OS APK. The
**Neuron Preview** identity keeps its test data separate from an existing
Neuron installation. It needs no Metro server and has no network permission.
These are explicitly test-key-signed previews, not production releases. See
[installation and verification](../../docs/test-plans/preview-apks.md).

For a smaller additional phone preview targeting modern ARM64 devices, run
`bash scripts/build-android-device-preview.sh` from the repository root. Its
output paths are `dist/apk/neuron-android-arm64-preview.apk` and
`dist/apk/SHA256SUMS-arm64`. The script preserves the universal APK already in
`dist/apk`; it replaces the intermediate phone preview APK in Gradle's build
directory. Use the universal preview for an x86_64 emulator. Both phone variants
use the same Preview application identity and test signer, so they update the
same Preview installation rather than creating two independent data stores.
An artifact's existence, manifest, checksum and device validation must be checked
after its build; these commands do not establish that a current build has passed.

The repository's `neuron_api_35` emulator and JDK/SDK environment are configured from the repository root:

```bash
source scripts/android-env.sh
scripts/run-android-emulator.sh
```

Use `NEURON_EMULATOR_HEADLESS=1 scripts/run-android-emulator.sh` where a visible emulator window is unavailable. Then start the app:

```bash
# apps/mobile
source ../../scripts/android-env.sh
ANDROID_SERIAL=emulator-5554 npm run android
```

No `.env` file, API URL, or credential is needed for standalone use. Do not put
a bearer token in an `EXPO_PUBLIC_*` variable: it would be bundled into the
application. A future companion sign-in flow must provide a short-lived token
in memory only after the owner has opted in.

This app uses a locally built Expo development client, rather than Expo Go,
because its SQLite and foreground-service location modules are native Android
code. Metro is required while developing, but it is not a product backend; a
packaged Android release carries its own application bundle and has no required
network permission. The emulator/development installation is deliberately not
that release artifact: `standaloneDebug` needs development `INTERNET` and
cleartext access to load Metro and can include debug/dependency permissions.
Do not use its manifest or network capability as privacy or distribution
evidence; those claims apply only to a freshly built `standaloneRelease` APK.

## Android product flavors

The `standalone` flavor is the default local-first product; its package
identity remains `com.neuron.fitness` and its release manifest contains no
Health Connect permission or client code. `npm run android` explicitly builds
that flavor's `standaloneDebug` development/emulator variant, not a
distributable privacy-equivalent release; inspect `standaloneRelease` for the
packaged permission boundary.

`npm run android:health-import` builds the separate experimental
`healthImportDebug` identity (`com.neuron.fitness.healthimport`). It exists only
to keep an opt-in Health Connect boundary isolated. It alone includes the
Health Connect client, `READ_EXERCISE`, package visibility, privacy-rationale
entry points, and a native `NeuronHealthImport` bridge. That bridge can check
provider availability, show the system exercise-session consent screen after an
explicit future UI action, and read one bounded, recent, metadata-only preview
page.

It has no current UI caller and does **not** save, merge, upload, sync, delete,
or analyse Health Connect records. It requests no route, heart-rate, sleep,
history, background-read, or write access. Do not treat it as a feature-complete
or distributable health-data product.

## Local analytics and sensor limits

The app can deterministically calculate GPS route, distance, elapsed/active
recording time, pace or speed, and splits from the points it captured. “Active
time” excludes manual pauses and any native recorder interruption boundary; it
is not an auto-detected moving-time claim. Android persists both an open native
pause/recovery boundary and a cumulative ledger of closed pause/recovery
intervals, including notification Pause → Resume cycles that occur while React
Native is unavailable. It never substitutes a later React Native reload time,
so downtime after a service loss is conservatively excluded exactly once. It
should calculate training summaries from those local records rather than relying
on a hosted analytics service.

On-demand kilometre split detail is deliberately stricter than a workout's
headline distance: it is calculated only from a continuous local GPS trace and
is withheld when a recording has a pause or recorder interruption, GPS reacquisition, malformed
point, long sample gap, implausible jump, or too little recorded route. The app
does not fill those gaps with estimated pace.

After a completed workout, a person may optionally save a whole-number 1–10
self-reported exertion check-in. It stays in that local workout record and is
summarized separately from the GPS/effort estimate; it never changes training
load, coaching, or a claim about heart rate, recovery, readiness, injury risk,
or physiology. Clearing a rating is an explicit local action. If a future
companion upload is enabled, a rating present in the initial opted-in payload
may be preserved as metadata, but later rating changes remain local until a
mutable-record sync protocol is deliberately designed and enabled.

After a completed workout, a person may also save up to eight short personal
labels, such as `commute` or `after work`. Labels are private descriptive
metadata, normalized and stored separately from the GPS trace and recorder
state. They are not included in analytics, goals, calendar completion, GPX,
or the dormant companion payload, and they do not imply performance, health,
fitness, recovery, readiness, injury risk, coaching, or medical advice. They
are available only for an existing completed local workout and are removed with
that workout when its local history is explicitly cleared.

It must not fabricate heart rate, HRV, sleep, power, recovery/readiness, VO2
max, or race predictions. Those need compatible, user-authorized sensor data
and a separately validated model. Health Connect code and its dependency are
excluded from this standalone release. GPS itself can be inaccurate indoors,
near tall buildings, under tree cover, or during poor satellite reception.

## Local goals and planning

Weekly session, distance, and active-time goals are optional local records with
fixed device-local time windows. Their progress counts completed local workouts
only; it is not a forecast, readiness score, or injury-risk assessment.

The same on-device goal store also supports a small set of optional private
28-day personal challenges, including session, distance, active-time, and
running-distance objectives. Their exact local-civil-day window is fixed when
the owner chooses one, and progress is recalculated only from retained
completed local workouts. They are not a leaderboard, badge, shared challenge,
performance prediction, fitness/readiness score, coaching, or medical advice.
Clearing workout history can lower or remove derived progress but keeps the
challenge definition until the owner explicitly removes it.

The on-device training calendar records owner-authored Run, Walk, or Ride
intentions for an explicit civil day. A person can move a scheduled entry to
tomorrow, skip it, or explicitly link one matching completed local workout.
Moving keeps the prior entry as rescheduled rather than quietly rewriting its
date. Neuron never auto-completes a plan from GPS. When an owner intentionally
clears a linked completed workout, Neuron clears that calendar entry's matching
workout ID and completion time too, while retaining its plan title, civil date,
and any reschedule audit link as separate local plan data. The entry is shown
as completion-cleared rather than converted into a missed, skipped, or live
session.
The current calendar is a local organizer, not an adaptive training plan,
medical recommendation, or generated coaching prescription.

Saved sessions are small, reusable on-device outlines that can be scheduled
into that calendar. The current library offers neutral manual-stage `Open
session` and `Flexible blocks` layouts for Run, Walk, and Ride; it does not
prescribe pace, duration, distance, effort, recovery, or performance. The owner
can now start a separate native execution using the workflow below.

Saving or scheduling an outline cannot start, pause, finish, or automatically
complete a GPS recording. The current Saved sessions interface retains a
template while any local calendar entry, including retained history, references
it so the plan does not lose its local stage identity. That is an application
workflow guard, not a database foreign-key constraint.

## Phone workout guide and manual laps

In **Plan → Saved sessions**, choose **Set targets & start**. Each stage can
remain manual or receive an owner-entered duration in seconds or distance in
metres. **Review session** shows the actual targets before **Start this session**
requests recording permissions and starts GPS. Saving or scheduling an outline
alone still does not start recording. Starting creates a new revision with a
copy of the outline and targets; later template changes cannot rewrite that
execution. The preparation is saved before the canonical workout is admitted,
so a failed recorder start can retain the selected targets for an explicit retry.

The **Today → Workout guide** card shows the current stage, observed stage time
and distance, manual lap count, **Mark lap**, and a confirmation-gated
**Next stage** control. Manual laps also work during an ordinary phone workout.
Commands name the current workout and the displayed stage/lap boundary; stale
commands cannot skip a different stage or change another workout. Completing
the outline keeps GPS recording open until the owner chooses **Finish**. It
does not mark a calendar entry completed.

The Android foreground service owns execution and durable checkpoints. React
timers only refresh visible information; they do not advance stages or schedule
cues. Time follows the recorder's native observed boundaries and pause ledger.
Each observation can cross at most one stage, and the next stage begins at that
observation rather than replaying missed transitions. Best-effort stage haptics
occur after the checkpoint is saved. GPS updates, screen-off behavior, stationary
periods and device settings can delay cues; this is not a precise background
interval timer. Physical-device continuity and battery validation remain needed.

Only eligible consecutive recorded GPS fixes contribute distance. Poor accuracy,
gaps, jumps, pauses and recorder recovery never produce interpolated distance.
After such a break, the stage's distance target restarts at the first reliable
fresh GPS baseline. The affected manual lap retains unknown distance; closing
that lap at a reliable baseline allows the next lap to measure fresh segments.
Execution distance can therefore differ from the workout's headline GPS distance.
These rules do not overwrite canonical route points or invent sensor readings.

History detail shows the retained outline checkpoint and the last 20 manual
laps; all saved laps remain in native storage, up to 1,000 per execution. Plans
are bounded to 128 stages, 6 hours or 100 km per stage, and 24 hours of combined
timed targets. These are storage/input limits, not recommended training targets.
An execution write failure does not discard GPS history. A retained terminal
handoff can repair a missed final player checkpoint; otherwise the detail labels
the last durable checkpoint without claiming final completion. A regressed
terminal clock retains the last observed active time and displays a warning.
Dedicated full phone-execution archive export remains future work.

## Gear and calendar trends

**Progress → Gear** stores named footwear or bicycles locally. One compatible
primary gear item can be assigned to a completed phone workout: footwear for
Run/Walk, bicycles for Ride. Assignments can be moved or removed. Retiring gear
preserves its history; deleting gear removes its assignments while retaining
workouts. Reported prior kilometres remain separately labeled from recorded
workout distance. Neither figure is a wear measurement, replacement
recommendation or injury-risk score. Clearing phone history removes matching
assignments and recorded mileage but retains gear definitions and reported
prior use.

**Progress → Calendar trends** presents 12 Monday-based weeks or 6 calendar
months for Run, Walk or Ride, using the device's local calendar. The current
period is explicitly partial. It summarizes completed phone workouts' distance,
active time and count; watch imports, prior gear use, malformed/future records
and conflicting duplicate identities do not contribute. Removing a workout
recalculates these totals. The trend scan uses workout summaries without parsing
routes. Gear lists and assignment pickers are paged, and Progress panels are
memoized. Display clocks and the workout guide's polling stop while the app is
backgrounded; native recording remains independent and the existing recovery
and route-draining logic is unchanged. JavaScript draining still requires a
running React Native runtime.

## Product direction

### Explicit watch archive import

Settings now includes **Watch archives → Import watch workout**. The Android
system document picker reads one owner-selected JSON file (maximum 16 MiB),
then Neuron shows a separate confirmation before saving it. The picker adds no
network or broad storage permission; a document provider selected by the owner
can have its own network behavior. No folder-wide or persistent URI access is
retained.

The bounded [watch archive v1/v2 contracts](../../packages/workout-schemas/README.md)
preserve source/app/session IDs, unknown summary values, metric units and
original provider/wall timestamps. The phone stores these imports in a separate
SQLite database. They never start or alter the phone recorder and do not enter
phone GPS history, gear mileage, trends, goals, scores or calendar completion. File-provided source
identity is not an authenticated watch connection.

Repeated identical imports do not create duplicates. Version 2 adds an optional
immutable execution snapshot: the watch's saved outline, stage transitions,
manual/automatic lap source and values, and automatic-lap setting. An older
version 1 import, or version 2 import without execution, can gain this snapshot
only when its normalized source, session and sensor data match exactly. Its
original import time and summary stay unchanged. An older or execution-less
archive cannot erase saved execution. Once execution exists, conflicting later
snapshots are rejected, including an attempt to replace a retained checkpoint
with a different final execution; this is enrichment of absent detail, not a
mutable synchronization protocol.

Conflicting content with the same source/session identity is rejected. Each imported copy has a confirmed
delete action; an ID-only deletion marker prevents an old archive from restoring
the deleted data on that installation. This deletes neither the original file
nor the watch's copy. The phone GPS Clear history control does not remove these
separate imported copies.

Imported history is paged, with **Older watch imports** and **Most recent watch
imports** controls so older records remain accessible for review and deletion.

Sensor detail shows sampled points, observed range, sample mean and largest
sample gap. It never draws a connecting line across gaps. Version 1 contains no
lap/player detail; version 2 shows the saved execution separately and labels
whether it is ended or only a retained checkpoint. Neither version contains
routes or pause/sensor-availability events, so these imports do not provide
time-weighted averages, coverage, time in zones or physiological scores.
Archives are plaintext private sensor data; automatic
encrypted phone–watch synchronization remains separate future work.

Neuron now also has an independent [native Wear OS application](../wear-os/README.md)
for on-watch recording and Health Services sensor measurements, with Galaxy
Watch8 as the first physical validation target. It has its own local store;
explicit file export/import provides manual transfer, while automatic
watch-to-phone synchronization remains future work. Its sensor permissions do not
change the standalone phone APK. The [watch feature plan](../../docs/product/wear-os-galaxy-watch8.md)
tracks the remaining advanced integrations and device tests.

The mobile app is growing toward an original training companion with local
goals and private challenges, an explicit local training calendar, owner-targeted native session execution,
privacy-preserving route export, and an activity-first interface. It will pursue comparable user outcomes to training
and fitness subscriptions without copying another product’s UI, plans,
algorithms, maps, or content. The delivery gates and implementation boundaries
are documented in [the repository product roadmap](../../docs/product/competitive-feature-roadmap.md).

## Privacy posture for the standalone release

- Release builds omit `INTERNET`, disable Android Auto Backup, and explicitly
  exclude cloud backup and device-to-device extraction. They request only
  foreground location, foreground-service location, and notification access,
  plus the normal Android `VIBRATE` permission for best-effort stage haptics.
- Route points live in app-private SQLite on the phone. Neuron does not upload
  them or make a Neuron server request in the standalone release. Android may
  still use system-assisted location providers where the device enables them.
  Device security, screen lock, and full-disk encryption remain the owner’s
  platform controls.
- A completed workout can be exported through an explicit **Share GPX**
  confirmation. The generated file contains only valid recorded GPS
  coordinates and eligible recorded timestamps—never invented elevation, heart
  rate, cadence, power, or health metrics. Before the file is prepared, Neuron
  re-reads every saved local route-privacy zone and fails closed if it cannot
  read or validate them. An owner can create a 200 m or 500 m circular zone
  from a valid recorded start or end, then pause, re-enable, or remove it. An
  active zone suppresses matching points plus a small GPS guard and preserves
  hard GPX segment breaks; it never changes the canonical workout. A zone can
  reduce disclosure, not guarantee anonymity after a file leaves the device.
  The share flow warns that remaining GPX points can expose locations, writes
  the file temporarily only to app cache, and removes Neuron's cache copy after
  the system share sheet returns. A chosen receiving app or destination can
  retain its own copy. FIT/CSV export, import, and remote deletion remain
  future work.
- The in-app **Clear history** control is confirmation-gated. It snapshots only
  completed canonical workout IDs, clears each matching redundant native safety
  buffer and native outline/lap execution while its canonical record still
  exists, and then deletes exactly that snapshot. Only after that canonical
  commit does it discard a matching native terminal-stop handoff. If either
  native cleanup fails, it retains the canonical records and asks the person to
  retry; some native cleanup may already have completed. Ordinary post-finish
  safety-buffer draining retains execution. Clear history removes matching gear
  assignments but retains separate gear definitions, prior-use metadata, goals,
  saved outlines and calendar intentions; watch imports have their own confirmed
  deletion control. It deliberately preserves an
  active or paused recording and its recovery path, and it does not claim to
  delete an optional future companion/web copy.

Release artifacts are deliberately unsigned unless CI supplies all four private
signing values (`neuronReleaseStoreFile`, `neuronReleaseStorePassword`,
`neuronReleaseKeyAlias`, and `neuronReleaseKeyPassword`, or their documented
environment equivalents). Never distribute a debug-key-signed release.

## Deliberate boundaries

- Android requires a visible foreground-service notification while continuous
  location is being recorded. The service can recover its durable state after a
  React Native restart, but no app can guarantee GPS continuity after force-stop
  or every device maker's battery intervention; real-device validation remains
  essential.
- Health Connect is excluded from this standalone release. Any future import
  remains optional and consent-scoped, and must not affect the core recorder.
- The dormant companion client requires an explicit authenticated session and
  reserves a stable per-account device sequence before an upload. Production
  sync still needs a real opt-in identity flow, per-user encryption keys,
  pull/conflict policy, and clear deletion/export controls.
