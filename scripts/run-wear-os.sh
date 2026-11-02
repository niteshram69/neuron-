#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/android-env.sh"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

if [[ -z "${ANDROID_SERIAL:-}" ]]; then
  echo 'Set ANDROID_SERIAL to the connected Wear OS device from adb devices -l.' >&2
  exit 1
fi
if ! adb -s "$ANDROID_SERIAL" shell pm list features | tr -d '\r' | grep -qx 'feature:android.hardware.type.watch'; then
  echo "Refusing to install watch APK: $ANDROID_SERIAL is not a Wear OS target." >&2
  exit 1
fi

cd "$ROOT_DIR/apps/mobile/android"
./gradlew :wear:assembleDebug
adb -s "$ANDROID_SERIAL" install -r "$ROOT_DIR/apps/wear-os/build/outputs/apk/debug/wear-debug.apk"
adb -s "$ANDROID_SERIAL" shell am start -n com.neuron.fitness/com.neuron.fitness.wear.MainActivity
