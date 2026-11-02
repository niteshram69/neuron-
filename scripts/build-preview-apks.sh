#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/android-env.sh"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OUTPUT_DIR="$ROOT_DIR/dist/apk"
BUILD_TOOLS="$ANDROID_SDK_ROOT/build-tools/36.0.0"

cd "$ROOT_DIR/apps/mobile/android"
NODE_ENV=production ./gradlew :app:assembleStandalonePreview :wear:assemblePreview \
  --max-workers=2 --console=plain "$@"

phone_apk="$ROOT_DIR/apps/mobile/android/app/build/outputs/apk/standalone/preview/app-standalone-preview.apk"
watch_apk="$ROOT_DIR/apps/wear-os/build/outputs/apk/preview/wear-preview.apk"
for apk in "$phone_apk" "$watch_apk"; do
  "$BUILD_TOOLS/apksigner" verify "$apk"
  badging="$("$BUILD_TOOLS/aapt" dump badging "$apk")"
  if ! grep -q "package: name='com.neuron.fitness.preview'" <<< "$badging"; then
    echo "Unexpected application identity: $apk" >&2
    exit 1
  fi
  if grep -q '^application-debuggable' <<< "$badging"; then
    echo "Preview unexpectedly enables debugging: $apk" >&2
    exit 1
  fi
  permissions="$("$BUILD_TOOLS/aapt" dump permissions "$apk")"
  if grep -Eq 'android\.permission\.(INTERNET|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|SYSTEM_ALERT_WINDOW|RECEIVE_BOOT_COMPLETED|BODY_SENSORS_BACKGROUND|health\.READ_HEALTH_DATA_IN_BACKGROUND)' <<< "$permissions"; then
    echo "Unexpected network, storage, or background permission: $apk" >&2
    exit 1
  fi
done
if "$BUILD_TOOLS/aapt" dump permissions "$phone_apk" | grep -q 'android.permission.health.'; then
  echo 'Standalone phone preview must not request Health Connect permissions.' >&2
  exit 1
fi
"$BUILD_TOOLS/aapt" dump badging "$watch_apk" | grep -q "uses-feature: name='android.hardware.type.watch'"
python3 - "$phone_apk" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as apk:
    bundle = apk.getinfo('assets/index.android.bundle')
    assert bundle.file_size > 0, 'Phone preview is missing its embedded JavaScript bundle'
PY

mkdir -p "$OUTPUT_DIR"
cp "$phone_apk" "$OUTPUT_DIR/neuron-android-preview.apk"
cp "$watch_apk" "$OUTPUT_DIR/neuron-wearos-preview.apk"
watch_mapping="$ROOT_DIR/apps/wear-os/build/outputs/mapping/preview/mapping.txt"
if [[ -f "$watch_mapping" ]]; then
  cp "$watch_mapping" "$OUTPUT_DIR/neuron-wearos-preview-mapping.txt"
fi
cd "$OUTPUT_DIR"
sha256sum neuron-android-preview.apk neuron-wearos-preview.apk > SHA256SUMS
echo "Installable, offline test APKs are in $OUTPUT_DIR."
echo 'These use a test signing key and the separate Neuron Preview identity; they are not production releases.'
