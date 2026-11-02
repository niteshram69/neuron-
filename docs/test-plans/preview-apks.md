# Neuron phone and Wear OS previews

The **Neuron Preview** APKs are self-contained test builds of the phone and watch
apps. The phone includes its JavaScript bundle; neither app needs Metro, a login,
or a Neuron backend. Both use `com.neuron.fitness.preview`, a separate identity
from the existing Neuron development/production app. Their local histories are
separate; installing a preview does not migrate existing Neuron workouts.

The latest feature and validation record is
[advanced local features](advanced-local-features.md). It adds watch intervals,
sample analysis, deletion/export and explicit phone archive import. The original
UI checks below remain historical evidence; use `dist/apk/SHA256SUMS` for the
current artifacts.

## Build

From the repository root:

```bash
bash scripts/build-preview-apks.sh
```

Output:

- `dist/apk/neuron-android-preview.apk` — Android phone
- `dist/apk/neuron-wearos-preview.apk` — Wear OS watch
- `dist/apk/SHA256SUMS` — checksums for these exact files

The build script verifies signatures, package identity, embedded phone bundle,
non-debuggable configuration, watch hardware declaration, and absence of network,
broad-storage, and background-health permissions before copying the outputs.

These are **test-key-signed previews**, intended for personal review. They are
not Play Store releases. Production release signing remains separate and does
not fall back to the test key. Android can install an update over a previous
preview signed by the same key without clearing its data.

## Install on a phone

Transfer the Android APK to the phone, open it, and allow installation from that
file manager when Android prompts. Alternatively:

```bash
source scripts/android-env.sh
adb devices -l
adb -s PHONE_SERIAL install -r dist/apk/neuron-android-preview.apk
adb -s PHONE_SERIAL shell am start -n com.neuron.fitness.preview/com.neuron.fitness.MainActivity
```

## Install on a Galaxy Watch8 / Wear OS watch

Enable Developer options and wireless debugging on the watch. Use the watch's
displayed pairing address and code with `adb pair`, then its debugging address
with `adb connect`. Pairing and connection ports can differ.

```bash
adb pair WATCH_IP:PAIRING_PORT
adb connect WATCH_IP:DEBUGGING_PORT
adb -s WATCH_IP:DEBUGGING_PORT shell pm list features
# Check that android.hardware.type.watch appears before installing.
adb -s WATCH_IP:DEBUGGING_PORT install -r dist/apk/neuron-wearos-preview.apk
adb -s WATCH_IP:DEBUGGING_PORT shell am start -n com.neuron.fitness.preview/com.neuron.fitness.wear.MainActivity
```

Open **Neuron Preview** on the watch. Run, Walk, and Ride use the watch's normal
permission flow. Heart rate and precise GPS are optional; activity recognition
is required. Hardware support determines which metrics are available. Phone and
watch histories remain independent; synchronization is not implemented.

Only one app can own a Health Services workout at a time. Finish any existing
watch workout before starting one in Preview. Do not use emulator-generated
sensor readings as fitness or accuracy evidence.

## Navigation and watch shortcuts

The phone has Today, History, Plan, Progress, and Settings tabs. Home shortcuts
open the corresponding working screen; an active recording has a return button
on every other tab. Workout status messages remain visible across tabs.

The watch has Run, Walk, Ride, and History buttons. It also publishes these
destinations as Android app shortcuts; whether they appear outside Neuron
depends on the watch launcher. A workout shortcut opens confirmation and the
normal permission flow. If a workout is already unfinished, it returns to that
workout. History remains accessible during recording.

When the watch delivers the standard `KEYCODE_STEM_1` multifunction event to
Neuron, a short press opens Run confirmation while idle or pauses/resumes an
active workout. A long press does not perform a workout action. This does not
remap Samsung's reserved Home/Back controls or its system double-press settings.
Physical Galaxy Watch8 button behavior still needs device validation. See
Android's [physical-button guidance](https://developer.android.com/training/wearables/user-input/physical-buttons).

## Verification record

Verified on **1 November 2026 (Asia/Kolkata)** using the isolated Android API 35
phone emulator and round Wear OS API 36 emulator. The original `neuron_api_35`
AVD was not used or modified.

| Check | Result |
| --- | --- |
| Phone TypeScript and existing analytics/domain/contract tests | Passed |
| Phone native unit tests | 32 passed |
| Watch unit tests, including shortcut routing | 7 passed |
| Watch lint | 0 errors; 6 existing SDK/dependency warnings |
| Both packaged preview APKs | Build, signature, identity and permission checks passed |
| Phone without Metro forwarding | Cold launch, all five tabs, recording, pause/resume, finish and history worked |
| Phone active-workout navigation | History retained the return-to-recording button; reopening retained paused timing |
| Phone persistence | A short synthetic GPS session and its `simulated-preview` label survived app restart |
| Watch shortcuts | Run/Walk/Ride/History published for the preview package; cold and warm destinations worked |
| Watch existing-session guard | Walk shortcut during a run returned to that run without starting a second session |
| Watch controls | On-screen pause/resume, cancel finish, confirmed save, and History/Back navigation worked |
| Watch recording and persistence | Run, Walk, and Ride each recorded and saved; history remained available after app restart |
| Standard multifunction event | Short `STEM_1` press paused/resumed; long press left the paused state unchanged |
| Round confirmation layout | Start and Finish actions fit the 384px round display without scrolling at default font size |

The phone verification used a **short synthetic session**, not a fresh 5 km
performance test. The earlier Bengaluru 5 km recording remains in the separate
Neuron development app. Watch readings came from the emulator's synthetic
Health Services provider. These checks do not validate physical sensor accuracy,
Galaxy Watch8 firmware/button mappings, battery life, or phone–watch sync.

Screenshots: [phone home](evidence/preview/phone-home.png),
[active workout from History](evidence/preview/phone-active-history.png),
[phone saved session](evidence/preview/phone-saved.png),
[watch home](evidence/preview/watch-home.png),
[watch start confirmation](evidence/preview/watch-start.png),
[watch paused controls](evidence/preview/watch-paused.png),
[watch sensor view](evidence/preview/watch-sensors.png),
[watch finish confirmation](evidence/preview/watch-finish.png),
[watch saved history](evidence/preview/watch-history.png).

Earlier UI-only preview SHA-256 (superseded by the current artifacts):

```text
f03f80acac50b78b4a114af66b5e40c5ca91b21e4c2f0a98d64ece5fd1114bbe  neuron-android-preview.apk
cb0a0758b817f58ada2a68bc52e67a16e7058408965dc2d11ab2b8e36340cd03  neuron-wearos-preview.apk
```

Build setup follows Android's [build variants documentation](https://developer.android.com/build/build-variants).
Watch connection instructions follow [debugging Wear OS apps](https://developer.android.com/training/wearables/get-started/debugging).
