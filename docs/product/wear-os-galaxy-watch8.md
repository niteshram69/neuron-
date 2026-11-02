# Android + Wear OS: Galaxy Watch8 delivery plan

See the [advanced feature implementation plan](advanced-feature-implementation-plan.md)
for current milestone order, shared data contracts and the next engineering
tickets. Physical Watch8 validation is the first release gate.

The product comprises a phone app and a native watch app. Both can keep their
own workouts locally. Watch8 is the first physical validation target, not an
already certified device. Never require a web service to record on either.

| Capability | Current watch increment | Remaining delivery gate |
| --- | --- | --- |
| Run, walk, ride | Native Health Services session control | Physical start/pause/resume/end and long-run tests |
| Heart rate | Permission/capability gated samples and freshness | Watch8 on-wrist accuracy/dropout test |
| Steps and running cadence | Exercise totals and platform step cadence | Indoor/outdoor comparison; no pedal cadence claim |
| Distance, speed, pace | Health Services metrics with optional GPS | Watch8 open-sky test and battery measurement |
| Calories, elevation | Platform estimates only when supported | Validate units and supported firmware capabilities |
| Stride/contact/vertical dynamics | Optional Health Services 1.1.0 metrics | Device must advertise each type; do not promise Watch8 support |
| Screen-off recording | Foreground service plus ongoing activity | Battery saver, permission loss and firmware interruption tests |
| Local persistence/history | SQLite summaries/samples, paged history, protected deletion and bounded archive v2 with available execution/laps | Physical recovery/low-storage tests; export requires a compatible document provider; route/availability/pause/quality extensions remain |
| Phone synchronization | Not implemented | Opt-in Wear Data Layer, stable IDs, consent, retry/ACK and conflict policy |
| GPS routes, maps/navigation | Phone route recorder exists; watch route absent | Watch route persistence/quality and offline navigation design |
| Structured workouts/laps/zones | Native timed/distance stages, manual laps/skip, optional observed-distance auto-laps, durable execution, transition haptics, custom HR zone sample counts | Physical cue timing/recovery, audio/HR targets, time-weighted zones and a complete availability/pause ledger |
| Recording display | Focus/Full views, round-aware controls, rotary input, scroll-preserving state updates | Physical large-font, TalkBack and Samsung button acceptance |
| Runtime/package efficiency | Prepared batch inserts, cached/changed-text rendering, event-triggered state feedback, minute-boundary static clock refresh, R8/resource shrinking | Optimized-artifact device acceptance and representative battery/latency measurements |
| Daily steps/sleep | Not implemented | Separate passive-monitoring/consent and import design |
| HRV/ECG/PPG/SpO2/skin temperature/BIA/EDA | Not integrated | Samsung SDK access, capabilities, explicit consent, physical testing |
| VO2 max/readiness/recovery/race predictions | Not implemented | Authorized sufficient inputs and independently validated model |
| Samsung Energy Score/antioxidant index/etc. | No access assumed | Confirm a documented licensed API before promising parity |

## Galaxy Watch8 design decisions

Use Health Services batching and its sensor hub instead of polling raw sensors.
Request only the selected exercise's supported metrics. Use black backgrounds,
round-aware scrollable layouts, large controls and rotary input. UI updates stop
when the activity is not resumed; recording remains with the foreground service.
No always-on animated route, wakelock, or phone network dependency is introduced.
These are efficiency measures; a measured battery-life claim requires hardware.

Static pages no longer poll every second. Recorder transitions still trigger
immediate state feedback, while the recording page retains one-second freshness
checks. Observers and timers stop with the Activity's visible lifecycle. Sensor
batch insertion reuses a prepared statement within the same durable transaction;
no samples are deferred to gain throughput. Release and Preview enable R8 and
resource shrinking with library consumer rules and a narrow Guava reflection
boundary. Retain the matching obfuscation mapping with each artifact.

Auto-laps default to off and are configured for the next workout. An automatic
lap ends at an observed cumulative-distance update, so a late batch can exceed
the selected distance. It produces one lap, not interpolated crossings. Manual
laps restart that distance target. Known counter gaps/resets, paused distance
changes, inconsistent timing and recorder reconnection require a fresh baseline;
the affected lap distance stays unknown. Outline completion and the lap limit
do not end recording. Haptics follow saved transitions and may be delayed by
Health Services batching; physical screen-off timing still needs validation.

Default watch archives are v2, with available immutable outlines, execution
checkpoints, stage events, manual/automatic lap provenance and auto-lap targets.
The phone continues accepting v1 sensor-only archives. A checkpoint can lag the
terminal workout summary and is labelled accordingly. Archives remain plaintext,
bounded and manually selected; they do not include routes, pause/availability
events or per-sample accuracy. Time-in-zone and continuous-coverage claims are
therefore still outside this increment. Export also depends on a compatible
watch document destination; phone import is not automatic synchronization.

Wear OS 6 / Android 16 heart-rate permission is handled separately from the
legacy BODY_SENSORS permission. All additional permissions belong to the watch
APK; the existing standalone phone release keeps its current boundary.

Samsung Health Sensor SDK distribution requires Samsung partner approval tied
to package/signature. It also does not support emulator measurements. Private
SDK development testing and the public Health Services recorder must remain
separate until the proprietary integration is deliberately enabled.

## Physical acceptance checklist

Record Watch8 model/size, firmware, Wear OS version, granted permissions and
supported data types. Exercise with heart-rate denied, location denied,
approximate-only location, sensor contact loss and GPS loss. Verify watch-face
background recording, pause exclusion, rapid button taps, activity recreation,
service/process interruption and competing Samsung Health sessions. Compare
distance and cadence with a controlled route/reference without treating the
reference as error-free. Measure battery drain over a full run. Confirm saved
data and history survive reboot with an honest interruption boundary.

Before enabling phone transfer, test repeated/partial packets, watch/phone
disconnection, ACK recovery, duplicate IDs, timezone change and deletion policy.
Wear Data Layer may use Google-operated relays, so it must not be described as
Bluetooth-only. Keep it in an explicitly opted-in connected product boundary;
the advanced implementation plan defines the transport decision gate.
Never append watch health samples silently to an unrelated phone workout.

## Sources checked 2026-11-01

- [Android exercise API](https://developer.android.com/health-and-fitness/health-services/active-data)
- [Android permission migration](https://developer.android.com/health-and-fitness/health-services/permissions)
- [Health Services release notes](https://developer.android.com/jetpack/androidx/releases/health)
- [Samsung sensor capabilities](https://developer.samsung.com/health/sensor/overview.html)
- [Samsung app creation/distribution](https://developer.samsung.com/health/sensor/process.html)
