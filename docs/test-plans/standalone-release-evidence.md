# Standalone release evidence record

Use one copy of this record for each candidate `standaloneRelease` build and
physical device. It supplements the acceptance plan; a checked box is not a
substitute for the associated capture, log, or command output.

## Candidate and device

| Field | Value |
| --- | --- |
| Tester / date / timezone | |
| Git revision or source archive identifier | |
| APK filename, SHA-256, and build variant | |
| APK signing status / certificate fingerprint | |
| Device manufacturer, model, Android version, build number | |
| Location accuracy mode / battery-optimisation setting | |
| App permissions before recording | |
| Reference route, measured/reference distance, and environment | |

## Package and local-first boundary

Attach the merged-manifest report, APK permission inspection, and, where
available, a traffic capture. Record the actual result rather than assuming
that a debug build has release properties.

| Check | Pass / fail / not run | Evidence location and notes |
| --- | --- | --- |
| Fresh `standaloneRelease` installs on a clean device | | |
| No `INTERNET`, storage, overlay, boot, or Health Connect permission | | |
| `allowBackup=false`; no workout database present in backup | | |
| Airplane-mode start, pause, resume, finish, and review work | | |
| Network-enabled capture shows no Neuron request from standalone build | | |
| No account, API URL, or web service is required | | |

## Recorder and route evidence

| Check | Pass / fail / not run | Evidence location and notes |
| --- | --- | --- |
| Run, walk, and ride each record local elapsed and active time | | |
| Notification Pause/Resume/Stop work while app is visible and backgrounded | | |
| Two pause/resume cycles exclude exactly the paused intervals | | |
| Bad-accuracy point and GPS jump do not add a false route segment | | |
| GPS reacquisition does not bridge a misleading long connector | | |
| React reload drains each buffered point exactly once | | |
| Immediate Finish and delayed/stale notification actions cannot alter a new workout | | |
| Denied/revoked provider or permission produces recoverable paused state | | |

## Lifecycle, battery, and recovery

| Scenario | Pass / fail / not run | Starting / ending battery | Evidence location and notes |
| --- | --- | --- | --- |
| Locked screen for at least 20 minutes | | | |
| UI task swiped away during recording | | | |
| Service/process interrupted during recording | | | |
| Airplane mode switched during a recording | | | |
| Battery optimisation enabled | | | |
| Manufacturer-specific optimisation exclusion, if used | | | |

For every interrupted session, capture the native transition/last-point time
and confirm downtime was not counted as active recording time. Record whether a
user-visible Resume or Finish was required; the recorder must never silently
resume after loss.

## Analytics and handoff

| Check | Pass / fail / not run | Evidence location and notes |
| --- | --- | --- |
| Offline history and local trend cards survive app restart | | |
| Distance, active time, pace, splits, and GPS/effort load match the route data | | |
| Discontinuous route segments withhold split pace rather than invent it | | |
| Optional 1–10 self-reported exertion persists locally, remains separate from GPS/effort load, and can be cleared | | |
| Unavailable HRV, sleep, readiness, VO2, power, and forecasts remain unavailable | | |
| Clear history preserves active/recoverable workout and removes only selected completed records | | |

## Outcome and known limitations

- Candidate decision: `pass` / `fail` / `blocked`
- Open defects, affected device(s), and reproduction steps:
- Evidence attachments or issue links:
- Explicit limitations shown to the user (for example, local route sketch only;
  no offline map tiles or navigation):

The completed record belongs with the release artifact. A passing emulator or
unit-test run is useful build evidence, but it does not replace this physical
device record.
