# Wear OS emulator evidence — 2026-11-01

Target: `neuron_wear_api_36`, Android API 36 / Wear OS 6, 384 × 384 round
display, emulator serial `emulator-5558`. This is a Google emulator, not a
physical Samsung Galaxy Watch8. All sensor values below are **synthetic Health
Services test data**, not measurements of a person.

## Build and automated checks

From `apps/mobile/android`, these completed successfully:

```bash
./gradlew :wear:testDebugUnitTest :wear:assembleDebug :wear:assembleRelease :wear:assembleDebugAndroidTest :wear:lintDebug --max-workers=2
```

- Three unit tests passed: sample freshness, invalid/unknown measurement
  handling, terminal versus recoverable state.
- Five real SQLite instrumentation tests passed on the watch emulator:
  snapshot updates preserve samples; monotonic sample identity deduplicates
  replay across wall-clock changes; final data survives close/reopen; injected
  write failure rolls back the complete batch and final snapshot; foreign keys
  reject orphan samples. Each test uses a separate temporary database.
- Android lint: zero errors, six non-blocking warnings (newer dependency
  versions and the API-33 back callback manifest attribute on older targets).
- Debug APK signature verified. Release APK is intentionally unsigned.
- Packaged release declares watch hardware and activity, optional HR/location,
  notification and foreground service permissions; no INTERNET or passive
  background-health permission. `BODY_SENSORS` is limited to API 35; API 36 uses
  `android.permission.health.READ_HEART_RATE`.
- The install helper was tested against the phone emulator and correctly
  refused to install the watch APK onto a non-watch device.

Final debug SHA-256:
`a8a564695480c4920718bd689b255c2c0e296f4c6ab878bb41e0f8604cd8a89a`

Final unsigned release SHA-256:
`ec6557d15930ec0fcfaa21d53d359954f146a7869936ebda12f80d824e588000`

## Exercised recording flow

1. Launched the independent watch APK without Metro or a backend.
2. Started Run through its visible consent flow and granted activity, precise
   location, heart-rate and notification permissions.
3. Verified the native foreground service and ongoing notification. Health
   Services supplied HR, step cadence, steps, speed, distance, calories,
   elevation and supported running-dynamics data.
4. Returned to the watch face and turned the display off. The service remained
   foreground; after waking and pausing, recorded active time and sensor totals
   included the intervening recording interval. UI sample freshness does not
   assume ambient batches are live.
5. Pause held active time at 121,059 ms across reads; Resume advanced it again.
6. Confirmed Finish in the UI. The first saved session retained 198,996 ms
   active time, 450.334 m, 394 steps, and 264 valid HR samples. The service then
   stopped. Other sampled metrics were retained separately in SQLite.
7. Installed the final compact-UI APK after the session finished; history
   survived. The second synthetic run was paused and finished with 929,632 ms
   active time, 2,082.049 m, 1,854 steps, and 1,102 valid HR samples. Both rows
   are `completed`; database integrity check returned `ok`, and no recorder
   service remained active.

These durations include time spent operating the emulator. They are not
athletic performance results. The emulator's advertised dynamics support is
not evidence that a particular Watch8 firmware exposes those metrics.

## Screenshots

- [Compact home](evidence/wear-os/home.png)
- [Recording glance](evidence/wear-os/recording.png)
- [Saved session](evidence/wear-os/saved.png)

## Remaining validation

Physical Watch8 accuracy, battery drain, thermal behavior, off-wrist detection,
permission revocation, other-app exercise contention, and long process-recovery
stress tests remain. The database failure path was exercised automatically;
the in-app final-save retry UI was code reviewed but not exercised through a
forced device-full condition. HR/GPS denial branches need a dedicated runtime
pass. No watch-to-phone transfer, watch GPS route export, Samsung proprietary
sensor SDK, or physiological prediction model is included in this increment.

Reference: [Android's Health Services emulator data](https://developer.android.com/health-and-fitness/health-services/simulated-data).
