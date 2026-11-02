#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/android-env.sh"

AVD_NAME="neuron_api_35"

if ! avdmanager list avd | grep -Fq "Name: $AVD_NAME"; then
  echo "AVD '$AVD_NAME' does not exist. Run the Neuron Android bootstrap first."
  exit 1
fi

EMULATOR_ARGS=(
  -avd "$AVD_NAME"
  -gpu swiftshader_indirect
  -no-snapshot
  -no-boot-anim
)

if [[ "${NEURON_EMULATOR_HEADLESS:-0}" == "1" ]]; then
  EMULATOR_ARGS+=(-no-window -noaudio)
fi

exec emulator "${EMULATOR_ARGS[@]}"
