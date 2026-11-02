# Physical phone and Galaxy Watch8 acceptance

Status: **not run**. No physical Watch8 is attached to this workspace. Emulator
results do not establish sensor accuracy, Samsung button mapping, battery use or
document-provider availability. Use a test workout; preserve existing history.

Record before testing: watch model/size, Wear OS and One UI versions, firmware,
Health Services version, phone model/OS, APK hashes, permission choices, supported
metrics by sport, screen settings and battery percentage. Record observations,
elapsed/active duration and remaining battery after each exercise; do not infer
missing values. Use a reference sensor where making accuracy comparisons.

| Scenario | Acceptance | Physical result |
| --- | --- | --- |
| Run / Walk / Ride | Explicit start, supported readings, correct units, no step cadence advertised as pedal cadence | Not run |
| Deny HR / precise location | Recorder remains useful; missing metrics and GPS status are honest | Not run |
| Deny activity / notification permission | Clear actionable state; no silent start | Not run |
| Another exercise app owns workout | Neuron explains the conflict without ending the other app's workout | Not run |
| Pause/resume, repeated taps, multifunction button | One acknowledged state change; no accidental finish or long-press action | Not run |
| Timed and distance intervals | Stage/lap persistence, explicit skip, pause excluded; measure batching/cue latency | Not run |
| Screen off for a representative long session | Recorder remains durable; log battery/hour and missing-reading intervals | Not run |
| UI recreation / process loss | Recover durable workout/plan; no duplicate lap/stage cue; interruptions remain visible | Not run |
| Permission revoked mid-exercise | Safe terminal/recovery state and retained data | Not run |
| Low storage / failed save | Visible retry state; existing records retained; never claim save succeeded prematurely | Not run |
| History delete during another recording | Only selected terminal workout removed; active recorder and its recovery survive | Not run |
| Archive destination | Actual ACTION_CREATE_DOCUMENT provider works, or app explicitly reports unavailable; source remains | Not run |
| Manual phone import | Confirmed import, reopen, exact duplicate, conflict, delete/re-import marker | Not run |
| Accessibility | Largest practical font, TalkBack labels, rotary navigation, reachable round-screen confirmation controls | Not run |

Run fault injection on a development installation only. Do not fill a personal
watch's storage or force-stop a workout that its owner wishes to preserve. Force
stop is allowed to end recording; acceptance is honest interruption and durable
saved data, not guaranteed sensor continuity.

Automatic phone–watch transfer, watch routes, physiological estimates and web
sync are outside this increment. Document any failure with exact build, steps,
expected/actual outcome and relevant redacted logs before changing status.
