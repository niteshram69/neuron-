#!/usr/bin/env bash
set -euo pipefail

# Separate device artifact: never replace the universal emulator/review APK.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/android-env.sh"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
BUILD_TOOLS="$ANDROID_SDK_ROOT/build-tools/36.0.0"
cd "$ROOT_DIR/apps/mobile/android"
NODE_ENV=production ./gradlew :app:assembleStandalonePreview \
  -PreactNativeArchitectures=arm64-v8a --max-workers=2 --console=plain "$@"

apk="$ROOT_DIR/apps/mobile/android/app/build/outputs/apk/standalone/preview/app-standalone-preview.apk"
"$BUILD_TOOLS/apksigner" verify "$apk"
badging="$("$BUILD_TOOLS/aapt" dump badging "$apk")"
grep -q "package: name='com.neuron.fitness.preview'" <<< "$badging"
if grep -q '^application-debuggable' <<< "$badging"; then
  echo 'Device preview unexpectedly enables debugging.' >&2
  exit 1
fi
permissions="$("$BUILD_TOOLS/aapt" dump permissions "$apk")"
if grep -Eq 'android\.permission\.(INTERNET|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE|SYSTEM_ALERT_WINDOW|RECEIVE_BOOT_COMPLETED|health\.)' <<< "$permissions"; then
  echo 'Unexpected network, storage or health permission in standalone phone preview.' >&2
  exit 1
fi
python3 - "$apk" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as apk:
    assert apk.getinfo('assets/index.android.bundle').file_size > 0
    abis = {p.split('/')[1] for p in apk.namelist() if p.startswith('lib/') and p.endswith('.so')}
    assert abis == {'arm64-v8a'}, f'Unexpected native ABIs: {abis}'
PY
mkdir -p "$ROOT_DIR/dist/apk"
cp "$apk" "$ROOT_DIR/dist/apk/neuron-android-arm64-preview.apk"
cd "$ROOT_DIR/dist/apk"
sha256sum neuron-android-arm64-preview.apk > SHA256SUMS-arm64
echo 'ARM64 Android device preview built. It uses a test key; physical-device acceptance remains required.'
