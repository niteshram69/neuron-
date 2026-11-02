# Bengaluru Android GPS replay

This is a synthetic GPS integration test through Android's emulator location
provider and Neuron's native recorder. The circular 5.05 km trace is centred
near Cubbon Park, Bengaluru. It is not a verified pedestrian route and must not
be used as navigation guidance. Its accelerated pace is test data, not a real
athletic result.

## Isolated test device

Use the separate `neuron_qa_api_35` AVD on `emulator-5556`. The original
`neuron_api_35` may contain a real or recovered workout and is deliberately
excluded by the replay helper. Test workouts influence goals and analytics on
the QA device only.

```bash
source scripts/android-env.sh
emulator -avd neuron_qa_api_35 -port 5556 -gpu swiftshader_indirect -no-snapshot -no-boot-anim
```

From another terminal, start Metro in `apps/mobile` and install the debug APK:

```bash
# Terminal 2, from apps/mobile
npm run start -- --port 8081 --localhost
```

```bash
# Terminal 3, from the repository root
source scripts/android-env.sh
adb -s emulator-5556 install -r apps/mobile/android/app/build/outputs/apk/standalone/debug/app-standalone-debug.apk
adb -s emulator-5556 reverse tcp:8081 tcp:8081
adb -s emulator-5556 shell am start -n com.neuron.fitness/.MainActivity
```

The development build needs Metro. If it cannot reach the default host, use
React Native's developer menu → Change Bundle Location → `localhost:8081` and
Reload. This does not change the app's production recording architecture.

## Replay

From the repository root:

```bash
node scripts/simulate-bengaluru-run.mjs          # Dry run: validates geometry only.
node scripts/simulate-bengaluru-run.mjs --prime  # Place the device at the start.
```

Choose Run → Start in the app. Grant precise location and notification access
when Android asks, then wait for `RECORDING NOW`.

```bash
node scripts/simulate-bengaluru-run.mjs --play
```

The helper sends 171 coordinates through `adb emu geo fix`, 5.1 seconds apart.
The loop is about 5,050 metres and takes at least 14 minutes 27 seconds, plus
ADB overhead. It changes neither recorded timestamps nor SQLite records. Keep
the recorder running continuously. Once replay finishes, allow the final
buffer drain, then tap Finish in Neuron and inspect the completed session.

For an explicitly accelerated QA run, `--play --fast` uses 113 points and takes
at least 9 minutes 31 seconds (about 8.8 m/s before command overhead). The
resulting pace is artificial test playback. Both modes use the same starting
area and distance. Neither is a claim about a person's running speed.

For a deliberate recovery test only, `--from=N` starts replay at a known prior
route index using the same mode. First inspect the saved endpoint, prime that
index, and use Neuron's explicit Resume action before playing the remainder.
The app must retain the interruption boundary; such a resumed workout must
not be described as a continuous-GPS split test.

Expected observations:

- Native foreground notification while recording.
- Distance increases and route points accumulate during replay.
- Completed local result near 5.05 km with real replay duration.
- Route sketch is a loop; no heart rate or watch-only sensor readings are
  fabricated by this phone GPS test.
- Split detail is available only if recorded data satisfies the app's actual
  continuity and GPS-quality checks.

This emulator test does not validate outdoor GPS accuracy, phone battery
behaviour, Samsung watch sensors, or wearable battery life.

## Recorded result — 2026-11-01

Completed workout `7d16f972-293d-4bf3-96a4-46b3b06140cf` was read back from
the QA phone's canonical SQLite store after Finish:

- Distance: **5,049.096 metres** (5.05 km displayed).
- Route samples: **97**.
- Elapsed time: 1,443 seconds; active recording time: 1,306 seconds;
  recorded pause/interruption: 137 seconds.
- State: `completed`; SQLite integrity check: `ok`; foreground recorder stopped.

The emulator closed during playback. The last saved endpoint matched fast-route
index 37; after restart, playback resumed explicitly from that point in the
same workout. This is a **GPS recovery integration test**, not a continuous
split-accuracy test. Time also includes idle review time after the route ended,
so the displayed pace is not a running-performance claim. No workout or route
records were inserted directly into SQLite.

The earlier interrupted 1.188 km QA session was retained separately. All test
data is confined to `neuron_qa_api_35`; the original phone AVD was not used.

After reopening the app, the completed session and route remained available.
The label `simulated-bengaluru` was added through the app and verified in its
local tag table. The visible split panel correctly reported that splits were
unavailable because of the pause/recording interruption.

- [Saved session](evidence/android/bengaluru-saved-session.png)
- [Route sketch and withheld split panel](evidence/android/bengaluru-route-and-splits.png)

The final review uses the visible QA emulator. The installed system `scrcpy`
mirror did not connect; it is not required. Metro remains running for the phone
development client. Cold startup on this software-rendered emulator was slow;
this is not evidence of production startup performance on a real phone.
