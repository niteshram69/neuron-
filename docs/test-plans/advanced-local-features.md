# Advanced local features — preview verification

Date: 1 November 2026 (Asia/Kolkata). Scope: first implementation slice of
M0/M1/M3/M4. This is not completion of the full advanced-feature roadmap.

## Delivered

- Watch capability/permission screen, pending-command feedback and paged history.
- Watch-native owner-authored time/distance intervals, repeats, optional warm-up,
  recovery and cool-down, manual stage skip/laps, durable execution and transition
  haptics. Plan completion leaves recording active until the owner finishes it.
- Sample mean/range/count summaries, gap/clock-change flags and configurable HR
  zone sample counts. Laps with known distance-counter gaps/resets retain unknown
  distance; subsequent laps can establish a fresh baseline.
- Confirmed selected-workout deletion, preserving active/save-failed records and
  cascading only the selected terminal record's samples/execution.
- Bounded versioned JSON archive, watch document export and phone document import.
  Phone imports have separate storage, sensor dot plots, paging, idempotent writes,
  conflict rejection and deletion markers that block restoration by old files.

## Automated verification

| Check | Result |
| --- | --- |
| Phone TypeScript and existing analytics/domain suite | Passed, including 10 archive tests |
| Phone native unit tests | 32 passed |
| Watch native unit tests | 23 passed |
| Watch on-device instrumentation | 17 passed on API 36 emulator |
| Watch instrumentation scope | DB migration, transactional rollback, sample preservation, protected/cascading deletion, paged history with ties/new arrivals, player checkpoint/reload and legacy lap-baseline handling, shared archive contract |
| Watch lint | 0 errors; 9 warnings (SDK/dependencies/localization), 1 shortcut-usage hint |
| Both APKs | Build, signature, separate preview identity, non-debuggable configuration, embedded phone JS and permission checks passed |

Commands:

```bash
cd apps/mobile
npm run typecheck
npm run test:analytics
cd ../..
bash scripts/build-preview-apks.sh :app:testStandaloneDebugUnitTest \
  :wear:testDebugUnitTest :wear:assembleDebug :wear:assembleDebugAndroidTest :wear:lintDebug
# Install the debug/test watch APKs on the isolated Wear OS emulator, then:
adb -s emulator-5558 shell am instrument -w \
  com.neuron.fitness.test/androidx.test.runner.AndroidJUnitRunner
```

Instrumentation uses unique temporary SQLite directories; it never opens the
user's watch database. APK installation uses `-r` and preserves preview data.
The original `neuron_api_35` AVD was not used or modified.

## Emulator checks

Wear OS API 36, round 384px display: the capability screen reported supported
metrics and granted permissions. An earlier synthetic recording was recovered
and retained as a saved workout. A new owner-authored walk outline progressed
through timed work/recovery, paused without advancing, resumed, accepted a manual
lap and explicit skip, then showed outline completion while recording continued.
The owner explicitly saved the session. Its sample statistics, lap and observed
stage count appeared in detail. Deleting this new test session retained earlier
history. These are synthetic provider readings, not fitness measurements.

The final numeric editor was checked with the watch's on-screen keypad: Done
committed the field without advancing into another field. Start review displayed
the actual work/recovery targets; Cancel started no exercise. Both final previews
were reopened for review with no active test workout.

The watch emulator resolves CREATE_DOCUMENT to a system document stub that
returns without a destination. Successful file handoff was **not** demonstrated;
the app reports that no archive was saved. A compatible real document provider
is needed. Kotlin/TypeScript agreement is tested using the shared fixture, not
claimed as a physical watch-to-phone transfer test.

Phone API 35: selected the shared synthetic fixture through Android's real
document picker. Cancel left history unchanged; on-screen Confirm import saved
one separate record. Its plots showed HR sample mean 110 bpm (range 100–120,
3 readings, largest gap 3 seconds) and cadence 120 steps/min (1 reading).
The record survived force-stop/relaunch. Re-importing the exact file returned
duplicate without another row. A changed sample under the same identity was
rejected as a conflict, and a malformed archive was rejected before confirmation.
Confirmed imported-copy deletion removed the row; the original archive was then
blocked by its deletion marker. The prior phone GPS workout remained present.
Only synthetic test data was imported/deleted.

Testing exposed a disappearing Android confirmation dialog after picker return;
the final UI uses an on-screen review card with explicit Confirm import and
Cancel import actions. The corrected flow passed the checks above.

One initial phone emulator startup showed a System UI ANR and the host emulator
crashed. Retesting uses the same QA AVD/data with Vulkan disabled, one emulator
at a time. No app data was cleared to hide a failure.

Evidence: [watch capabilities](evidence/advanced-local/watch-capabilities.png),
[paused stage](evidence/advanced-local/watch-paused-stage.png),
[completed outline](evidence/advanced-local/watch-outline-complete.png),
[sample summary](evidence/advanced-local/watch-sample-summary.png),
[outline review](evidence/advanced-local/watch-outline-review.png),
[export destination feedback](evidence/advanced-local/watch-export-unavailable.png),
[phone sensor plots](evidence/advanced-local/phone-sensor-plots.png),
[duplicate detection](evidence/advanced-local/phone-duplicate.png),
[deletion marker](evidence/advanced-local/phone-deletion-marker.png).

## Boundaries and next gates

Archives are plaintext and bounded to 16 MiB/100,000 samples. Version 1 includes
terminal summaries and unclassified sensor samples, not routes, pauses,
availability events, laps or outline execution. Chosen document providers have
their own storage/network behavior. Deletion is local to the selected copy.

Zone percentages count samples, not time. No continuous coverage, time-weighted
mean, readiness, recovery or VO2 max is inferred. Health Services batching can
delay workout cues. No always-on precise interval alarm is claimed.

Physical Watch8 validation remains open in the
[device checklist](watch8-acceptance.md). Automatic phone–watch transfer, phone
native workout execution, watch route/navigation, coaching content, advanced
physiological models and web sync remain roadmap work.

Use [preview installation instructions](preview-apks.md). These APKs are signed
with a test key for personal review, not production distribution. Exact current
hashes are in [`dist/apk/SHA256SUMS`](../../dist/apk/SHA256SUMS).

Exact APK SHA-256 for this verification:

```text
5035cdb7265564e8c6f0c7b5040f75d29dba721128f3d40c30806f5005c7f65c  neuron-android-preview.apk
4e56df76bb93eb108ba5b3e130c96674b9a30821e2e96a047acabb08d55bba91  neuron-wearos-preview.apk
```
